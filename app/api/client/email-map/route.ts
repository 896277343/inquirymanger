import { NextRequest } from "next/server";
import { getClientSession, jsonError, jsonOk } from "@/lib/client-auth";
import { rows } from "@/lib/db";
import { isWhatsAppOnly } from "@/lib/contact";
import { productLabel, statuses } from "@/lib/labels";

type RawRow = {
  id: number;
  inquiry_no: string;
  status: string;
  owner_id: number | null;
  owner_name: string | null;
  product_category: string;
  primary_email: string;
  alternate_emails: string | null;
  customer_name: string | null;
  company: string | null;
  country: string | null;
  next_follow_up_at: string | null;
  accepted_at: string | null;
  updated_at: string;
  latest_follow_up: string | null;
  latest_follow_up_at: string | null;
  follow_up_count: number;
  crm_customer_id: number | null;
  is_overdue: number;
};

function extractEmails(primary: string, alternates: string | null): string[] {
  const out = new Set<string>();
  if (primary && !isWhatsAppOnly(primary) && primary.includes("@")) {
    out.add(primary.trim().toLowerCase());
  }
  if (alternates) {
    for (const part of alternates.split(/[,;\s\r\n]+/)) {
      const cleaned = part.trim().toLowerCase();
      if (cleaned && cleaned.includes("@")) out.add(cleaned);
    }
  }
  return [...out];
}

export async function GET(req: NextRequest) {
  const session = await getClientSession(req);
  if (!session) return jsonError("未登录或登录已过期", 401);

  const isSales = session.role === "SALES";
  const list = rows<RawRow>(`
    SELECT
      i.id, i.inquiry_no, i.status, i.owner_id, u.display_name owner_name,
      i.product_category, i.next_follow_up_at, i.accepted_at, i.updated_at,
      c.primary_email, c.alternate_emails, c.name customer_name, c.company, c.country,
      cs.crm_customer_id,
      (SELECT f.content FROM follow_ups f WHERE f.inquiry_id=i.id ORDER BY f.created_at DESC, f.id DESC LIMIT 1) latest_follow_up,
      (SELECT f.created_at FROM follow_ups f WHERE f.inquiry_id=i.id ORDER BY f.created_at DESC, f.id DESC LIMIT 1) latest_follow_up_at,
      (SELECT COUNT(*) FROM follow_ups f WHERE f.inquiry_id=i.id) follow_up_count,
      CASE WHEN i.accepted_at IS NOT NULL
        AND COALESCE(i.reminder_overdue_at,i.next_follow_up_at)<=datetime('now','localtime')
        AND i.status NOT IN ('WON','LOST','NO_REPLY','PUBLIC_POOL') THEN 1 ELSE 0 END is_overdue
    FROM inquiries i
    JOIN customers c ON c.id=i.customer_id
    LEFT JOIN users u ON u.id=i.owner_id
    LEFT JOIN crm_syncs cs ON cs.inquiry_id=i.id
    ${isSales ? "WHERE i.owner_id=?" : ""}
    ORDER BY i.updated_at DESC, i.id DESC
    LIMIT 2000
  `, ...(isSales ? [session.id] : []));

  const items = list
    .map(item => ({
      inquiryId: item.id,
      inquiryNo: item.inquiry_no || `#${item.id}`,
      status: item.status,
      statusLabel: statuses[item.status] || item.status,
      ownerId: item.owner_id,
      ownerName: item.status === "NO_REPLY" || item.status === "PUBLIC_POOL" ? "公海" : item.owner_name || "待分配",
      isMine: item.owner_id === session.id,
      productCategory: productLabel(item.product_category),
      productCategoryCode: item.product_category,
      customerName: item.customer_name || "",
      company: item.company || "",
      country: item.country || "",
      emails: extractEmails(item.primary_email, item.alternate_emails),
      nextFollowUpAt: item.next_follow_up_at || "",
      acceptedAt: item.accepted_at || "",
      latestFollowUp: item.latest_follow_up || "",
      latestFollowUpAt: item.latest_follow_up_at || "",
      followUpCount: Number(item.follow_up_count || 0),
      crmCustomerId: item.crm_customer_id || 0,
      isOverdue: Boolean(item.is_overdue),
      updatedAt: item.updated_at
    }))
    .filter(item => item.emails.length > 0);

  return jsonOk({ items, syncedAt: new Date().toISOString() });
}
