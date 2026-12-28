export type RecommendationMetrics = {
  avgResponseMinutes: number | null; replyRate: number | null;
  avgReplyCycleDays: number | null; winRate: number | null;
  todayAssigned: number; pendingCount: number; overdueCount: number;
};

export function recommendationScore(m: RecommendationMetrics): number {
  const response = m.avgResponseMinutes === null ? 50 : 100 / (1 + m.avgResponseMinutes / 120);
  const cycle = m.avgReplyCycleDays === null ? 50 : 100 / (1 + m.avgReplyCycleDays / 3);
  const load = Math.max(0, 100 - m.todayAssigned * 5 - m.pendingCount * 8 - m.overdueCount * 12);
  return Math.round(response * .25 + (m.replyRate ?? 50) * .25 + cycle * .15 +
    (m.winRate ?? 50) * .2 + load * .15);
}

export function recommendationPriority(item: {id: number; eligible: boolean; online: boolean}, matchedOwnerId: number) {
  if (item.id === matchedOwnerId) return 0;
  if (item.eligible && item.online) return 1;
  if (item.eligible) return 2;
  return item.online ? 3 : 4;
}
