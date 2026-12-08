import { NextRequest } from "next/server";
import { getClientSession, jsonError, jsonOk } from "@/lib/client-auth";
import { audit, db, row } from "@/lib/db";
import {
  autoStageTransitions,
  classifyMailEvent,
  customerAddresses,
  mailAddresses,
  mailCustomerMatches,
  type MailDirection
} from "@/lib/client-mail";

type EventBody = {
  direction?: MailDirection;
  messageId?: string;
  mailboxEmail?: string;
  occurredAt?: string;
  fromEmail?: string;
  toEmail?: string;
  subject?: string;
  snippet?: string;
  bodyText?: string;
  isHistorical?: boolean;
  advanceStage?: boolean;
  linkConfirmed?: boolean;
};

export async function POST(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  const session = await getClientSession(req);
  if (!session) return jsonError("未登录或登录已过期", 401);
  if (session.role !== "SALES") return jsonError("仅负责业务员可同步邮件回执", 403);

  const id = Number((await context.params).id);
  if (!Number.isSafeInteger(id) || id <= 0) return jsonError("询盘编号不正确", 400);

  let body: EventBody;
  try {
    body = await req.json();
  } catch {
    return jsonError("请求格式不正确", 400);
  }
  if (!body || (body.direction !== "INBOUND" && body.direction !== "OUTBOUND")) {
    return jsonError("邮件方向不正确", 400);
  }

  const direction = body.direction;
  const messageId = String(body.messageId || "").trim().slice(0, 300);
  if (!messageId) return jsonError("缺少 messageId", 400);

  const fromEmail = String(body.fromEmail || "").trim().slice(0, 500);
  const toEmail = String(body.toEmail || "").trim().slice(0, 1000);
  const subject = String(body.subject || "").replace(/[\r\n]+/g, " ").trim().slice(0, 300);
  const snippet = String(body.snippet || "").trim().slice(0, 600);
  const bodyText = String(body.bodyText || "").trim().slice(0, 10000);
  const isHistorical = body.isHistorical === true;
  const wantAdvance = direction === "OUTBOUND" && body.advanceStage !== false;

  // Record whichever salesperson address was actually used (any company domain suffix allowed)
  const inferredMailbox = mailAddresses(String(body.mailboxEmail || ""))[0]
    || (direction === "OUTBOUND" ? mailAddresses(fromEmail)[0] : mailAddresses(toEmail)[0])
    || "";

  // Parse occurredAt (ISO-8601 with timezone). Defaults to server now when omitted on live send.
  let occurredIso = new Date().toISOString();
  if (body.occurredAt) {
    if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(body.occurredAt)) {
      return jsonError("邮件时间 occurredAt 格式不正确（需包含时区）", 400);
    }
    const occurredMs = Date.parse(body.occurredAt);
    if (!Number.isFinite(occurredMs) || occurredMs > Date.now() + 10 * 60_000) {
      return jsonError("邮件时间不正确", 400);
    }
    occurredIso = new Date(occurredMs).toISOString();
  }

  db.exec("BEGIN IMMEDIATE");
  try {
    const inquiry = row<{
      id: number;
      customer_id: number;
      owner_id: number | null;
      status: string;
      accepted_at: string | null;
      assigned_at: string | null;
      primary_email: string;
      alternate_emails: string | null;
    }>(`
      SELECT i.id, i.customer_id, i.owner_id, i.status, i.accepted_at, i.assigned_at,
        c.primary_email, c.alternate_emails
      FROM inquiries i
      JOIN customers c ON c.id=i.customer_id
      WHERE i.id=?
    `, id);

    if (!inquiry || inquiry.owner_id !== session.id) {
      throw new Error("只能同步自己当前负责的询盘邮件");
    }

    const customers = customerAddresses(inquiry.primary_email, inquiry.alternate_emails);
    if (!mailCustomerMatches({ direction, from: fromEmail, to: toEmail, customers })) {
      throw new Error("邮件收发地址与该询盘客户邮箱不匹配");
    }

    const otherActive = row<{ count: number }>(`
      SELECT COUNT(*) count FROM inquiries
      WHERE customer_id=? AND owner_id=? AND id<>?
        AND status NOT IN ('NO_REPLY','PUBLIC_POOL','WON','LOST')
    `, inquiry.customer_id, session.id, id)?.count || 0;
    if (otherActive > 0 && body.linkConfirmed !== true) {
      throw new Error("该客户有多条在跟进的询盘，请先在客户端确认关联哪一条");
    }

    // Deduplicate per (user_id, direction, message_id) regardless of which alias/suffix received it
    const existing = row<{ id: number; inquiry_id: number; follow_up_id: number | null; classification: string }>(
      `SELECT id, inquiry_id, follow_up_id, classification
       FROM client_mail_events
       WHERE user_id=? AND direction=? AND message_id=?
       LIMIT 1`,
      session.id, direction, messageId
    );
    if (existing) {
      db.exec("COMMIT");
      return jsonOk({
        deduplicated: true,
        eventId: existing.id,
        followUpId: existing.follow_up_id,
        classification: existing.classification,
        status: inquiry.status
      });
    }

    const eventLocal = row<{ value: string }>(
      "SELECT strftime('%Y-%m-%d %H:%M:%f',?,'localtime') value",
      occurredIso
    )!.value;

    // Give a 2-minute clock-skew grace window relative to assigned_at
    const assignedAtGrace = inquiry.assigned_at
      ? row<{ value: string }>("SELECT datetime(?,'-2 minutes') value", inquiry.assigned_at)!.value
      : null;

    const bareMessageId = messageId.replace(/^<|>$/g, "");
    const webSent = direction === "OUTBOUND" && Boolean(row<{ id: number }>(`
      SELECT id FROM email_send_events
      WHERE inquiry_id=? AND status='ACCEPTED' AND message_id IN (?,?)
      UNION ALL
      SELECT id FROM email_repeat_events
      WHERE inquiry_id=? AND status='ACCEPTED' AND message_id IN (?,?)
      LIMIT 1
    `, id, bareMessageId, `<${bareMessageId}>`, id, bareMessageId, `<${bareMessageId}>`));

    let classification: ReturnType<typeof classifyMailEvent> | "STAGE_ADVANCED" = classifyMailEvent({
      occurredAt: eventLocal,
      assignedAtGrace,
      isHistorical,
      webSent
    });
    let followUpId: number | null = null;
    let afterStatus = inquiry.status;

    if (classification === "LIVE" && direction === "OUTBOUND" && wantAdvance) {
      const hasPendingWebSend = Boolean(
        row("SELECT 1 FROM email_send_events WHERE inquiry_id=? AND status IN ('SENDING','UNKNOWN','PARTIAL') LIMIT 1", id) ||
        row("SELECT 1 FROM email_repeat_events WHERE inquiry_id=? AND status IN ('SENDING','UNKNOWN','PARTIAL') LIMIT 1", id)
      );

      // Avoid double-advancing two stages if salesperson sends two quick emails/attachments within 10 minutes
      const recentAdvanced = Boolean(row(
        `SELECT 1 FROM client_mail_events
         WHERE inquiry_id=? AND direction='OUTBOUND' AND classification='STAGE_ADVANCED'
           AND created_at >= datetime('now','localtime','-10 minutes')
         LIMIT 1`,
        id
      ));

      if (!hasPendingWebSend && !recentAdvanced) {
        let currentStatus = inquiry.status;
        if (currentStatus === "NEW" && !inquiry.accepted_at) {
          db.prepare(`
            UPDATE inquiries
            SET accepted_at=datetime('now','localtime'),
                accept_method='邮件客户端',
                status='ACCEPTED',
                updated_at=datetime('now','localtime')
            WHERE id=? AND owner_id=?
          `).run(id, session.id);
          currentStatus = "ACCEPTED";
        }

        const next = autoStageTransitions[currentStatus];
        if (next) {
          afterStatus = next.to;
          db.prepare(`
            UPDATE inquiries
            SET status=?,
                accept_method=COALESCE(accept_method,'邮件客户端'),
                next_follow_up_at=datetime('now','localtime',?),
                reminder_overdue_at=datetime('now','localtime','+5 days'),
                updated_at=datetime('now','localtime')
            WHERE id=? AND owner_id=?
          `).run(next.to, `+${next.days} days`, id, session.id);

          const content = `${next.label}（邮件客户端）：${subject || "(无主题)"}${snippet ? `\n摘要：${snippet}` : ""}`;
          const follow = db.prepare(`
            INSERT INTO follow_ups(inquiry_id,user_id,method,content,next_follow_up_at,created_at)
            VALUES(?,?,'邮件',?,datetime('now','localtime',?),datetime('now','localtime'))
          `).run(id, session.id, content, `+${next.days} days`);
          followUpId = Number(follow.lastInsertRowid);

          audit(session.id, "FOLLOW_UP", "INQUIRY", id, `${next.label}：邮件客户端自动回执`, {
            followUpId,
            before: { status: inquiry.status },
            after: { status: next.to },
            messageId,
            fromEmail,
            source: "mail_client"
          });
          classification = "STAGE_ADVANCED";
        }
      }
    }

    if (classification === "LIVE") {
      db.prepare("UPDATE inquiries SET updated_at=datetime('now','localtime') WHERE id=?").run(id);
      audit(
        session.id,
        direction === "INBOUND" ? "CLIENT_INBOUND_MAIL" : "CLIENT_OUTBOUND_MAIL",
        "INQUIRY",
        id,
        `${direction === "INBOUND" ? "收到客户邮件" : "发送客户邮件"}：${subject || "(无主题)"}`,
        { messageId, fromEmail, toEmail, source: "mail_client" }
      );
    }

    const evt = db.prepare(`
      INSERT INTO client_mail_events
        (inquiry_id, user_id, direction, message_id, mailbox_email, occurred_at, classification,
         stage_intent, from_email, to_email, subject, snippet, body_text, follow_up_id)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    `).run(
      id,
      session.id,
      direction,
      messageId,
      inferredMailbox,
      eventLocal,
      classification,
      classification === "STAGE_ADVANCED" ? "AUTO" : "NONE",
      fromEmail,
      toEmail,
      subject,
      snippet,
      bodyText || null,
      followUpId
    );

    db.exec("COMMIT");
    return jsonOk({
      deduplicated: false,
      eventId: Number(evt.lastInsertRowid),
      followUpId,
      classification,
      status: afterStatus
    });
  } catch (error) {
    try { db.exec("ROLLBACK"); } catch {}
    return jsonError(error instanceof Error ? error.message : "同步邮件回执失败", 400);
  }
}
