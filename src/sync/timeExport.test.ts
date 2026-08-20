import { describe, expect, it } from 'vitest';
import { resolveRange } from './timeExport.js';

const NOW = new Date('2026-08-20T12:00:00Z');

describe('resolveRange', () => {
  it('covers the trailing week and month', () => {
    expect(resolveRange('last7', NOW).start).toBe(NOW.getTime() - 7 * 86_400_000);
    expect(resolveRange('last30', NOW).start).toBe(NOW.getTime() - 30 * 86_400_000);
  });

  it('starts this month on the first', () => {
    const range = resolveRange('thisMonth', NOW);
    expect(new Date(range.start).toISOString()).toBe('2026-08-01T00:00:00.000Z');
    expect(range.end).toBe(NOW.getTime());
  });

  it('bounds last month to its own first and last instant', () => {
    const range = resolveRange('lastMonth', NOW);
    expect(new Date(range.start).toISOString()).toBe('2026-07-01T00:00:00.000Z');
    expect(new Date(range.end).toISOString()).toBe('2026-07-31T23:59:59.999Z');
  });

  it('rolls back across a year boundary', () => {
    const january = new Date('2026-01-15T12:00:00Z');
    expect(new Date(resolveRange('lastMonth', january).start).toISOString()).toBe('2025-12-01T00:00:00.000Z');
  });

  it('starts this year on 1 January', () => {
    expect(new Date(resolveRange('thisYear', NOW).start).toISOString()).toBe('2026-01-01T00:00:00.000Z');
  });

  it('falls back to the last 30 days for an unknown key', () => {
    expect(resolveRange('nonsense' as never, NOW).label).toBe('Last 30 days');
  });
});
