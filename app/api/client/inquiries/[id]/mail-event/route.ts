import { NextRequest } from "next/server";
import { getClientSession, jsonError, jsonOk } from "@/lib/client-auth";
import { audit, db, row } from "@/lib/db";

export async function POST(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  const session = await getClientSession(req);
  if (!session) return jsonError("未登录或登录已过期", 401);

  const id = Number((await context.params).id);
  if (!Number.isSafeInteger(id) || id <= 0) return jsonError("询盘编号不正确", 400);

  let body: {
    direction?: "OUTBOUND" | "INBOUND";
    messageId?: string;
    fromEmail?: string;
    toEmail?: string;
    subject?: string;
    snippet?: string;
  };
  try {
    body = await req.json();
  } catch {
    return jsonError("请求格式不正确", 400);
  }

  const direction = body.direction === "INBOUND" ? "INBOUND" : "OUTBOUND";
  const messageId = String(body.messageId || "").trim().slice(0, 300);
  if (!messageId) return jsonError("缺少 messageId", 400);

  const fromEmail = String(body.fromEmail || "").trim().slice(0, 254);
  const toEmail = String(body.toEmail || "").trim().slice(0, 254);
  const subject = String(body.subject || "").replace(/[\r\n]+/g, " ").trim().slice(0, 300);
  const snippet = String(body.snippet || "").trim().slice(0, 600);

  db.exec("BEGIN IMMEDIATE");
  try {
    const inquiry = row<{ id: number; owner_id: number | null; status: string; accepted_at: string | null }>(
      "SELECT id,owner_id,status,accepted_at FROM inquiries WHERE id=?",
      id
    );
    if (!inquiry) throw new Error("未找到该询盘");
    if (session.role === "SALES" && inquiry.owner_id !== session.id) {
      throw new Error("只能上报本人负责询盘的邮件记录");
    }

    const existing = row<{ id: number; follow_up_id: number | null }>(
      "SELECT id, follow_up_id FROM client_mail_events WHERE inquiry_id=? AND direction=? AND message_id=?",
      id, direction, messageId
    );
    if (existing) {
      db.exec("COMMIT");
      return jsonOk({ deduplicated: true, eventId: existing.id, followUpId: existing.follow_up_id, status: inquiry.status });
    }

    let afterStatus = inquiry.status;
    let followUpId: number | null = null;

    if (direction === "OUTBOUND") {
      // Auto-accept if still NEW when salesperson sends first email via desktop client
      let acceptedAt = inquiry.accepted_at;
      if (inquiry.status === "NEW" && !acceptedAt) {
        db.prepare(`
          UPDATE inquiries
          SET accepted_at=datetime('now','localtime'), accept_method='邮件', status='ACCEPTED',
              updated_at=datetime('now','localtime')
          WHERE id=?
        `).run(id);
        acceptedAt = "now";
        inquiry.status = "ACCEPTED";
      }

      const transition: Record<string, { status: string; label: string; days: number }> = {
        ACCEPTED: { status: "CONTACTING", label: "第一次开发信", days: 3 },
        CONTACTING: { status: "SECOND_CONTACT", label: "第二次沟通邮件", days: 3 },
        SECOND_CONTACT: { status: "THIRD_CONTACT", label: "第三次沟通邮件", days: 5 },
        THIRD_CONTACT: { status: "ONGOING", label: "持续沟通邮件", days: 5 },
        ONGOING: { status: "ONGOING", label: "持续沟通邮件", days: 5 }
      };
      const next = acceptedAt ? transition[inquiry.status] : undefined;
      const days = next ? next.days : 5;
      afterStatus = next ? next.status : inquiry.status;

      if (next) {
        db.prepare(`
          UPDATE inquiries
          SET status=?, accept_method=COALESCE(accept_method,'邮件'),
              next_follow_up_at=datetime('now','localtime',?),
              reminder_overdue_at=datetime('now','localtime','+5 days'),
              updated_at=datetime('now','localtime')
          WHERE id=?
        `).run(afterStatus, `+${days} days`, id);
      } else {
        db.prepare("UPDATE inquiries SET updated_at=datetime('now','localtime') WHERE id=?").run(id);
      }

      const content = `${next ? next.label : "发送邮件"}（本地邮件客户端）：${subject || "(无主题)"}${snippet ? `\n摘要：${snippet}` : ""}`;
      const follow = db.prepare(`
        INSERT INTO follow_ups(inquiry_id,user_id,method,content,next_follow_up_at,created_at)
        VALUES(?,?,'邮件',?,datetime('now','localtime',?),datetime('now','localtime'))
      `).run(id, session.id, content, `+${days} days`);
      followUpId = Number(follow.lastInsertRowid);

      audit(session.id, "FOLLOW_UP", "INQUIRY", id, `${next ? next.label : "邮件发信"}：本地客户端自动同步`, {
        followUpId,
        before: { status: inquiry.status },
        after: { status: afterStatus },
        messageId,
        subject,
        source: "aerion_client"
      });
    } else {
      // INBOUND: Customer replied!
      db.prepare("UPDATE inquiries SET updated_at=datetime('now','localtime') WHERE id=?").run(id);
      const content = `收到客户回信（${fromEmail || "客户"}）：${subject || "(无主题)"}`;
      const follow = db.prepare(`
        INSERT INTO follow_ups(inquiry_id,user_id,method,content,customer_reply,created_at)
        VALUES(?,?,'邮件',?,?,datetime('now','localtime'))
      `).run(id, session.id, content, snippet || subject || "客户已回复邮件");
      followUpId = Number(follow.lastInsertRowid);

      audit(session.id, "CLIENT_INBOUND_MAIL", "INQUIRY", id, `客户回信自动同步：${subject || "(无主题)"}`, {
        followUpId,
        messageId,
        fromEmail,
        subject,
        source: "aerion_client"
      });
    }

    const evt = db.prepare(`
      INSERT INTO client_mail_events(inquiry_id,user_id,direction,message_id,from_email,to_email,subject,snippet,follow_up_id)
      VALUES(?,?,?,?,?,?,?,?,?)
    `).run(id, session.id, direction, messageId, fromEmail, toEmail, subject, snippet, followUpId);

    db.exec("COMMIT");
    return jsonOk({
      deduplicated: false,
      eventId: Number(evt.lastInsertRowid),
      followUpId,
      status: afterStatus
    });
  } catch (error) {
    try { db.exec("ROLLBACK"); } catch {}
    return jsonError(error instanceof Error ? error.message : "同步邮件事件失败", 400);
  }
}
