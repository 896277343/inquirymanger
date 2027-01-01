import { NextRequest } from "next/server";
import { revalidatePath } from "next/cache";
import { getClientSession, jsonError, jsonOk } from "@/lib/client-auth";
import { audit, db, row } from "@/lib/db";

export async function POST(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  const session = await getClientSession(req);
  if (!session) return jsonError("未登录或登录已过期", 401);
  if (session.role !== "SALES") return jsonError("请由负责业务员确认无回复并移入公海", 403);

  const id = Number((await context.params).id);
  if (!Number.isSafeInteger(id) || id <= 0) return jsonError("询盘编号不正确", 400);

  db.exec("BEGIN IMMEDIATE");
  try {
    const inquiry = row<{ id: number; owner_id: number | null; status: string; accepted_at: string | null }>(
      "SELECT id, owner_id, status, accepted_at FROM inquiries WHERE id = ?",
      id
    );
    if (
      !inquiry ||
      inquiry.owner_id !== session.id ||
      !inquiry.accepted_at ||
      !["THIRD_CONTACT", "ONGOING"].includes(inquiry.status)
    ) {
      db.exec("ROLLBACK");
      return jsonError("完成第三次沟通后才能标记无回复并移入公海", 400);
    }

    db.prepare(
      `UPDATE inquiries
       SET status = 'NO_REPLY',
           owner_id = NULL,
           next_follow_up_at = NULL,
           reminder_overdue_at = NULL,
           updated_at = datetime('now', 'localtime')
       WHERE id = ? AND owner_id = ?`
    ).run(id, session.id);

    audit(session.id, "UPDATE", "INQUIRY", id, "三次沟通无回复，转入公海", {
      before: { status: inquiry.status, owner_id: session.id },
      after: { status: "NO_REPLY", owner_id: null },
    });
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    return jsonError(err instanceof Error ? err.message : "移入公海失败", 500);
  }

  for (const path of ["/inquiries", "/dashboard", `/inquiries/${id}`]) {
    revalidatePath(path);
  }
  return jsonOk({ ok: true, id, status: "NO_REPLY" });
}
