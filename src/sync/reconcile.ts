import type { ClickUpTask } from '../clickup/types.js';
import type { SheetRow } from '../sheets/grid.js';
import type { ConflictCell } from '../sheets/format.js';
import type { SyncDirection, SyncOptions } from '../store/repos.js';
import { encodeCell, type CellValue, type EncodeContext } from './fieldCodec.js';
import { planRow, snapshotRow, type ConflictPolicy, type Snapshot } from './rowState.js';
import { indexByKey, writableColumns, type Column } from './schema.js';

/**
 * The decision half of a sync, with no IO in it.
 *
 * Given what the sheet holds, what ClickUp holds, and what the two last agreed
 * on, work out the final grid, which fields to push, which rows to create, and
 * where the conflicts are. Keeping this pure is what makes the sync's
 * behaviour testable — the Apps Script build could only be tested by running
 * it against a real spreadsheet.
 */

export interface ReconcileInput {
  columns: readonly Column[];
  sheetRows: readonly SheetRow[];
  remoteTasks: readonly ClickUpTask[];
  snapshots: ReadonlyMap<string, Snapshot>;
  encodeContext: EncodeContext;
  direction: SyncDirection;
  policy: ConflictPolicy;
  options: SyncOptions;
  /** When the spreadsheet was last modified, for the newest-wins policy. */
  sheetUpdatedMs?: number;
}

export interface PushPlan {
  task: ClickUpTask;
  keys: string[];
  values: CellValue[];
}

export interface CreationPlan {
  /** Index into `rows` whose values should be replaced once the task exists. */
  outputIndex: number;
  values: CellValue[];
}

export interface ReconcileStats {
  added: number;
  updated: number;
  pushedFields: number;
  created: number;
  removed: number;
  conflicts: number;
  skipped: number;
}

export interface ReconcileResult {
  /** Body rows in final order; the header is added at write time. */
  rows: CellValue[][];
  snapshots: Map<string, Snapshot>;
  pushes: PushPlan[];
  creations: CreationPlan[];
  conflicts: ConflictCell[];
  removedTaskIds: string[];
  stats: ReconcileStats;
}

export function reconcile(input: ReconcileInput): ReconcileResult {
  const { columns, sheetRows, remoteTasks, snapshots, options, direction, policy } = input;

  const keyIndex = indexByKey(columns);
  const idIndex = keyIndex.get('id') ?? 0;

  const writableKeys =
    direction === 'pull' ? [] : writableColumns(columns).map((column) => column.key);

  // Encode every remote task once.
  const remoteById = new Map<string, ClickUpTask>();
  const remoteRows = new Map<string, { values: CellValue[]; snapshot: Snapshot }>();
  for (const task of remoteTasks) {
    const values = columns.map((column) => encodeCell(column, task, input.encodeContext));
    remoteById.set(task.id, task);
    remoteRows.set(task.id, { values, snapshot: snapshotRow(columns, values) });
  }

  const rows: CellValue[][] = [];
  const newSnapshots = new Map<string, Snapshot>();
  const pushes: PushPlan[] = [];
  const creations: CreationPlan[] = [];
  const conflicts: ConflictCell[] = [];
  const removedTaskIds: string[] = [];
  const seen = new Set<string>();

  const stats: ReconcileStats = {
    added: 0,
    updated: 0,
    pushedFields: 0,
    created: 0,
    removed: 0,
    conflicts: 0,
    skipped: 0,
  };

  // Walk the sheet first, so existing rows keep their position.
  for (const row of sheetRows) {
    const taskId = String(row.values[idIndex] ?? '').trim();

    if (!taskId) {
      if (row.blank) continue;
      if (direction !== 'pull' && options.createTasksFromNewRows) {
        creations.push({ outputIndex: rows.length, values: [...row.values] });
        rows.push([...row.values]);
      } else {
        rows.push([...row.values]);
        stats.skipped++;
      }
      continue;
    }

    const remote = remoteRows.get(taskId);
    if (!remote) {
      // Gone from ClickUp: deleted, moved, or filtered out of the source.
      if (options.removeDeletedRows) {
        removedTaskIds.push(taskId);
        stats.removed++;
        continue;
      }
      rows.push([...row.values]);
      continue;
    }

    seen.add(taskId);
    const task = remoteById.get(taskId) as ClickUpTask;
    const sheetSnapshot = snapshotRow(columns, row.values);

    const decision = planRow({
      base: snapshots.get(taskId) ?? null,
      sheet: sheetSnapshot,
      remote: remote.snapshot,
      writableKeys,
      policy,
      remoteUpdatedMs: Number(task.date_updated ?? 0),
      sheetUpdatedMs: input.sheetUpdatedMs ?? 0,
    });

    const values = [...row.values];
    for (const key of decision.pull) {
      const index = keyIndex.get(key);
      if (index !== undefined) values[index] = remote.values[index] ?? '';
    }

    if (decision.push.length > 0) {
      if (direction === 'pull') {
        stats.skipped += decision.push.length;
      } else {
        pushes.push({ task, keys: decision.push, values });
      }
    }
    if (decision.pull.length > 0) stats.updated++;

    const outputIndex = rows.length;
    for (const key of decision.conflicts) {
      const index = keyIndex.get(key);
      if (index === undefined) continue;
      conflicts.push({ rowIndex: outputIndex + 2, columnIndex: index + 1 });
      stats.conflicts++;
    }

    rows.push(values);
    newSnapshots.set(taskId, snapshotRow(columns, values));
  }

  // Then append tasks ClickUp has that the sheet has never seen.
  for (const task of remoteTasks) {
    if (seen.has(task.id)) continue;
    const remote = remoteRows.get(task.id);
    if (!remote) continue;
    rows.push([...remote.values]);
    newSnapshots.set(task.id, remote.snapshot);
    stats.added++;
  }

  stats.created = creations.length;
  stats.pushedFields = pushes.reduce((total, push) => total + push.keys.length, 0);

  return { rows, snapshots: newSnapshots, pushes, creations, conflicts, removedTaskIds, stats };
}

export function summarise(stats: ReconcileStats): string {
  const parts: string[] = [];
  if (stats.added) parts.push(`${stats.added} added`);
  if (stats.updated) parts.push(`${stats.updated} updated`);
  if (stats.pushedFields) parts.push(`${stats.pushedFields} pushed`);
  if (stats.created) parts.push(`${stats.created} created in ClickUp`);
  if (stats.removed) parts.push(`${stats.removed} removed`);
  if (stats.conflicts) parts.push(`${stats.conflicts} conflicts`);
  if (stats.skipped) parts.push(`${stats.skipped} skipped`);
  return parts.length > 0 ? parts.join(' · ') : 'Already up to date';
}
