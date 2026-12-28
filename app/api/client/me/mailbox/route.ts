import { NextRequest } from "next/server";
import { getClientSession, jsonError, jsonOk } from "@/lib/client-auth";
import { audit, db, row } from "@/lib/db";

export async function POST(req: NextRequest) {
  const session = await getClientSession(req);
  if (!session) return jsonError("未登录或登录已过期", 401);
  let body: { mailboxEmail?: unknown };
  try { body = await req.json(); } catch { return jsonError("请求格式不正确", 400); }
  const email = typeof body?.mailboxEmail === "string" ? body.mailboxEmail.trim().toLowerCase() : "";
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return jsonError("请填写有效邮箱地址", 400);
  db.exec("BEGIN IMMEDIATE");
  try {
    const previous = row<{ email: string }>("SELECT email FROM client_mailboxes WHERE user_id=?", session.id);
    db.prepare(`INSERT INTO client_mailboxes(user_id,email) VALUES(?,?)
      ON CONFLICT(user_id) DO UPDATE SET email=excluded.email`).run(session.id, email);
    if (previous?.email !== email) audit(session.id,"CLIENT_MAILBOX_UPDATE","USER",session.id,"更新客户端联系邮箱",{before:previous?.email||"",after:email});
    db.exec("COMMIT");
  } catch (error) { db.exec("ROLLBACK"); throw error; }
  return jsonOk({ mailboxEmail: email });
}
