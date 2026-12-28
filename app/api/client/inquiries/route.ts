import { NextRequest } from "next/server";
import { getClientSession, jsonError, jsonOk } from "@/lib/client-auth";
import { rows } from "@/lib/db";
import { productLabel, sources, statuses } from "@/lib/labels";
import { isWhatsAppOnly } from "@/lib/contact";
import { createClientInquiry } from "@/lib/create-client-inquiry";

export async function POST(req: NextRequest) {
  const session = await getClientSession(req);
  if (!session) return jsonError("未登录或登录已过期",401);
  if (!["LEADER","INTAKE"].includes(session.role)) return jsonError("仅领导或录入分配人员可创建询盘",403);
  let body: Record<string, unknown>;
  try { body=await req.json(); } catch { return jsonError("请求格式不正确",400); }
  if(!body||typeof body!=="object"||Array.isArray(body))return jsonError("请求格式不正确",400);
  try { return jsonOk(createClientInquiry(session.id,body)); }
  catch(error){return jsonError(error instanceof Error?error.message:"创建询盘失败",400);}
}

type InquiryRow = {
  id: number;
  inquiry_no: string;
  primary_email: string;
  alternate_emails: string | null;
  customer_name: string | null;
  company: string | null;
  country: string | null;
  phone: string | null;
  product_category: string;
  requirement: string;
  source: string;
  status: string;
  owner_id: number | null;
  owner_name: string | null;
  accepted_at: string | null;
  assigned_at: string | null;
  next_follow_up_at: string | null;
  reminder_overdue_at: string | null;
  created_at: string;
  updated_at: string;
  is_overdue: number;
  follow_up_count: number;
  latest_follow_up: string | null;
  latest_follow_up_at: string | null;
  latest_follow_up_user: string | null;
  inbound_reply_count: number;
  crm_customer_id: number | null;
};

export async function GET(req: NextRequest) {
  const session = await getClientSession(req);
  if (!session) return jsonError("未登录或登录已过期", 401);

  const sp = req.nextUrl.searchParams;
  const isSales = session.role === "SALES";
  const scope = isSales ? "mine" : (sp.get("scope") === "mine" ? "mine" : "team");
  const view = sp.get("view") || "all";
  const status = (sp.get("status") || "").trim();
  const keyword = (sp.get("q") || "").trim().slice(0, 100);
  const requestedPage = Number(sp.get("page") || 1);
  const page = Number.isSafeInteger(requestedPage) && requestedPage > 0 ? requestedPage : 1;
  const requestedLimit = Number(sp.get("limit") || 100);
  const limit = Number.isSafeInteger(requestedLimit) ? Math.min(200, Math.max(10, requestedLimit)) : 100;
  const offset = (page - 1) * limit;
  if (!Number.isSafeInteger(offset)) return jsonError("分页范围不正确", 400);

  const conditions: string[] = [];
  const values: Array<string | number> = [];

  if (isSales || scope === "mine") {
    conditions.push("i.owner_id=?");
    values.push(session.id);
  }
  if (session.role === "INTAKE") conditions.push("i.status<>'REPORTED'");
  if (status && status in statuses) {
    conditions.push("i.status=?");
    values.push(status);
  }
  if (view === "pending") {
    conditions.push("i.accepted_at IS NULL AND i.status NOT IN ('WON','LOST','NO_REPLY','PUBLIC_POOL')");
  } else if (view === "due") {
    conditions.push("i.accepted_at IS NOT NULL AND i.next_follow_up_at IS NOT NULL AND i.next_follow_up_at<=datetime('now','localtime') AND i.status NOT IN ('WON','LOST','NO_REPLY','PUBLIC_POOL')");
  } else if (view === "overdue") {
    conditions.push("i.accepted_at IS NOT NULL AND COALESCE(i.reminder_overdue_at,i.next_follow_up_at) IS NOT NULL AND COALESCE(i.reminder_overdue_at,i.next_follow_up_at)<=datetime('now','localtime') AND i.status NOT IN ('WON','LOST','NO_REPLY','PUBLIC_POOL')");
  } else if (view === "active") {
    conditions.push("i.status NOT IN ('WON','LOST','NO_REPLY','PUBLIC_POOL')");
  }

  if (keyword) {
    conditions.push(`(
      instr(lower(COALESCE(i.inquiry_no,'')),lower(?))>0
      OR instr(lower(c.primary_email),lower(?))>0
      OR instr(lower(COALESCE(c.phone,'')),lower(?))>0
      OR instr(lower(COALESCE(c.name,'')),lower(?))>0
      OR instr(lower(COALESCE(c.company,'')),lower(?))>0
      OR instr(lower(COALESCE(c.country,'')),lower(?))>0
      OR instr(lower(i.product_category),lower(?))>0
      OR instr(lower(i.requirement),lower(?))>0
      OR instr(lower(COALESCE(u.display_name,'')),lower(?))>0
    )`);
    values.push(...Array(9).fill(keyword));
  }

  const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
  const order = view === "pending"
    ? "i.assigned_at ASC, i.id ASC"
    : view === "due" || view === "overdue"
      ? "i.next_follow_up_at ASC, i.id ASC"
      : "CASE WHEN i.owner_id=? AND i.status='NEW' THEN 0 ELSE 1 END, i.updated_at DESC, i.id DESC";

  const orderParams = (view === "pending" || view === "due" || view === "overdue") ? [] : [session.id];

  const total = Number(rows<{ total: number }>(`
    SELECT COUNT(*) AS total
    FROM inquiries i
    JOIN customers c ON c.id=i.customer_id
    LEFT JOIN users u ON u.id=i.owner_id
    ${where}
  `, ...values)[0]?.total || 0);

  const list = rows<InquiryRow>(`
    SELECT
      i.id, i.inquiry_no, i.product_category, i.requirement, i.source, i.status,
      i.owner_id, u.display_name owner_name, i.accepted_at, i.assigned_at,
      i.next_follow_up_at, i.reminder_overdue_at, i.created_at, i.updated_at,
      c.primary_email, c.alternate_emails, c.name customer_name, c.company, c.country, c.phone,
      cs.crm_customer_id,
      CASE WHEN i.accepted_at IS NOT NULL
        AND COALESCE(i.reminder_overdue_at,i.next_follow_up_at)<=datetime('now','localtime')
        AND i.status NOT IN ('WON','LOST','NO_REPLY','PUBLIC_POOL') THEN 1 ELSE 0 END is_overdue,
      (SELECT COUNT(*) FROM follow_ups f WHERE f.inquiry_id=i.id) follow_up_count,
      (SELECT f.content FROM follow_ups f WHERE f.inquiry_id=i.id ORDER BY f.created_at DESC, f.id DESC LIMIT 1) latest_follow_up,
      (SELECT f.created_at FROM follow_ups f WHERE f.inquiry_id=i.id ORDER BY f.created_at DESC, f.id DESC LIMIT 1) latest_follow_up_at,
      (SELECT fu.display_name FROM follow_ups f JOIN users fu ON fu.id=f.user_id WHERE f.inquiry_id=i.id ORDER BY f.created_at DESC, f.id DESC LIMIT 1) latest_follow_up_user,
      (SELECT COUNT(*) FROM client_mail_events e WHERE e.inquiry_id=i.id AND e.direction='INBOUND' AND e.classification='LIVE') inbound_reply_count
    FROM inquiries i
    JOIN customers c ON c.id=i.customer_id
    LEFT JOIN users u ON u.id=i.owner_id
    LEFT JOIN crm_syncs cs ON cs.inquiry_id=i.id
    ${where}
    ORDER BY ${order}
    LIMIT ? OFFSET ?
  `, ...values, ...orderParams, limit, offset);

  return jsonOk({
    scope,
    total,
    page,
    pageSize: limit,
    hasMore: offset + list.length < total,
    items: list.map(item => ({
      id: item.id,
      inquiryNo: item.inquiry_no || `#${item.id}`,
      primaryEmail: isWhatsAppOnly(item.primary_email) ? "" : item.primary_email,
      isWhatsAppOnly: isWhatsAppOnly(item.primary_email),
      alternateEmails: item.alternate_emails || "",
      customerName: item.customer_name || "",
      company: item.company || "",
      country: item.country || "",
      phone: item.phone || "",
      productCategory: productLabel(item.product_category),
      productCategoryCode: item.product_category,
      requirement: item.requirement,
      source: item.source,
      sourceLabel: sources[item.source] || item.source,
      status: item.status,
      statusLabel: statuses[item.status] || item.status,
      ownerId: item.owner_id || 0,
      ownerName: item.status === "NO_REPLY" || item.status === "PUBLIC_POOL" ? "公海" : item.owner_name || "待分配",
      isMine: item.owner_id === session.id,
      acceptedAt: item.accepted_at || "",
      assignedAt: item.assigned_at || "",
      nextFollowUpAt: item.next_follow_up_at || "",
      reminderOverdueAt: item.reminder_overdue_at || "",
      createdAt: item.created_at,
      updatedAt: item.updated_at,
      isOverdue: Boolean(item.is_overdue),
      followUpCount: Number(item.follow_up_count || 0),
      latestFollowUp: item.latest_follow_up || "",
      latestFollowUpAt: item.latest_follow_up_at || "",
      latestFollowUpUser: item.latest_follow_up_user || "",
      inboundReplyCount: Number(item.inbound_reply_count || 0),
      crmCustomerId: item.crm_customer_id || 0
    }))
  });
}
