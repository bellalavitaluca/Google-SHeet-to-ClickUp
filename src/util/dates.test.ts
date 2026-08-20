import { describe, expect, it } from 'vitest';
import { hasTimeOfDay, msToSerial, serialToMs, timeZoneOffsetMs } from './dates.js';

describe('time zone offsets', () => {
  it('reports the zone offset, including daylight saving', () => {
    const winter = new Date('2026-01-15T12:00:00Z');
    const summer = new Date('2026-07-15T12:00:00Z');
    expect(timeZoneOffsetMs(winter, 'Europe/Rome')).toBe(3_600_000);
    expect(timeZoneOffsetMs(summer, 'Europe/Rome')).toBe(7_200_000);
    expect(timeZoneOffsetMs(winter, 'UTC')).toBe(0);
  });
});

describe('sheets serial dates', () => {
  it('places the spreadsheet epoch at serial 0', () => {
    const epoch = Date.UTC(1899, 11, 30);
    expect(msToSerial(epoch, 'UTC')).toBe(0);
  });

  it('round-trips an instant through a serial number', () => {
    const ms = Date.UTC(2026, 6, 1, 7, 30); // 09:30 in Rome, summer time
    const serial = msToSerial(ms, 'Europe/Rome');
    expect(serialToMs(serial, 'Europe/Rome')).toBe(ms);
  });

  it('shows a task due at 09:00 local as 09:00 in the sheet, not in UTC', () => {
    const nineAmRome = Date.UTC(2026, 6, 1, 7, 0);
    const serial = msToSerial(nineAmRome, 'Europe/Rome');
    const fractionOfDay = serial - Math.floor(serial);
    expect(Math.round(fractionOfDay * 24)).toBe(9);
  });

  it('round-trips across a daylight-saving boundary', () => {
    // 03:30 local on the day Rome springs forward.
    const ms = Date.UTC(2026, 2, 29, 1, 30);
    expect(serialToMs(msToSerial(ms, 'Europe/Rome'), 'Europe/Rome')).toBe(ms);
  });

  it('distinguishes a date-only value from one carrying a time', () => {
    const midnightRome = Date.UTC(2026, 0, 5, 23, 0); // 00:00 on the 6th, Rome
    expect(hasTimeOfDay(midnightRome, 'Europe/Rome')).toBe(false);
    expect(hasTimeOfDay(midnightRome + 3_600_000, 'Europe/Rome')).toBe(true);
  });
});
