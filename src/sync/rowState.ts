import type { Column } from './schema.js';
import type { CellValue } from './fieldCodec.js';

/**
 * Row-level change tracking and conflict resolution.
 *
 * Every synced row has a snapshot of its values as of the last time the sheet
 * and ClickUp agreed. Comparing three versions of each field — the snapshot,
 * the cell now, and ClickUp now — says *who* changed *what*, which is what
 * makes a real two-way sync possible instead of one side clobbering the other.
 *
 * Unlike the Apps Script build, the snapshot lives in Postgres rather than a
 * hidden column, so the sheet stays clean and the state survives someone
 * deleting a column.
 */

export type Snapshot = Record<string, string>;

export type ConflictPolicy = 'clickup' | 'sheet' | 'newest';

export interface PlanInput {
  /** Snapshot from the last successful sync, or null on first contact. */
  base: Snapshot | null;
  sheet: Snapshot;
  remote: Snapshot;
  writableKeys: readonly string[];
  policy: ConflictPolicy;
  remoteUpdatedMs?: number;
  sheetUpdatedMs?: number;
}

export interface RowPlan {
  push: string[];
  pull: string[];
  conflicts: string[];
}

/** Reduces a cell value to a stable string, so formatting noise is ignored. */
export function canon(value: CellValue | undefined): string {
  if (value === null || value === undefined || value === '') return '';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return '';
    // Serial dates carry more precision than a cell ever shows; comparing at
    // whole-second resolution stops a sync from fighting itself over rounding.
    return String(Math.round(value * 86_400) / 86_400);
  }
  return value.trim();
}

export function snapshotRow(columns: readonly Column[], values: readonly CellValue[]): Snapshot {
  const snapshot: Snapshot = {};
  columns.forEach((column, index) => {
    snapshot[column.key] = canon(values[index]);
  });
  return snapshot;
}

export function changedKeys(before: Snapshot | null, after: Snapshot | null): string[] {
  const keys = new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})]);
  return [...keys].filter((key) => (before?.[key] ?? '') !== (after?.[key] ?? ''));
}

/**
 * Decides, field by field, what should happen to one row.
 */
export function planRow(input: PlanInput): RowPlan {
  const { base, sheet, remote, writableKeys, policy } = input;
  const push: string[] = [];
  const pull: string[] = [];
  const conflicts: string[] = [];

  // With no baseline a difference cannot be attributed to either side, so
  // ClickUp is taken as the truth and the row is refreshed wholesale.
  if (!base) {
    return { push: [], pull: changedKeys(sheet, remote), conflicts: [] };
  }

  const keys = new Set([...Object.keys(sheet), ...Object.keys(remote)]);

  for (const key of keys) {
    const baseValue = base[key] ?? '';
    const sheetValue = sheet[key] ?? '';
    const remoteValue = remote[key] ?? '';

    const localChanged = sheetValue !== baseValue;
    const remoteChanged = remoteValue !== baseValue;
    if (!localChanged && !remoteChanged) continue;

    const canPush = writableKeys.includes(key);

    if (localChanged && !remoteChanged) {
      // A hand edit to a read-only column gets put back rather than pushed.
      if (canPush) push.push(key);
      else pull.push(key);
      continue;
    }

    if (!localChanged && remoteChanged) {
      pull.push(key);
      continue;
    }

    // Both sides moved. If they happen to agree there is nothing to resolve.
    if (sheetValue === remoteValue) continue;

    conflicts.push(key);
    if (!canPush) {
      pull.push(key);
      continue;
    }

    if (policy === 'sheet') {
      push.push(key);
    } else if (policy === 'newest') {
      const remoteAt = input.remoteUpdatedMs ?? 0;
      const sheetAt = input.sheetUpdatedMs ?? 0;
      if (sheetAt > remoteAt) push.push(key);
      else pull.push(key);
    } else {
      pull.push(key);
    }
  }

  return { push, pull, conflicts };
}
