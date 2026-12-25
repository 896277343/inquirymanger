import { audit, db, row } from "./db";

export function reportInquiryToLeader(id: number, userId: number, reasonInput: string) {
  const reason = reasonInput.trim();
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error("询盘编号不正确");
  if (reason.length < 5 || reason.length > 1000) throw new Error("请填写5至1000字的上报原因");

  db.exec("BEGIN IMMEDIATE");
  try {
    const inquiry = row<{ owner_id: number | null; status: string; accepted_at: string | null }>(
      "SELECT owner_id,status,accepted_at FROM inquiries WHERE id=?", id);
    if (!inquiry || inquiry.owner_id !== userId ||
      ["REPORTED", "PUBLIC_POOL", "NO_REPLY", "WON", "LOST"].includes(inquiry.status)) {
      throw new Error("只能上报自己当前负责且未结束的询盘");
    }
    const pending = row(`SELECT 1 FROM email_send_events WHERE inquiry_id=? AND status IN ('SENDING','UNKNOWN','PARTIAL')
      UNION ALL SELECT 1 FROM email_repeat_events WHERE inquiry_id=? AND status IN ('SENDING','UNKNOWN','PARTIAL') LIMIT 1`, id, id);
    if (pending) throw new Error("该询盘有待核查的发信记录，请先联系领导核查");

    const result = db.prepare(`UPDATE inquiries SET owner_id=NULL,status='REPORTED',assigned_at=NULL,
      accepted_at=NULL,accept_method=NULL,next_follow_up_at=NULL,reminder_overdue_at=NULL,
      updated_at=datetime('now','localtime') WHERE id=? AND owner_id=?`).run(id, userId);
    if (result.changes !== 1) throw new Error("询盘负责人已变化，请刷新后重试");
    audit(userId, "REPORT", "INQUIRY", id, `业务员上报领导：${reason}`, {
      reason, fromOwnerId: userId,
      before: { status: inquiry.status, accepted_at: inquiry.accepted_at },
      after: { status: "REPORTED", owner_id: null }
    });
    db.exec("COMMIT");
    return { id, status: "REPORTED" as const };
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
