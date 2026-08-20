/** Sync cadences offered in the add-on, and how they map to a next run time. */

export const SCHEDULES = {
  manual: { label: 'Manual only', minutes: 0 },
  every15m: { label: 'Every 15 minutes', minutes: 15 },
  hourly: { label: 'Every hour', minutes: 60 },
  every3h: { label: 'Every 3 hours', minutes: 180 },
  every6h: { label: 'Every 6 hours', minutes: 360 },
  daily: { label: 'Daily', minutes: 1440 },
} as const;

export type ScheduleKey = keyof typeof SCHEDULES;

export function isScheduleKey(value: string): value is ScheduleKey {
  return Object.hasOwn(SCHEDULES, value);
}

export function scheduleLabel(key: string): string {
  return isScheduleKey(key) ? SCHEDULES[key].label : 'Manual only';
}

/** Next run time for a schedule, or null when it never runs on its own. */
export function nextRunAt(schedule: string, from: Date = new Date()): Date | null {
  if (!isScheduleKey(schedule)) return null;
  const { minutes } = SCHEDULES[schedule];
  if (minutes === 0) return null;
  return new Date(from.getTime() + minutes * 60_000);
}
