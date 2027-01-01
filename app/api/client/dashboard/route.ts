import { NextRequest } from "next/server";
import { getClientSession, jsonError, jsonOk } from "@/lib/client-auth";
import { rows } from "@/lib/db";
import { productLabel, statuses } from "@/lib/labels";
import { salesRecommendations } from "@/lib/sales-recommendations";

function isKeyProduct(category: string | null, intakePriority: number | null): boolean {
  if (intakePriority && intakePriority > 0) return true;
  const s = (category || "").toLowerCase();
  return (
    s.includes("分析仪") ||
    s.includes("analyzer") ||
    s.includes("回收车") ||
    s.includes("recovery")
  );
}

export async function GET(req: NextRequest) {
  const session = await getClientSession(req);
  if (!session) return jsonError("未登录或登录已过期", 401);

  const recs = salesRecommendations("", "");
  const perfByUserId = new Map<number, (typeof recs.items)[number]>();
  for (const item of recs.items) {
    perfByUserId.set(item.id, item);
  }

  if (session.role === "LEADER" || session.role === "INTAKE") {
    const salesProgress = rows<{
      id: number;
      displayName: string;
      total: number;
      fresh: number;
      awaitingFirst: number;
      first: number;
      second: number;
      third: number;
      ongoing: number;
      won: number;
      overdue: number;
      strictOverdue: number;
      ongoingOverdue: number;
      keyActive: number;
    }>(`
      SELECT u.id, u.display_name displayName,
        COUNT(i.id) total,
        SUM(CASE WHEN i.status='NEW' THEN 1 ELSE 0 END) fresh,
        SUM(CASE WHEN i.status='ACCEPTED' THEN 1 ELSE 0 END) awaitingFirst,
        SUM(CASE WHEN i.status='CONTACTING' THEN 1 ELSE 0 END) first,
        SUM(CASE WHEN i.status='SECOND_CONTACT' THEN 1 ELSE 0 END) second,
        SUM(CASE WHEN i.status='THIRD_CONTACT' THEN 1 ELSE 0 END) third,
        SUM(CASE WHEN i.status='ONGOING' THEN 1 ELSE 0 END) ongoing,
        SUM(CASE WHEN i.status='WON' THEN 1 ELSE 0 END) won,
        SUM(CASE WHEN COALESCE(i.reminder_overdue_at,i.next_follow_up_at) IS NOT NULL
          AND COALESCE(i.reminder_overdue_at,i.next_follow_up_at) <= datetime('now','localtime')
          AND i.status NOT IN ('WON','LOST','NO_REPLY','PUBLIC_POOL','REPORTED') THEN 1 ELSE 0 END) overdue,
        SUM(CASE WHEN (
            (i.status IN ('NEW','ACCEPTED') AND COALESCE(i.assigned_at,i.created_at) <= datetime('now','localtime','-24 hours'))
            OR (i.status IN ('CONTACTING','SECOND_CONTACT','THIRD_CONTACT')
                AND COALESCE(i.next_follow_up_at, i.reminder_overdue_at) <= datetime('now','localtime'))
          ) THEN 1 ELSE 0 END) strictOverdue,
        SUM(CASE WHEN i.status='ONGOING'
          AND COALESCE(i.reminder_overdue_at,i.next_follow_up_at) IS NOT NULL
          AND COALESCE(i.reminder_overdue_at,i.next_follow_up_at) <= datetime('now','localtime') THEN 1 ELSE 0 END) ongoingOverdue,
        SUM(CASE WHEN i.status NOT IN ('WON','LOST','NO_REPLY','PUBLIC_POOL','REPORTED')
          AND (i.intake_priority=1 OR lower(COALESCE(i.product_category,'')) LIKE '%analyzer%'
            OR lower(COALESCE(i.product_category,'')) LIKE '%recovery%'
            OR COALESCE(i.product_category,'') LIKE '%分析仪%'
            OR COALESCE(i.product_category,'') LIKE '%回收车%') THEN 1 ELSE 0 END) keyActive
      FROM users u LEFT JOIN inquiries i ON i.owner_id=u.id
      WHERE u.role='SALES' AND u.active=1 AND u.assignable=1
      GROUP BY u.id ORDER BY u.id
    `);

    const salesFlow = rows<{
      id: number;
      displayName: string;
      received: number;
      retained: number;
      followed: number;
      unfollowed: number;
      transferred: number;
      unacceptedTransfers: number;
      poolOut: number;
      autoReturned: number;
    }>(`
      WITH received AS (
        SELECT u.id user_id, al.entity_id inquiry_id
        FROM users u JOIN audit_logs al ON al.entity_type='INQUIRY' AND al.action='ASSIGN'
          AND (json_extract(al.details,'$.ownerId')=u.id
            OR (al.details IS NULL AND al.summary='分配给 ' || u.display_name))
        UNION
        SELECT json_extract(al.details,'$.toOwnerId') user_id, al.entity_id inquiry_id
        FROM audit_logs al WHERE al.entity_type='INQUIRY' AND al.action='TRANSFER'
          AND json_extract(al.details,'$.toOwnerId') IS NOT NULL
        UNION
        SELECT owner_id user_id, id inquiry_id FROM inquiries WHERE owner_id IS NOT NULL
      ), activity AS (
        SELECT user_id,entity_id inquiry_id FROM audit_logs
          WHERE entity_type='INQUIRY' AND action='ACCEPT'
        UNION
        SELECT user_id,inquiry_id FROM follow_ups
      )
      SELECT u.id, u.display_name displayName,
        (SELECT COUNT(*) FROM received r WHERE r.user_id=u.id) received,
        (SELECT COUNT(*) FROM inquiries i WHERE i.owner_id=u.id) retained,
        (SELECT COUNT(*) FROM received r WHERE r.user_id=u.id AND EXISTS (
          SELECT 1 FROM activity a WHERE a.user_id=u.id AND a.inquiry_id=r.inquiry_id)) followed,
        (SELECT COUNT(*) FROM received r WHERE r.user_id=u.id AND NOT EXISTS (
          SELECT 1 FROM activity a WHERE a.user_id=u.id AND a.inquiry_id=r.inquiry_id)) unfollowed,
        (SELECT COUNT(*) FROM audit_logs al WHERE al.user_id=u.id AND al.action='TRANSFER'
          AND al.entity_type='INQUIRY') transferred,
        (SELECT COUNT(*) FROM audit_logs al WHERE al.user_id=u.id AND al.action='TRANSFER'
          AND al.entity_type='INQUIRY' AND json_extract(al.details,'$.before.accepted_at') IS NULL) unacceptedTransfers,
        (SELECT COUNT(*) FROM audit_logs al WHERE al.user_id=u.id AND al.action='UPDATE'
          AND al.entity_type='INQUIRY' AND json_extract(al.details,'$.after.status')='NO_REPLY') poolOut,
        (SELECT COUNT(*) FROM audit_logs al WHERE al.user_id=u.id AND al.action='AUTO_RETURN'
          AND al.entity_type='INQUIRY') autoReturned
      FROM users u WHERE u.role='SALES' AND u.active=1 AND u.assignable=1 ORDER BY u.id
    `);

    const flowByUserId = new Map<number, (typeof salesFlow)[number]>();
    for (const f of salesFlow) flowByUserId.set(f.id, f);

    const salesTeam = salesProgress.map((p) => {
      const f = flowByUserId.get(p.id);
      const perf = perfByUserId.get(p.id);
      return {
        ...p,
        received: f?.received ?? 0,
        retained: f?.retained ?? p.total,
        followed: f?.followed ?? 0,
        unfollowed: f?.unfollowed ?? 0,
        transferred: f?.transferred ?? 0,
        unacceptedTransfers: f?.unacceptedTransfers ?? 0,
        poolOut: f?.poolOut ?? 0,
        autoReturned: f?.autoReturned ?? 0,
        online: perf?.online ?? false,
        lastSeenAt: perf?.lastSeenAt ?? "",
        avgResponseMinutes: perf?.avgResponseMinutes ?? null,
        replyRate: perf?.replyRate ?? null,
        winRate: perf?.winRate ?? null,
        todayAssigned: perf?.todayAssigned ?? 0,
      };
    });

    // Red-light alerts: strict slacking only (excludes long-tail ONGOING)
    const alertRows = rows<{
      id: number;
      inquiryNo: string;
      primaryEmail: string;
      company: string;
      productCategory: string;
      status: string;
      ownerId: number;
      ownerName: string;
      assignedAt: string;
      updatedAt: string;
      intakePriority: number;
      hoursSinceAssigned: number;
      daysSinceUpdated: number;
      unansweredInboundAt: string;
    }>(`
      SELECT i.id, i.inquiry_no inquiryNo,
        COALESCE(c.primary_email,'') primaryEmail,
        COALESCE(c.company,'') company,
        COALESCE(i.product_category,'') productCategory,
        i.status,
        COALESCE(i.owner_id,0) ownerId,
        COALESCE(u.display_name,'') ownerName,
        COALESCE(i.assigned_at, i.created_at) assignedAt,
        COALESCE(i.updated_at, i.created_at) updatedAt,
        COALESCE(i.intake_priority, 0) intakePriority,
        ROUND((julianday('now','localtime') - julianday(COALESCE(i.assigned_at,i.created_at))) * 24, 1) hoursSinceAssigned,
        ROUND(julianday('now','localtime') - julianday(COALESCE(i.updated_at,i.created_at)), 1) daysSinceUpdated,
        COALESCE((
          SELECT MAX(COALESCE(e.occurred_at, e.created_at))
          FROM client_mail_events e
          WHERE e.inquiry_id = i.id AND e.direction = 'INBOUND'
            AND e.classification IN ('LIVE','STAGE_ADVANCED')
            AND NOT EXISTS (
              SELECT 1 FROM client_mail_events o
              WHERE o.inquiry_id = i.id AND o.direction = 'OUTBOUND'
                AND COALESCE(o.occurred_at, o.created_at) > COALESCE(e.occurred_at, e.created_at)
            )
        ), '') unansweredInboundAt
      FROM inquiries i
      JOIN customers c ON c.id = i.customer_id
      LEFT JOIN users u ON u.id = i.owner_id
      WHERE i.status IN ('NEW','ACCEPTED','CONTACTING','SECOND_CONTACT','THIRD_CONTACT','UNASSIGNED','REPORTED')
      ORDER BY i.updated_at ASC
    `);

    const awaitingFirstOver24h: any[] = [];
    const keyProductStale: any[] = [];
    const unansweredOver24h: any[] = [];
    let unassignedCount = 0;
    let reportedCount = 0;

    const nowMs = Date.now();
    for (const r of alertRows) {
      if (r.status === "UNASSIGNED") {
        unassignedCount++;
        continue;
      }
      if (r.status === "REPORTED") {
        reportedCount++;
        continue;
      }
      const item = {
        id: r.id,
        inquiryNo: r.inquiryNo,
        primaryEmail: r.primaryEmail,
        company: r.company,
        productCategory: productLabel(r.productCategory),
        status: r.status,
        statusLabel: statuses[r.status] || r.status,
        ownerId: r.ownerId,
        ownerName: r.ownerName,
        hoursSinceAssigned: r.hoursSinceAssigned,
        daysSinceUpdated: r.daysSinceUpdated,
        isKeyProduct: isKeyProduct(r.productCategory, r.intakePriority),
      };
      if ((r.status === "NEW" || r.status === "ACCEPTED") && r.hoursSinceAssigned >= 24) {
        awaitingFirstOver24h.push(item);
      }
      if (item.isKeyProduct && r.daysSinceUpdated >= 3) {
        keyProductStale.push(item);
      }
      if (r.unansweredInboundAt) {
        const ts = Date.parse(r.unansweredInboundAt.replace(" ", "T"));
        if (!Number.isNaN(ts) && (nowMs - ts) / 3600000 >= 24) {
          unansweredOver24h.push(item);
        }
      }
    }

    return jsonOk({
      role: session.role,
      salesTeam,
      alerts: {
        awaitingFirstOver24h: awaitingFirstOver24h.slice(0, 30),
        awaitingFirstOver24hCount: awaitingFirstOver24h.length,
        keyProductStale: keyProductStale.slice(0, 30),
        keyProductStaleCount: keyProductStale.length,
        unansweredOver24h: unansweredOver24h.slice(0, 30),
        unansweredOver24hCount: unansweredOver24h.length,
        unassignedCount,
        reportedCount,
      },
    });
  }

  // SALES role: personal action cockpit
  const myRows = rows<{
    id: number;
    inquiryNo: string;
    primaryEmail: string;
    company: string;
    country: string;
    productCategory: string;
    status: string;
    assignedAt: string;
    acceptedAt: string;
    updatedAt: string;
    nextFollowUpAt: string;
    intakePriority: number;
    followUpCount: number;
    hoursSinceAssigned: number;
    daysSinceLastAction: number;
    unansweredInboundAt: string;
    latestFollowUp: string;
  }>(`
    SELECT i.id, i.inquiry_no inquiryNo,
      COALESCE(c.primary_email,'') primaryEmail,
      COALESCE(c.company,'') company,
      COALESCE(c.country,'') country,
      COALESCE(i.product_category,'') productCategory,
      i.status,
      COALESCE(i.assigned_at, i.created_at) assignedAt,
      COALESCE(i.accepted_at, '') acceptedAt,
      COALESCE(i.updated_at, i.created_at) updatedAt,
      COALESCE(i.next_follow_up_at, '') nextFollowUpAt,
      COALESCE(i.intake_priority, 0) intakePriority,
      (SELECT COUNT(*) FROM follow_ups f WHERE f.inquiry_id = i.id) followUpCount,
      ROUND((julianday('now','localtime') - julianday(COALESCE(i.assigned_at,i.created_at))) * 24, 1) hoursSinceAssigned,
      ROUND(julianday('now','localtime') - julianday(COALESCE(
        (SELECT MAX(f.created_at) FROM follow_ups f WHERE f.inquiry_id = i.id),
        i.assigned_at, i.created_at
      )), 1) daysSinceLastAction,
      COALESCE((
        SELECT MAX(COALESCE(e.occurred_at, e.created_at))
        FROM client_mail_events e
        WHERE e.inquiry_id = i.id AND e.direction = 'INBOUND'
          AND e.classification IN ('LIVE','STAGE_ADVANCED')
          AND NOT EXISTS (
            SELECT 1 FROM client_mail_events o
            WHERE o.inquiry_id = i.id AND o.direction = 'OUTBOUND'
              AND COALESCE(o.occurred_at, o.created_at) > COALESCE(e.occurred_at, e.created_at)
          )
      ), '') unansweredInboundAt,
      COALESCE((SELECT f.content FROM follow_ups f WHERE f.inquiry_id = i.id ORDER BY f.created_at DESC, f.id DESC LIMIT 1), '') latestFollowUp
    FROM inquiries i
    JOIN customers c ON c.id = i.customer_id
    WHERE i.owner_id = ?
      AND i.status NOT IN ('WON','LOST','NO_REPLY','PUBLIC_POOL','REPORTED')
    ORDER BY i.updated_at DESC
  `, session.id);

  let awaitingFirstCount = 0;
  let customerRepliedCount = 0;
  let dueThreeDaysCount = 0;
  let keyActiveCount = 0;
  let keyStaleCount = 0;
  let thirdPoolReadyCount = 0;
  let ongoingOverdueCount = 0;

  const actionQueue = myRows.map((r) => {
    const isKey = isKeyProduct(r.productCategory, r.intakePriority);
    const hasReply = Boolean(r.unansweredInboundAt);
    const isAwaitingFirst = r.status === "NEW" || r.status === "ACCEPTED";
    const hoursLeft48 = isAwaitingFirst ? Math.round((48 - r.hoursSinceAssigned) * 10) / 10 : null;
    const isDue3d =
      ["CONTACTING", "SECOND_CONTACT"].includes(r.status) && r.daysSinceLastAction >= 3;
    const canMoveToPool =
      r.status === "THIRD_CONTACT" && r.daysSinceLastAction >= 3 && !hasReply;
    const isOngoingOverdue =
      r.status === "ONGOING" &&
      Boolean(r.nextFollowUpAt) &&
      r.daysSinceLastAction >= 5;

    if (isAwaitingFirst) awaitingFirstCount++;
    if (hasReply) customerRepliedCount++;
    if (isDue3d) dueThreeDaysCount++;
    if (isKey) {
      keyActiveCount++;
      if (r.daysSinceLastAction >= 3) keyStaleCount++;
    }
    if (canMoveToPool) thirdPoolReadyCount++;
    if (isOngoingOverdue) ongoingOverdueCount++;

    let urgency = "normal";
    let urgencyRank = 50;
    let actionHint = "";

    if (hasReply) {
      urgency = "reply";
      urgencyRank = 10;
      actionHint = "客户已回信，请尽快回复";
    } else if (isAwaitingFirst) {
      urgency = "first_48h";
      urgencyRank = hoursLeft48 !== null && hoursLeft48 <= 12 ? 15 : 20;
      actionHint =
        hoursLeft48 !== null && hoursLeft48 <= 0
          ? "已超 48h 首响时限，请立即发首封"
          : `距 48h 退回剩 ${Math.max(0, Math.round(hoursLeft48 ?? 48))} 小时`;
    } else if (isDue3d) {
      urgency = "due_3d";
      urgencyRank = 30;
      const nextNum = r.status === "CONTACTING" ? "第 2 封" : "第 3 封";
      actionHint = `已 ${Math.floor(r.daysSinceLastAction)} 天未跟进，建议发${nextNum}`;
    } else if (canMoveToPool) {
      urgency = "pool_ready";
      urgencyRank = 35;
      actionHint = `3 次跟进满 ${Math.floor(r.daysSinceLastAction)} 天无回复，可继续跟进或移入公海`;
    } else if (isOngoingOverdue) {
      urgency = "ongoing_overdue";
      urgencyRank = 45;
      actionHint = `持续沟通已 ${Math.floor(r.daysSinceLastAction)} 天未更新`;
    }

    return {
      id: r.id,
      inquiryNo: r.inquiryNo,
      primaryEmail: r.primaryEmail,
      company: r.company,
      country: r.country,
      productCategory: productLabel(r.productCategory),
      status: r.status,
      statusLabel: statuses[r.status] || r.status,
      followUpCount: r.followUpCount,
      daysSinceLastAction: r.daysSinceLastAction,
      hoursLeft48,
      isKeyProduct: isKey,
      hasReply,
      isDue3d,
      canMoveToPool,
      isOngoingOverdue,
      urgency,
      urgencyRank,
      actionHint,
      latestFollowUp: r.latestFollowUp,
    };
  }).sort((a, b) => a.urgencyRank - b.urgencyRank || (b.isKeyProduct ? 1 : 0) - (a.isKeyProduct ? 1 : 0) || b.daysSinceLastAction - a.daysSinceLastAction);

  const myPerf = perfByUserId.get(session.id);

  return jsonOk({
    role: "SALES",
    summary: {
      awaitingFirstCount,
      customerRepliedCount,
      dueThreeDaysCount,
      keyActiveCount,
      keyStaleCount,
      thirdPoolReadyCount,
      ongoingOverdueCount,
    },
    myPerf: {
      avgResponseMinutes: myPerf?.avgResponseMinutes ?? null,
      replyRate: myPerf?.replyRate ?? null,
      winRate: myPerf?.winRate ?? null,
      wonCount: myPerf?.wonCount ?? 0,
      todayAssigned: myPerf?.todayAssigned ?? 0,
    },
    actionQueue,
  });
}
