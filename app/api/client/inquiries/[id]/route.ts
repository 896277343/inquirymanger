import { NextRequest } from "next/server";
import { getClientSession, jsonError, jsonOk } from "@/lib/client-auth";
import { row, rows } from "@/lib/db";
import { productLabel, sources, statuses } from "@/lib/labels";
import { isWhatsAppOnly } from "@/lib/contact";
import { emailStageName, nextEmailStage } from "@/lib/email-stage";
import { mailContext, plainTextToHtml, renderMailHtml, renderMailText } from "@/lib/mail-template";
import { cleanMailHtml } from "@/lib/mail-html";
import { DEVELOPMENT_CC } from "@/lib/smtp";

export async function GET(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  const session = await getClientSession(req);
  if (!session) return jsonError("未登录或登录已过期", 401);

  const id = Number((await context.params).id);
  if (!Number.isSafeInteger(id) || id <= 0) return jsonError("询盘编号不正确", 400);

  const q = row<{
    id: number; inquiry_no: string; customer_id: number; primary_email: string;
    name: string | null; company: string | null; country: string | null; phone: string | null;
    alternate_emails: string | null; note: string | null; source: string; product_category: string;
    requirement: string; status: string; owner_id: number | null; owner_name: string | null;
    assigned_at: string | null; accepted_at: string | null; next_follow_up_at: string | null;
    reminder_overdue_at: string | null; deal_amount: number | null; currency: string;
    created_at: string; updated_at: string;
  }>(`
    SELECT i.*, c.primary_email, c.name, c.company, c.country, c.phone, c.alternate_emails, c.note,
      u.display_name owner_name
    FROM inquiries i
    JOIN customers c ON c.id=i.customer_id
    LEFT JOIN users u ON u.id=i.owner_id
    WHERE i.id=?
  `, id);

  if (!q) return jsonError("未找到该询盘", 404);
  if ((session.role === "SALES" && q.owner_id !== session.id) || (session.role === "INTAKE" && q.status === "REPORTED")) {
    return jsonError("无权查看他人负责的询盘", 403);
  }

  const isMine = q.owner_id === session.id;
  const canOperate = isMine && session.role === "SALES";

  const follows = rows<{
    id: number; user_id: number; user_name: string; method: string; content: string;
    customer_reply: string | null; next_follow_up_at: string | null; created_at: string;
  }>(`
    SELECT f.id, f.user_id, u.display_name user_name, f.method, f.content, f.customer_reply,
      f.next_follow_up_at, f.created_at
    FROM follow_ups f
    JOIN users u ON u.id=f.user_id
    WHERE f.inquiry_id=?
    ORDER BY f.created_at DESC, f.id DESC
    LIMIT 100
  `, id);

  const mailEvents = rows<{
    id: number; direction: string; message_id: string; from_email: string; to_email: string;
    subject: string; snippet: string; body_text: string | null; created_at: string; occurred_at: string | null;
    classification: string; stage_intent: string; user_name: string | null;
  }>(`
    SELECT e.id, e.direction, e.message_id, e.from_email, e.to_email, e.subject, e.snippet, e.body_text, e.created_at,
      e.occurred_at,e.classification,e.stage_intent,
      u.display_name user_name
    FROM client_mail_events e
    LEFT JOIN users u ON u.id=e.user_id
    WHERE e.inquiry_id=?
    ORDER BY COALESCE(e.occurred_at, e.created_at) DESC, e.id DESC
    LIMIT 100
  `, id);

  const crmSync = row<{ crm_customer_id: number | null; crm_contact_created: number; synced_at: string | null; last_error: string | null }>(
    "SELECT crm_customer_id, crm_contact_created, synced_at, last_error FROM crm_syncs WHERE inquiry_id=?",
    id
  );

  const auditLogs = rows<{
    id: number; user_name: string | null; action: string; entity_type: string;
    summary: string; details: string | null; created_at: string;
  }>(`
    SELECT a.id, u.display_name user_name, a.action, a.entity_type, a.summary, a.details, a.created_at
    FROM audit_logs a LEFT JOIN users u ON u.id=a.user_id
    WHERE ((a.entity_type='INQUIRY' AND a.entity_id=?)
      OR (a.entity_type='CUSTOMER' AND a.entity_id=? AND a.action='UPDATE'))
      AND (? <> 'SALES' OR a.summary NOT IN ('标记内部重点跟进','取消内部重点跟进'))
    ORDER BY a.created_at DESC, a.id DESC
    LIMIT 100
  `, id, q.customer_id, session.role);

  const freeDomains = new Set([
    "gmail.com", "googlemail.com", "yahoo.com", "outlook.com", "hotmail.com", "live.com",
    "icloud.com", "qq.com", "foxmail.com", "163.com", "126.com", "sina.com", "aliyun.com",
    "protonmail.com", "yandex.ru", "mail.ru", "naver.com", "aol.com", "zoho.com"
  ]);
  const cleanEmail = isWhatsAppOnly(q.primary_email) ? "" : q.primary_email.trim().toLowerCase();
  const domain = cleanEmail.split("@")[1] || "";
  const corpDomain = domain && !freeDomains.has(domain) ? domain : "";
  const relatedInquiries = cleanEmail ? rows<{
    id: number; inquiry_no: string | null; primary_email: string; company: string | null;
    owner_id: number | null; owner_name: string | null; status: string; created_at: string;
  }>(`
    SELECT i.id, i.inquiry_no, c.primary_email, c.company, u.display_name owner_name,
      i.owner_id, i.status, i.created_at
    FROM inquiries i
    JOIN customers c ON c.id=i.customer_id
    LEFT JOIN users u ON u.id=i.owner_id
    WHERE i.id<>?
      AND (lower(c.primary_email)=? ${corpDomain ? "OR lower(substr(c.primary_email,instr(c.primary_email,'@')+1))=?" : ""})
      AND (? <> 'SALES' OR i.status NOT IN ('NO_REPLY','PUBLIC_POOL','REPORTED'))
    ORDER BY i.created_at DESC, i.id DESC
    LIMIT 20
  `, ...(corpDomain ? [id, cleanEmail, corpDomain, session.role] : [id, cleanEmail, session.role])) : [];

  const stage = isMine ? nextEmailStage(id, q.status, q.accepted_at) : null;
  const tplRows = isMine
    ? rows<{ id: number; name: string; stage: number; subject: string; body: string; body_html: string | null }>(
        "SELECT id, name, stage, subject, body, body_html FROM email_templates WHERE user_id=? ORDER BY stage, id",
        session.id
      )
    : [];

  const ctxVars = mailContext({
    customerName: q.name,
    company: q.company,
    product: q.product_category,
    requirement: q.requirement,
    senderName: session.name,
    email: isWhatsAppOnly(q.primary_email) ? "" : q.primary_email,
    inquiryNo: q.inquiry_no || `#${q.id}`
  });

  const templates = tplRows.map(t => ({
    id: t.id,
    name: t.name,
    stage: t.stage,
    stageLabel: emailStageName[t.stage] || `阶段 ${t.stage}`,
    subject: renderMailText(t.subject, ctxVars).replace(/[\r\n]+/g, " ").trim(),
    bodyText: renderMailText(t.body, ctxVars).trim(),
    bodyHtml: cleanMailHtml(renderMailHtml(cleanMailHtml(t.body_html || plainTextToHtml(t.body)), ctxVars))
  }));

  return jsonOk({
    inquiry: {
      id: q.id,
      inquiryNo: q.inquiry_no || `#${q.id}`,
      primaryEmail: isWhatsAppOnly(q.primary_email) ? "" : q.primary_email,
      isWhatsAppOnly: isWhatsAppOnly(q.primary_email),
      customerName: q.name || "",
      company: q.company || "",
      country: q.country || "",
      phone: q.phone || "",
      alternateEmails: q.alternate_emails || "",
      note: q.note || "",
      source: q.source,
      sourceLabel: sources[q.source] || q.source,
      productCategory: productLabel(q.product_category),
      productCategoryCode: q.product_category,
      requirement: q.requirement,
      status: q.status,
      statusLabel: statuses[q.status] || q.status,
      ownerId: q.owner_id || 0,
      ownerName: q.status === "NO_REPLY" || q.status === "PUBLIC_POOL" ? "公海" : q.owner_name || "待分配",
      isMine,
      canOperate,
      assignedAt: q.assigned_at || "",
      acceptedAt: q.accepted_at || "",
      nextFollowUpAt: q.next_follow_up_at || "",
      reminderOverdueAt: q.reminder_overdue_at || "",
      dealAmount: q.deal_amount || 0,
      currency: q.currency || "USD",
      createdAt: q.created_at,
      updatedAt: q.updated_at,
      nextEmailStage: stage || 0,
      nextEmailStageLabel: stage ? (emailStageName[stage] || "") : "",
      developmentCc: DEVELOPMENT_CC,
      crmCustomerId: crmSync?.crm_customer_id || 0,
      crmSyncedAt: crmSync?.synced_at || "",
      crmLastError: crmSync?.last_error || ""
    },
    followUps: follows.map(f => ({
      id: f.id,
      userName: f.user_name,
      method: f.method,
      content: f.content,
      customerReply: f.customer_reply || "",
      nextFollowUpAt: f.next_follow_up_at || "",
      createdAt: f.created_at
    })),
    mailEvents: mailEvents.map(e => ({
      id: e.id,
      direction: e.direction,
      messageId: e.message_id,
      fromEmail: e.from_email,
      toEmail: e.to_email,
      subject: e.subject,
      snippet: e.snippet,
      bodyText: e.body_text || "",
      occurredAt: e.occurred_at || "",
      classification: e.classification,
      stageIntent: e.stage_intent,
      userName: e.user_name || "",
      createdAt: e.created_at
    })),
    templates,
    auditLogs: auditLogs.map(a => ({
      id: a.id,
      userName: a.user_name || "系统",
      action: a.action,
      summary: a.entity_type === "CUSTOMER" ? `客户资料：${a.summary}` : a.summary,
      details: a.details || "",
      createdAt: a.created_at
    })),
    relatedInquiries: relatedInquiries.map(r => ({
      id: r.id,
      inquiryNo: r.inquiry_no || `#${r.id}`,
      primaryEmail: r.primary_email,
      company: r.company || "",
      ownerName: r.owner_name || "待分配",
      status: r.status,
      statusLabel: statuses[r.status] || r.status,
      matchType: r.primary_email.trim().toLowerCase() === cleanEmail ? "email" : "domain",
      createdAt: r.created_at
    }))
  });
}
