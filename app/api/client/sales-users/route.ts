import { NextRequest } from "next/server";
import { getClientSession, jsonError, jsonOk } from "@/lib/client-auth";
import { rows } from "@/lib/db";

export async function GET(req: NextRequest) {
  const session = await getClientSession(req);
  if (!session) return jsonError("未登录或登录已过期",401);
  if (!["LEADER","INTAKE"].includes(session.role)) return jsonError("无权查看可分配业务员",403);
  const items = rows<{id:number;username:string;displayName:string;email:string;pendingCount:number;overdueCount:number}>(`
    SELECT u.id,u.username,u.display_name displayName,COALESCE(m.email,'') email,
      (SELECT COUNT(*) FROM inquiries i WHERE i.owner_id=u.id AND i.accepted_at IS NULL
        AND i.status NOT IN ('WON','LOST','NO_REPLY','PUBLIC_POOL','REPORTED')) pendingCount,
      (SELECT COUNT(*) FROM inquiries i WHERE i.owner_id=u.id AND i.accepted_at IS NOT NULL
        AND COALESCE(i.reminder_overdue_at,i.next_follow_up_at)<=datetime('now','localtime')
        AND i.status NOT IN ('WON','LOST','NO_REPLY','PUBLIC_POOL','REPORTED')) overdueCount
    FROM users u LEFT JOIN client_mailboxes m ON m.user_id=u.id
    WHERE u.role='SALES' AND u.active=1 AND u.assignable=1 ORDER BY u.id`);
  return jsonOk({items});
}
