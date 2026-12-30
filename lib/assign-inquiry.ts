import type { Session } from "./auth";
import { audit, db, row } from "./db";

export class AssignmentError extends Error {
  constructor(message: string, public status: number) { super(message); }
}

export function assignExistingInquiry(session: Session, id: number, ownerId: unknown, publicPool: boolean) {
  if (!["LEADER", "INTAKE"].includes(session.role)) throw new AssignmentError("无权分配询盘", 403);
  if (!Number.isSafeInteger(id) || id <= 0) throw new AssignmentError("询盘编号不正确", 400);
  db.exec("BEGIN IMMEDIATE");
  try {
    const inquiry = row<{created_by:number;status:string;owner_id:number|null}>(
      "SELECT created_by,status,owner_id FROM inquiries WHERE id=?", id);
    if (!inquiry) throw new AssignmentError("询盘不存在", 404);
    if (session.role === "INTAKE" && (inquiry.created_by !== session.id || inquiry.status === "REPORTED")) {
      throw new AssignmentError("仅可分配本人录入且未上报的询盘", 403);
    }
    let owner: {display_name:string} | undefined;
    if (!publicPool) {
      if (typeof ownerId !== "number" || !Number.isSafeInteger(ownerId) || ownerId <= 0) throw new AssignmentError("请选择有效业务员", 400);
      owner = row<{display_name:string}>("SELECT display_name FROM users WHERE id=? AND role='SALES' AND active=1 AND assignable=1", ownerId);
      if (!owner) throw new AssignmentError("业务员不存在、已停用或不可接收询盘", 400);
    }
    if (row(`SELECT 1 FROM email_send_events WHERE inquiry_id=? AND status IN ('SENDING','UNKNOWN','PARTIAL')
      UNION ALL SELECT 1 FROM email_repeat_events WHERE inquiry_id=? AND status IN ('SENDING','UNKNOWN','PARTIAL') LIMIT 1`, id, id)) {
      throw new AssignmentError("开发信发送结果待核查，暂不能重新分配或转入公海", 400);
    }
    const status = publicPool ? "PUBLIC_POOL" : "NEW";
    db.prepare(`UPDATE inquiries SET owner_id=?,status=?,
      assigned_at=CASE WHEN ?=1 THEN NULL ELSE datetime('now','localtime') END,
      accepted_at=NULL,accept_method=NULL,next_follow_up_at=NULL,reminder_overdue_at=NULL,
      updated_at=datetime('now','localtime') WHERE id=?`).run(publicPool ? null : ownerId as number, status, publicPool ? 1 : 0, id);
    audit(session.id, "ASSIGN", "INQUIRY", id, publicPool ? "调整至公海" : `分配给 ${owner!.display_name}`, {
      ownerId: publicPool ? null : ownerId,
      before: {status:inquiry.status,owner_id:inquiry.owner_id},
      after: {status,owner_id:publicPool ? null : ownerId}
    });
    db.exec("COMMIT");
    return {id,status,ownerId:publicPool ? 0 : ownerId as number,ownerName:owner?.display_name || ""};
  } catch (error) { db.exec("ROLLBACK"); throw error; }
}
