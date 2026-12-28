import { NextRequest } from "next/server";
import { getClientSession, jsonError, jsonOk } from "@/lib/client-auth";
import { db, row } from "@/lib/db";
import { DEVELOPMENT_CC } from "@/lib/smtp";

export async function GET(req: NextRequest) {
  const session = await getClientSession(req);
  if (!session) return jsonError("未登录或登录已过期", 401);
  db.prepare("UPDATE users SET last_client_seen_at=datetime('now','localtime') WHERE id=?").run(session.id);

  const stats = row<{ pending_count: number; due_count: number; overdue_count: number; my_total: number }>(
    `SELECT
      SUM(CASE WHEN owner_id=? AND status='NEW' AND accepted_at IS NULL THEN 1 ELSE 0 END) pending_count,
      SUM(CASE WHEN owner_id=? AND accepted_at IS NOT NULL AND next_follow_up_at IS NOT NULL AND next_follow_up_at<=datetime('now','localtime') AND status NOT IN ('WON','LOST','NO_REPLY','PUBLIC_POOL') THEN 1 ELSE 0 END) due_count,
      SUM(CASE WHEN owner_id=? AND accepted_at IS NOT NULL AND COALESCE(reminder_overdue_at,next_follow_up_at) IS NOT NULL AND COALESCE(reminder_overdue_at,next_follow_up_at)<=datetime('now','localtime') AND status NOT IN ('WON','LOST','NO_REPLY','PUBLIC_POOL') THEN 1 ELSE 0 END) overdue_count,
      SUM(CASE WHEN owner_id=? AND status NOT IN ('WON','LOST','NO_REPLY','PUBLIC_POOL') THEN 1 ELSE 0 END) my_total
     FROM inquiries`,
    session.id, session.id, session.id, session.id
  );
  const unanswered = row<{ count: number }>(`SELECT COUNT(DISTINCT e.inquiry_id) count
    FROM client_mail_events e JOIN inquiries i ON i.id=e.inquiry_id
    WHERE i.owner_id=? AND e.direction='INBOUND' AND e.classification='LIVE'
      AND NOT EXISTS (SELECT 1 FROM client_mail_events reply
        WHERE reply.inquiry_id=e.inquiry_id AND reply.direction='OUTBOUND'
          AND reply.occurred_at>e.occurred_at)
      AND NOT EXISTS (SELECT 1 FROM email_send_events sent
        WHERE sent.inquiry_id=e.inquiry_id AND sent.status='ACCEPTED'
          AND sent.completed_at>e.occurred_at)
      AND NOT EXISTS (SELECT 1 FROM email_repeat_events sent
        WHERE sent.inquiry_id=e.inquiry_id AND sent.status='ACCEPTED'
          AND sent.completed_at>e.occurred_at)`, session.id);

  return jsonOk({
    user: session,
    developmentCc: DEVELOPMENT_CC,
    stats: {
      pendingCount: Number(stats?.pending_count || 0),
      dueCount: Number(stats?.due_count || 0),
      overdueCount: Number(stats?.overdue_count || 0),
      myTotal: Number(stats?.my_total || 0),
      unansweredCustomerMailCount: Number(unanswered?.count || 0)
    }
  });
}
