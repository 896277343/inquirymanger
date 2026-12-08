import { NextRequest } from "next/server";
import { getClientSession, jsonError, jsonOk } from "@/lib/client-auth";
import { audit, db, row } from "@/lib/db";

export async function POST(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  const session = await getClientSession(req);
  if (!session) return jsonError("未登录或登录已过期", 401);
  if (session.role !== "SALES") return jsonError("请由负责业务员接受询盘", 403);

  const id = Number((await context.params).id);
  if (!Number.isSafeInteger(id) || id <= 0) return jsonError("询盘编号不正确", 400);

  db.exec("BEGIN IMMEDIATE");
  try {
    const inquiry = row<{ id: number; owner_id: number | null; status: string; accepted_at: string | null }>(
      "SELECT id,owner_id,status,accepted_at FROM inquiries WHERE id=?",
      id
    );
    if (!inquiry || inquiry.owner_id !== session.id || inquiry.status !== "NEW" || inquiry.accepted_at) {
      throw new Error("该询盘已接受或不归你负责");
    }
    db.prepare(`
      UPDATE inquiries
      SET accepted_at=datetime('now','localtime'),
          accept_method='桌面邮件客户端',
          status='ACCEPTED',
          next_follow_up_at=datetime('now','localtime','+2 days'),
          reminder_overdue_at=datetime('now','localtime','+2 days'),
          updated_at=datetime('now','localtime')
      WHERE id=? AND owner_id=?
    `).run(id, session.id);

    audit(session.id, "ACCEPT_RECEIVE", "INQUIRY", id, "在桌面邮件客户端接受询盘，待发送第一次开发信", {
      before: { status: "NEW" },
      after: { status: "ACCEPTED" },
      reminderDays: 2,
      source: "aerion_client"
    });
    db.exec("COMMIT");
    return jsonOk({ id, status: "ACCEPTED" });
  } catch (error) {
    try { db.exec("ROLLBACK"); } catch {}
    return jsonError(error instanceof Error ? error.message : "接受询盘失败", 400);
  }
}
