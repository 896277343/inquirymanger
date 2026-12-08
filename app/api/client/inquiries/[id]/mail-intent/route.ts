import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { getClientSession, jsonError, jsonOk } from "@/lib/client-auth";
import { db, row } from "@/lib/db";
import { customerAddresses, mailAddresses, mailStageTransitions, type MailStageIntent } from "@/lib/client-mail";

export async function POST(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  const session = await getClientSession(req);
  if (!session) return jsonError("未登录或登录已过期", 401);
  if (session.role !== "SALES") return jsonError("仅负责业务员可选择沟通阶段", 403);
  const id = Number((await context.params).id);
  if (!Number.isSafeInteger(id) || id <= 0) return jsonError("询盘编号不正确", 400);
  let body: { mailboxEmail?: string; toEmail?: string; stageIntent?: MailStageIntent; linkConfirmed?: boolean };
  try { body = await req.json(); } catch { return jsonError("请求格式不正确", 400); }
  const mailbox = mailAddresses(String(body?.mailboxEmail || ""));
  const recipient = mailAddresses(String(body?.toEmail || ""));
  const stage = body?.stageIntent;
  if (mailbox.length !== 1 || recipient.length !== 1 || !stage || stage === "NONE" || !Object.hasOwn(mailStageTransitions, stage)) {
    return jsonError("请指定企业邮箱、客户邮箱和沟通阶段", 400);
  }
  db.exec("BEGIN IMMEDIATE");
  try {
    const bound = row<{ email: string }>("SELECT email FROM client_mailboxes WHERE user_id=?", session.id);
    if (!bound || bound.email !== mailbox[0]) throw new Error("企业邮箱尚未绑定或与当前账号不一致");
    const inquiry = row<{ customer_id: number; owner_id: number | null; status: string; accepted_at: string | null;
      primary_email: string; alternate_emails: string | null }>(`SELECT i.customer_id,i.owner_id,i.status,i.accepted_at,c.primary_email,c.alternate_emails
      FROM inquiries i JOIN customers c ON c.id=i.customer_id WHERE i.id=?`, id);
    if (!inquiry || inquiry.owner_id !== session.id || !inquiry.accepted_at) throw new Error("请先接受自己负责的询盘");
    if (!customerAddresses(inquiry.primary_email, inquiry.alternate_emails).includes(recipient[0])) throw new Error("收件人不属于该询盘客户");
    if (!mailStageTransitions[stage].from.includes(inquiry.status)) throw new Error("当前询盘阶段与所选沟通阶段不一致");
    const otherActive = row<{ count: number }>(`SELECT COUNT(*) count FROM inquiries
      WHERE customer_id=? AND owner_id=? AND id<>? AND status NOT IN ('NO_REPLY','PUBLIC_POOL','WON','LOST')`,
      inquiry.customer_id, session.id, id)?.count || 0;
    if (otherActive > 0 && body.linkConfirmed !== true) throw new Error("该客户有多条在跟进的询盘，请确认关联询盘");
    const intentId = randomUUID();
    db.prepare(`INSERT INTO client_mail_stage_intents
      (id,inquiry_id,user_id,mailbox_email,to_email,stage_intent,expires_at)
      VALUES(?,?,?,?,?,?,datetime('now','localtime','+2 hours'))`)
      .run(intentId, id, session.id, mailbox[0], recipient[0], stage);
    db.exec("COMMIT");
    return jsonOk({ intentId, stageIntent: stage, expiresInSeconds: 7200 });
  } catch (error) {
    try { db.exec("ROLLBACK"); } catch {}
    return jsonError(error instanceof Error ? error.message : "无法准备沟通邮件", 400);
  }
}
