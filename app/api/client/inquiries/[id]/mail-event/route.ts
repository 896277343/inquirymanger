import { NextRequest } from "next/server";
import { getClientSession, jsonError, jsonOk } from "@/lib/client-auth";
import { audit, db, row } from "@/lib/db";
import { classifyMailEvent, customerAddresses, mailAddresses, mailParticipantsMatch, mailStageTransitions, type MailDirection, type MailStageIntent } from "@/lib/client-mail";

type EventBody = {
  direction?: MailDirection; messageId?: string; mailboxEmail?: string; occurredAt?: string;
  fromEmail?: string; toEmail?: string; subject?: string; snippet?: string;
  stageIntent?: MailStageIntent; stageIntentId?: string; linkConfirmed?: boolean;
};

export async function POST(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  const session = await getClientSession(req);
  if (!session) return jsonError("未登录或登录已过期", 401);
  if (session.role !== "SALES") return jsonError("仅负责业务员可同步邮件", 403);
  const id = Number((await context.params).id);
  if (!Number.isSafeInteger(id) || id <= 0) return jsonError("询盘编号不正确", 400);

  let body: EventBody;
  try { body = await req.json(); } catch { return jsonError("请求格式不正确", 400); }
  if (!body || (body.direction !== "INBOUND" && body.direction !== "OUTBOUND")) return jsonError("邮件方向不正确", 400);
  const direction = body.direction;
  const messageId = String(body.messageId || "").trim().slice(0, 300);
  const mailbox = mailAddresses(String(body.mailboxEmail || ""));
  const fromEmail = String(body.fromEmail || "").trim().slice(0, 500);
  const toEmail = String(body.toEmail || "").trim().slice(0, 1000);
  const subject = String(body.subject || "").replace(/[\r\n]+/g, " ").trim().slice(0, 300);
  const snippet = String(body.snippet || "").trim().slice(0, 600);
  const stageIntent = body.stageIntent || "NONE";
  if (!messageId) return jsonError("缺少 messageId", 400);
  if (mailbox.length !== 1) return jsonError("请提供当前企业邮箱地址", 400);
  if (stageIntent !== "NONE" && !Object.hasOwn(mailStageTransitions, stageIntent)) return jsonError("沟通阶段选择不正确", 400);
  if (direction === "INBOUND" && stageIntent !== "NONE") return jsonError("客户来信不能推进业务员沟通阶段", 400);
  if (stageIntent !== "NONE" && !body.stageIntentId) return jsonError("推进沟通阶段前请先获取本次发信凭据", 400);
  if (!body.occurredAt || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(body.occurredAt)) {
    return jsonError("请提供带时区的邮件实际时间 occurredAt", 400);
  }
  const occurredMs = Date.parse(body.occurredAt);
  if (!Number.isFinite(occurredMs) || occurredMs > Date.now() + 10 * 60_000) return jsonError("邮件时间不正确", 400);
  const occurredAt = new Date(occurredMs).toISOString();

  db.exec("BEGIN IMMEDIATE");
  try {
    const inquiry = row<{
      id: number; customer_id: number; owner_id: number | null; status: string; accepted_at: string | null;
      assigned_at: string | null; primary_email: string; alternate_emails: string | null;
    }>(`SELECT i.id,i.customer_id,i.owner_id,i.status,i.accepted_at,i.assigned_at,
      c.primary_email,c.alternate_emails FROM inquiries i JOIN customers c ON c.id=i.customer_id WHERE i.id=?`, id);
    if (!inquiry || inquiry.owner_id !== session.id) throw new Error("只能关联自己当前负责的询盘");
    const customers = customerAddresses(inquiry.primary_email, inquiry.alternate_emails);
    if (!mailParticipantsMatch({ direction, mailbox: mailbox[0], from: fromEmail, to: toEmail, customers })) {
      throw new Error("邮件收发地址与当前企业邮箱及询盘客户邮箱不匹配");
    }
    const otherActive = row<{ count: number }>(`SELECT COUNT(*) count FROM inquiries
      WHERE customer_id=? AND owner_id=? AND id<>? AND status NOT IN ('NO_REPLY','PUBLIC_POOL','WON','LOST')`,
      inquiry.customer_id, session.id, id)?.count || 0;
    if (otherActive > 0 && body.linkConfirmed !== true) {
      throw new Error("该客户有多条在跟进的询盘，请先在客户端确认本邮件关联哪一条");
    }

    const bound = row<{ email: string; connected_at: string }>("SELECT email,connected_at FROM client_mailboxes WHERE user_id=?", session.id);
    if (!bound) throw new Error("请先调用邮箱连接接口建立历史同步基线");
    if (bound.email !== mailbox[0]) throw new Error("当前账号已绑定另一企业邮箱，请联系管理员核对");
    const baseline = bound.connected_at;
    const eventLocal = row<{ value: string }>("SELECT strftime('%Y-%m-%d %H:%M:%f',?,'localtime') value", occurredAt)!.value;

    const existing = row<{ id: number; inquiry_id: number; follow_up_id: number | null; classification: string }>(
      `SELECT id,inquiry_id,follow_up_id,classification FROM client_mail_events
        WHERE ((user_id=? AND mailbox_email=?) OR (inquiry_id=? AND mailbox_email=''))
          AND direction=? AND message_id=? LIMIT 1`,
      session.id, mailbox[0], id, direction, messageId);
    if (existing) {
      if (existing.inquiry_id !== id) throw new Error("该邮件已关联另一条询盘，请先处理关联关系");
      db.exec("COMMIT");
      return jsonOk({ deduplicated: true, eventId: existing.id, followUpId: existing.follow_up_id, classification: existing.classification, status: inquiry.status });
    }

    const bareMessageId = messageId.replace(/^<|>$/g, "");
    const webSent = direction === "OUTBOUND" && Boolean(row<{ id: number }>(`SELECT id FROM email_send_events
      WHERE inquiry_id=? AND status='ACCEPTED' AND message_id IN (?,?)
      UNION ALL SELECT id FROM email_repeat_events WHERE inquiry_id=? AND status='ACCEPTED' AND message_id IN (?,?) LIMIT 1`,
      id, bareMessageId, `<${bareMessageId}>`, id, bareMessageId, `<${bareMessageId}>`));
    let classification: ReturnType<typeof classifyMailEvent> | "STAGE_ADVANCED" = classifyMailEvent({ occurredAt: eventLocal, mailboxConnectedAt: baseline,
      assignedAt: inquiry.assigned_at, webSent });
    let followUpId: number | null = null;
    let afterStatus = inquiry.status;

    if (classification === "LIVE" && direction === "OUTBOUND" && stageIntent !== "NONE") {
      const next = mailStageTransitions[stageIntent];
      const intent = row<{ inquiry_id: number; user_id: number; mailbox_email: string; to_email: string;
        stage_intent: string; created_at: string; expires_at: string; consumed_at: string | null }>(
        "SELECT * FROM client_mail_stage_intents WHERE id=?", String(body.stageIntentId));
      if (!intent || intent.inquiry_id !== id || intent.user_id !== session.id || intent.mailbox_email !== mailbox[0] ||
          intent.stage_intent !== stageIntent || !mailAddresses(toEmail).includes(intent.to_email) ||
          intent.consumed_at || intent.expires_at <= row<{ value: string }>("SELECT datetime('now','localtime') value")!.value ||
          eventLocal < row<{ value: string }>("SELECT datetime(?,'-5 minutes') value", intent.created_at)!.value) {
        throw new Error("本次沟通发信凭据无效或已过期，请重新选择沟通阶段");
      }
      if (!inquiry.accepted_at || eventLocal < inquiry.accepted_at || !next.from.includes(inquiry.status)) {
        throw new Error("当前询盘阶段与所选沟通阶段不一致，请刷新后重新选择");
      }
      if (row("SELECT 1 FROM email_send_events WHERE inquiry_id=? AND status IN ('SENDING','UNKNOWN','PARTIAL') LIMIT 1", id) ||
          row("SELECT 1 FROM email_repeat_events WHERE inquiry_id=? AND status IN ('SENDING','UNKNOWN','PARTIAL') LIMIT 1", id)) {
        throw new Error("该询盘有待核查的发信记录，暂不能推进沟通阶段");
      }
      afterStatus = next.to;
      db.prepare(`UPDATE inquiries SET status=?,next_follow_up_at=datetime('now','localtime',?),
        reminder_overdue_at=datetime('now','localtime','+5 days'),updated_at=datetime('now','localtime')
        WHERE id=? AND owner_id=?`).run(next.to, `+${next.days} days`, id, session.id);
      const follow = db.prepare(`INSERT INTO follow_ups(inquiry_id,user_id,method,content,next_follow_up_at,created_at)
        VALUES(?,?,'邮件',?,datetime('now','localtime',?),datetime('now','localtime'))`)
        .run(id, session.id, `${next.label}（邮件客户端）：${subject || "(无主题)"}`, `+${next.days} days`);
      followUpId = Number(follow.lastInsertRowid);
      audit(session.id, "FOLLOW_UP", "INQUIRY", id, `${next.label}：邮件客户端发信`, {
        followUpId, before: { status: inquiry.status }, after: { status: next.to },
        messageId, stageIntent, source: "mail_client"
      });
      db.prepare("UPDATE client_mail_stage_intents SET consumed_at=datetime('now','localtime'),message_id=? WHERE id=?")
        .run(messageId, String(body.stageIntentId));
      classification = "STAGE_ADVANCED";
    } else if (classification === "LIVE") {
      db.prepare("UPDATE inquiries SET updated_at=datetime('now','localtime') WHERE id=?").run(id);
      audit(session.id, direction === "INBOUND" ? "CLIENT_INBOUND_MAIL" : "CLIENT_OUTBOUND_MAIL", "INQUIRY", id,
        `${direction === "INBOUND" ? "收到客户邮件" : "发送客户邮件"}：${subject || "(无主题)"}`,
        { messageId, source: "mail_client" });
    }

    const evt = db.prepare(`INSERT INTO client_mail_events
      (inquiry_id,user_id,direction,message_id,mailbox_email,occurred_at,classification,stage_intent,
       from_email,to_email,subject,snippet,follow_up_id)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(id, session.id, direction, messageId, mailbox[0], eventLocal, classification,
        classification === "STAGE_ADVANCED" ? stageIntent : "NONE", fromEmail, toEmail, subject, snippet, followUpId);
    db.exec("COMMIT");
    return jsonOk({ deduplicated: false, eventId: Number(evt.lastInsertRowid), followUpId, classification, status: afterStatus });
  } catch (error) {
    try { db.exec("ROLLBACK"); } catch {}
    return jsonError(error instanceof Error ? error.message : "同步邮件事件失败", 400);
  }
}
