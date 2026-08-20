/**
 * Conversions between epoch milliseconds and Google Sheets serial dates.
 *
 * A Sheets serial number is days since 1899-12-30 in the *spreadsheet's* time
 * zone, with no offset of its own. Converting either way therefore needs the
 * spreadsheet's zone, or a task due at 09:00 in Rome lands at 07:00 in the
 * sheet. Apps Script hid this; here it has to be explicit.
 */

const MS_PER_DAY = 86_400_000;
/** Days between the spreadsheet epoch (1899-12-30) and the Unix epoch. */
const SHEETS_EPOCH_OFFSET_DAYS = 25_569;

/** Milliseconds to add to UTC to get wall-clock time in `timeZone`. */
export function timeZoneOffsetMs(instant: Date, timeZone: string): number {
  // Formatted parts have no millisecond field, so compare against a whole
  // second. Zone offsets are always whole minutes, which makes truncating to
  // the second exact rather than approximate.
  const wholeSecond = Math.floor(instant.getTime() / 1000) * 1000;

  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });

  const parts: Record<string, number> = {};
  for (const part of formatter.formatToParts(new Date(wholeSecond))) {
    if (part.type !== 'literal') parts[part.type] = Number(part.value);
  }

  const wallClockAsUtc = Date.UTC(
    parts.year ?? 1970,
    (parts.month ?? 1) - 1,
    parts.day ?? 1,
    parts.hour ?? 0,
    parts.minute ?? 0,
    parts.second ?? 0,
  );
  return wallClockAsUtc - wholeSecond;
}

export function msToSerial(ms: number, timeZone: string): number {
  const offset = timeZoneOffsetMs(new Date(ms), timeZone);
  return (ms + offset) / MS_PER_DAY + SHEETS_EPOCH_OFFSET_DAYS;
}

export function serialToMs(serial: number, timeZone: string): number {
  // The offset depends on the instant we are solving for, so resolve it once
  // against a first guess and correct if that guess landed the other side of
  // a daylight-saving boundary.
  const naive = Math.round((serial - SHEETS_EPOCH_OFFSET_DAYS) * MS_PER_DAY);
  const firstGuess = naive - timeZoneOffsetMs(new Date(naive), timeZone);
  const correctedOffset = timeZoneOffsetMs(new Date(firstGuess), timeZone);
  return Math.round(naive - correctedOffset);
}

/** True when the instant is not exactly midnight in the sheet's time zone. */
export function hasTimeOfDay(ms: number, timeZone: string): boolean {
  const offset = timeZoneOffsetMs(new Date(ms), timeZone);
  return (ms + offset) % MS_PER_DAY !== 0;
}

/** Start of the day, N days ago, in the given zone — for time-export ranges. */
export function daysAgo(days: number, now = Date.now()): number {
  return now - days * MS_PER_DAY;
}

export function startOfMonth(now: Date, monthOffset = 0): number {
  return Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + monthOffset, 1);
}
