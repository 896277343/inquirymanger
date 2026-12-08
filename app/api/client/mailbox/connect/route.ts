import { NextRequest } from "next/server";
import { getClientSession, jsonError, jsonOk } from "@/lib/client-auth";
import { audit, db, row } from "@/lib/db";
import { mailAddresses } from "@/lib/client-mail";

export async function POST(req: NextRequest) {
  const session = await getClientSession(req);
  if (!session) return jsonError("未登录或登录已过期", 401);
  if (session.role !== "SALES") return jsonError("仅业务员可绑定企业邮箱", 403);
  let body: { mailboxEmail?: string };
  try { body = await req.json(); } catch { return jsonError("请求格式不正确", 400); }
  const addresses = mailAddresses(String(body?.mailboxEmail || ""));
  if (addresses.length !== 1) return jsonError("请提供一个企业邮箱地址", 400);
  const mailbox = addresses[0];
  db.exec("BEGIN IMMEDIATE");
  try {
    let bound = row<{ email: string; connected_at: string }>("SELECT email,connected_at FROM client_mailboxes WHERE user_id=?", session.id);
    if (bound && bound.email !== mailbox) throw new Error("当前账号已绑定另一企业邮箱，请联系管理员核对");
    if (!bound) {
      db.prepare("INSERT INTO client_mailboxes(user_id,email) VALUES(?,?)").run(session.id, mailbox);
      audit(session.id, "CLIENT_MAILBOX_BIND", "USER", session.id, `绑定桌面/移动邮件客户端：${mailbox}`);
      bound = row<{ email: string; connected_at: string }>("SELECT email,connected_at FROM client_mailboxes WHERE user_id=?", session.id);
    }
    db.exec("COMMIT");
    return jsonOk({ mailboxEmail: mailbox, connectedAt: bound!.connected_at });
  } catch (error) {
    try { db.exec("ROLLBACK"); } catch {}
    return jsonError(error instanceof Error ? error.message : "绑定邮箱失败", 400);
  }
}
