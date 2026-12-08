import { NextRequest } from "next/server";
import { getClientSession, jsonError, jsonOk } from "@/lib/client-auth";
import { audit, db, row } from "@/lib/db";

const allowedMethods = new Set(["邮件", "WhatsApp", "邮件 + WhatsApp", "电话", "在线聊天", "视频会议", "其他"]);

export async function POST(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  const session = await getClientSession(req);
  if (!session) return jsonError("未登录或登录已过期", 401);
  if (session.role !== "SALES") return jsonError("仅负责业务员可记录沟通", 403);

  const id = Number((await context.params).id);
  if (!Number.isSafeInteger(id) || id <= 0) return jsonError("询盘编号不正确", 400);

  let body: { method?: string; note?: string; customerReply?: string; advanceStage?: boolean };
  try {
    body = await req.json();
  } catch {
    return jsonError("请求格式不正确", 400);
  }

  const method = allowedMethods.has(String(body.method || "")) ? String(body.method) : "邮件";
  const note = String(body.note || "").trim().slice(0, 2000);
  const customerReply = String(body.customerReply || "").trim().slice(0, 2000);
  const advanceStage = body.advanceStage === true;

  if (!note && !customerReply) {
    return jsonError("请填写跟进内容或客户回复摘要", 400);
  }

  db.exec("BEGIN IMMEDIATE");
  try {
    const inquiry = row<{ id: number; owner_id: number | null; status: string; accepted_at: string | null }>(
      "SELECT id,owner_id,status,accepted_at FROM inquiries WHERE id=?",
      id
    );
    if (!inquiry) throw new Error("未找到该询盘");
    if (inquiry.owner_id !== session.id || !inquiry.accepted_at) throw new Error("请先接受自己负责的询盘");
    if (!["ACCEPTED", "CONTACTING", "SECOND_CONTACT", "THIRD_CONTACT", "ONGOING"].includes(inquiry.status)) {
      throw new Error("当前阶段不能记录沟通");
    }
    if (row("SELECT 1 FROM email_send_events WHERE inquiry_id=? AND status IN ('SENDING','UNKNOWN','PARTIAL') LIMIT 1", id) ||
        row("SELECT 1 FROM email_repeat_events WHERE inquiry_id=? AND status IN ('SENDING','UNKNOWN','PARTIAL') LIMIT 1", id)) {
      throw new Error("有待核查的发信记录，请先确认发信结果");
    }

    const transition: Record<string, { status: string; label: string; days: number }> = {
      ACCEPTED: { status: "CONTACTING", label: "第一次沟通", days: 3 },
      CONTACTING: { status: "SECOND_CONTACT", label: "第二次沟通", days: 3 },
      SECOND_CONTACT: { status: "THIRD_CONTACT", label: "第三次沟通", days: 5 },
      THIRD_CONTACT: { status: "ONGOING", label: "持续沟通", days: 5 },
      ONGOING: { status: "ONGOING", label: "持续沟通", days: 5 }
    };

    const next = advanceStage ? transition[inquiry.status] : undefined;
    const afterStatus = next ? next.status : inquiry.status;
    const days = next?.days;

    if (next) {
      db.prepare(`
        UPDATE inquiries
        SET status=?,
            next_follow_up_at=datetime('now','localtime',?),
            reminder_overdue_at=datetime('now','localtime','+5 days'),
            updated_at=datetime('now','localtime')
        WHERE id=?
      `).run(afterStatus, `+${days} days`, id);
    } else {
      db.prepare("UPDATE inquiries SET updated_at=datetime('now','localtime') WHERE id=?").run(id);
    }

    const content = next ? `${next.label}：${note || `已通过${method}跟进`}` : (note || `客户回复记录（${method}）`);
    const follow = db.prepare(`
      INSERT INTO follow_ups(inquiry_id,user_id,method,content,customer_reply,next_follow_up_at,created_at)
      VALUES(?,?,?,?,?,?,datetime('now','localtime'))
    `).run(id, session.id, method, content, customerReply || null,
      days ? row<{ value: string }>("SELECT datetime('now','localtime',?) value", `+${days} days`)!.value : null);

    audit(session.id, "FOLLOW_UP", "INQUIRY", id, `${next ? next.label : "跟进记录"}：${method}（桌面端）`, {
      followUpId: Number(follow.lastInsertRowid),
      before: { status: inquiry.status },
      after: { status: afterStatus },
      source: "aerion_client"
    });

    db.exec("COMMIT");
    return jsonOk({
      followUpId: Number(follow.lastInsertRowid),
      status: afterStatus
    });
  } catch (error) {
    try { db.exec("ROLLBACK"); } catch {}
    return jsonError(error instanceof Error ? error.message : "记录跟进失败", 400);
  }
}
