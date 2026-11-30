import type { Rating } from "../shared/contracts.js";

const intervals = [1, 3, 7, 14, 30];

export function reviewStreak(completedDates: string[], now: Date) {
  const dayKey = (date: Date) => `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
  const dates = new Set(completedDates.map((value) => dayKey(new Date(value))));
  const cursor = new Date(now);
  if (!dates.has(dayKey(cursor))) cursor.setDate(cursor.getDate() - 1);
  let streak = 0;
  while (dates.has(dayKey(cursor))) { streak++; cursor.setDate(cursor.getDate() - 1); }
  return streak;
}

export function schedule(previousStage: number | null, rating: Rating, now: Date) {
  const stage = rating === 0 ? 0 : rating === 1
    ? Math.max(0, previousStage ?? 0)
    : Math.min((previousStage ?? -1) + 1, intervals.length - 1);
  const days = rating === 2 ? intervals[stage] : 1;
  return { stage, nextReviewAt: new Date(now.getTime() + days * 86_400_000).toISOString() };
}
