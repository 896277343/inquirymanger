import { row, rows } from "./db";
import { recommendationPriority, recommendationScore } from "./sales-recommendation-score";

const freeDomains = new Set(["gmail.com","googlemail.com","yahoo.com","yahoo.co.uk","outlook.com","hotmail.com","live.com","msn.com",
  "icloud.com","me.com","qq.com","foxmail.com","163.com","126.com","yeah.net","sina.com","sina.cn","aliyun.com",
  "protonmail.com","proton.me","yandex.ru","yandex.com","mail.ru","naver.com","aol.com","zoho.com","gmx.com","gmx.de","web.de"]);

export function salesRecommendations(source: string, email: string) {
  const domain = email.split("@")[1] || "";
  const corpDomain = domain && !freeDomains.has(domain) && !domain.endsWith(".invalid") ? domain : "";
  const matched = email ? row<{ id:number;name:string;inquiry_no:string;primary_email:string }>(`
    SELECT u.id,u.display_name name,i.inquiry_no,c.primary_email FROM inquiries i
    JOIN customers c ON c.id=i.customer_id JOIN users u ON u.id=i.owner_id
    WHERE u.role='SALES' AND u.active=1 AND u.assignable=1
      AND i.status NOT IN ('REPORTED','PUBLIC_POOL','NO_REPLY')
      AND (lower(c.primary_email)=? OR (?<>'' AND lower(substr(c.primary_email,instr(c.primary_email,'@')+1))=?))
    ORDER BY CASE WHEN lower(c.primary_email)=? THEN 0 ELSE 1 END,i.created_at DESC,i.id DESC LIMIT 1`,
    email,corpDomain,corpDomain,email) : undefined;

  const items = rows<{
    id:number;username:string;displayName:string;email:string;level:string;online:number;lastSeenAt:string;
    lastLoginAt:string;assignedTotal:number;lastAssignedAt:string;lastProduct:string;
    pendingCount:number;overdueCount:number;todayAssigned:number;wonCount:number;
    avgResponseMinutes:number|null;replyRate:number|null;avgReplyCycleDays:number|null;winRate:number|null;
  }>(`
    WITH mail AS (
      SELECT user_id,inquiry_id,direction,COALESCE(occurred_at,created_at) at FROM client_mail_events
        WHERE classification IN ('LIVE','STAGE_ADVANCED','WEB_DUPLICATE')
      UNION
      SELECT user_id,inquiry_id,'OUTBOUND',completed_at FROM email_send_events WHERE status='ACCEPTED' AND completed_at IS NOT NULL
      UNION
      SELECT user_id,inquiry_id,'OUTBOUND',completed_at FROM email_repeat_events WHERE status='ACCEPTED' AND completed_at IS NOT NULL
    ), recent_mail AS (
      SELECT * FROM mail WHERE at>=datetime('now','localtime','-30 days') AND at<=datetime('now','localtime')
    ), inbound_replies AS (
      SELECT m.user_id,m.inquiry_id,m.at,
        (SELECT MIN(o.at) FROM recent_mail o WHERE o.user_id=m.user_id AND o.inquiry_id=m.inquiry_id AND o.direction='OUTBOUND' AND o.at>m.at) reply_at
      FROM recent_mail m WHERE m.direction='INBOUND'
    ), outbound_replies AS (
      SELECT m.user_id,m.inquiry_id,m.at,
        (SELECT MIN(o.at) FROM recent_mail o WHERE o.user_id=m.user_id AND o.inquiry_id=m.inquiry_id AND o.direction='INBOUND' AND o.at>m.at) reply_at
      FROM recent_mail m WHERE m.direction='OUTBOUND'
    ), assignments AS (
      SELECT CAST(json_extract(details,'$.ownerId') AS INTEGER) user_id,entity_id inquiry_id,created_at at FROM audit_logs
      WHERE entity_type='INQUIRY' AND action='ASSIGN' AND json_valid(details)
        AND created_at>=datetime('now','localtime','-30 days')
      UNION ALL
      SELECT CAST(json_extract(details,'$.toOwnerId') AS INTEGER),entity_id,created_at FROM audit_logs
      WHERE entity_type='INQUIRY' AND action='TRANSFER' AND json_valid(details)
        AND created_at>=datetime('now','localtime','-30 days')
    ), wins AS (
      SELECT DISTINCT user_id,entity_id inquiry_id FROM audit_logs WHERE entity_type='INQUIRY'
        AND action='UPDATE' AND json_valid(details) AND json_extract(details,'$.after.status')='WON'
        AND created_at>=datetime('now','localtime','-30 days')
    )
    SELECT u.id,u.username,u.display_name displayName,COALESCE(m.email,'') email,u.level,
      CASE WHEN u.last_client_seen_at>=datetime('now','localtime','-20 minutes')
        AND u.last_client_seen_at<=datetime('now','localtime') THEN 1 ELSE 0 END online,
      COALESCE(u.last_client_seen_at,'') lastSeenAt,
      COALESCE(u.last_login_at,'') lastLoginAt,
      (SELECT COUNT(DISTINCT al.entity_id) FROM audit_logs al WHERE al.entity_type='INQUIRY'
        AND ((al.action='ASSIGN' AND (json_extract(al.details,'$.ownerId')=u.id
          OR (al.details IS NULL AND al.summary='分配给 ' || u.display_name)))
          OR (al.action='TRANSFER' AND json_extract(al.details,'$.toOwnerId')=u.id))) assignedTotal,
      COALESCE((SELECT MAX(COALESCE(i.assigned_at,i.created_at)) FROM inquiries i WHERE i.owner_id=u.id),'') lastAssignedAt,
      COALESCE((SELECT i.product_category FROM inquiries i WHERE i.owner_id=u.id ORDER BY COALESCE(i.assigned_at,i.created_at) DESC,i.id DESC LIMIT 1),'') lastProduct,
      (SELECT COUNT(*) FROM inquiries i WHERE i.owner_id=u.id AND i.status='NEW' AND i.accepted_at IS NULL) pendingCount,
      (SELECT COUNT(*) FROM inquiries i WHERE i.owner_id=u.id AND i.accepted_at IS NOT NULL
        AND i.status NOT IN ('WON','LOST','PUBLIC_POOL','NO_REPLY','REPORTED')
        AND COALESCE(i.reminder_overdue_at,i.next_follow_up_at)<=datetime('now','localtime')) overdueCount,
      (SELECT COUNT(*) FROM assignments a WHERE a.user_id=u.id AND a.at>=date('now','localtime')) todayAssigned,
      (SELECT COUNT(*) FROM wins w JOIN inquiries i ON i.id=w.inquiry_id WHERE w.user_id=u.id AND i.status='WON') wonCount,
      (SELECT AVG((julianday(reply_at)-julianday(at))*1440) FROM inbound_replies WHERE user_id=u.id AND reply_at IS NOT NULL) avgResponseMinutes,
      (SELECT 100.0*COUNT(DISTINCT CASE WHEN reply_at IS NOT NULL THEN inquiry_id END)/NULLIF(COUNT(DISTINCT inquiry_id),0)
        FROM outbound_replies WHERE user_id=u.id) replyRate,
      (SELECT AVG(julianday(reply_at)-julianday(at)) FROM outbound_replies WHERE user_id=u.id AND reply_at IS NOT NULL) avgReplyCycleDays,
      (SELECT 100.0*COUNT(DISTINCT CASE WHEN i.status='WON' AND w.inquiry_id IS NOT NULL THEN a.inquiry_id END)/NULLIF(COUNT(DISTINCT a.inquiry_id),0)
        FROM assignments a JOIN inquiries i ON i.id=a.inquiry_id LEFT JOIN wins w ON w.user_id=a.user_id AND w.inquiry_id=a.inquiry_id
        WHERE a.user_id=u.id) winRate
    FROM users u LEFT JOIN client_mailboxes m ON m.user_id=u.id
    WHERE u.role='SALES' AND u.active=1 AND u.assignable=1`);
  const matchedOwnerId = matched?.id || 0;
  const rounded = (value:number|null) => value === null ? null : Math.round(value*100)/100;
  const result = items.map(item => {
    const eligible = source !== "ORGANIC" || item.level === "SENIOR";
    return {...item,online:Boolean(item.online),levelLabel:item.level==="SENIOR"?"资深主力":"业务员",eligible,
      ineligibleReason:eligible?"":"自然流量仅推荐资深主力",score:recommendationScore(item),
      avgResponseMinutes:rounded(item.avgResponseMinutes),replyRate:rounded(item.replyRate),
      avgReplyCycleDays:rounded(item.avgReplyCycleDays),winRate:rounded(item.winRate)};
  }).sort((a,b)=>recommendationPriority(a,matchedOwnerId)-recommendationPriority(b,matchedOwnerId)||b.score-a.score||a.id-b.id);
  return {matchedOwnerId,matchedOwnerName:matched?.name||"",matchedBy:matched?(matched.primary_email.toLowerCase()===email?"email":"domain"):"",
    matchedInquiryNo:matched?.inquiry_no||"",items:result};
}
