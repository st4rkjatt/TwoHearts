const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
/** The team counts by the clock in India, which is half an hour off the world's hours. */
export const INDIA_MS = 5.5 * HOUR_MS;

/** The day it is in India at this moment, as 2026-12-28. */
export const indiaDayOf = (at: Date): string => new Date(+at + INDIA_MS).toISOString().slice(0, 10);

/** When that day began. */
export const startOfIndiaDay = (day: string): Date =>
  new Date(Date.parse(`${day}T00:00:00Z`) - INDIA_MS);

/** The oldest first, and today last. */
export const lastIndiaDays = (count: number, now: Date): string[] =>
  Array.from({ length: count }, (_, index) =>
    indiaDayOf(new Date(+now - (count - 1 - index) * DAY_MS)),
  );

/** Counts what a database query found by the day in India that `date` falls on. */
export const perIndiaDay = (date: object | string) => ({
  $group: {
    _id: { $dateToString: { date, format: '%Y-%m-%d', timezone: '+05:30' } },
    count: { $sum: 1 },
  },
});
export type DayCount = { _id: string; count: number };
export const byDay = (rows: DayCount[]) => new Map(rows.map(({ _id, count }) => [_id, count]));

/** The same for dates in memory. */
export function countByDay(dates: Date[]): Map<string, number> {
  const days = new Map<string, number>();
  for (const day of dates.map(indiaDayOf)) days.set(day, (days.get(day) ?? 0) + 1);
  return days;
}
