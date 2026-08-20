import { describe, expect, it } from 'vitest';
import type { ClickUpTask } from '../clickup/types.js';
import { parseGrid } from '../sheets/grid.js';
import { DEFAULT_SYNC_OPTIONS, type SyncDirection, type SyncOptions } from '../store/repos.js';
import type { CellValue } from './fieldCodec.js';
import { reconcile, summarise, type ReconcileInput } from './reconcile.js';
import type { ConflictPolicy, Snapshot } from './rowState.js';
import { buildColumns } from './schema.js';

const COLUMNS = buildColumns(['id', 'name', 'status', 'url']);
const HEADER = ['Task ID', 'Task Name', 'Status', 'ClickUp Link'];

function task(id: string, name: string, status = 'open', extra: Partial<ClickUpTask> = {}): ClickUpTask {
  return { id, name, status: { status }, url: `https://app.clickup.com/t/${id}`, ...extra };
}

function run(options: {
  grid?: CellValue[][];
  tasks?: ClickUpTask[];
  snapshots?: Record<string, Snapshot>;
  direction?: SyncDirection;
  policy?: ConflictPolicy;
  syncOptions?: Partial<SyncOptions>;
  sheetUpdatedMs?: number;
}) {
  const grid = options.grid ?? [HEADER];
  const input: ReconcileInput = {
    columns: COLUMNS,
    sheetRows: parseGrid(grid, COLUMNS).rows,
    remoteTasks: options.tasks ?? [],
    snapshots: new Map(Object.entries(options.snapshots ?? {})),
    encodeContext: { timeZone: 'UTC' },
    direction: options.direction ?? 'two_way',
    policy: options.policy ?? 'clickup',
    options: { ...DEFAULT_SYNC_OPTIONS, ...options.syncOptions },
    sheetUpdatedMs: options.sheetUpdatedMs ?? 0,
  };
  return reconcile(input);
}

describe('first sync', () => {
  it('writes every ClickUp task into an empty sheet', () => {
    const result = run({ tasks: [task('a', 'Alpha'), task('b', 'Beta', 'done')] });

    expect(result.rows).toEqual([
      ['a', 'Alpha', 'Open', 'https://app.clickup.com/t/a'],
      ['b', 'Beta', 'Done', 'https://app.clickup.com/t/b'],
    ]);
    expect(result.stats.added).toBe(2);
    expect(result.pushes).toEqual([]);
    expect(result.snapshots.size).toBe(2);
  });
});

describe('row ordering', () => {
  it('keeps existing rows where they are and appends new tasks', () => {
    const grid = [HEADER, ['b', 'Beta', 'Open', ''], ['a', 'Alpha', 'Open', '']];
    const result = run({
      grid,
      tasks: [task('a', 'Alpha'), task('b', 'Beta'), task('c', 'Gamma')],
      snapshots: {
        a: { id: 'a', name: 'Alpha', status: 'Open', url: '' },
        b: { id: 'b', name: 'Beta', status: 'Open', url: '' },
      },
    });

    expect(result.rows.map((row) => row[0])).toEqual(['b', 'a', 'c']);
  });
});

describe('pulling', () => {
  it('brings a ClickUp-side change into the sheet', () => {
    const grid = [HEADER, ['a', 'Alpha', 'Open', '']];
    const result = run({
      grid,
      tasks: [task('a', 'Alpha', 'done')],
      snapshots: { a: { id: 'a', name: 'Alpha', status: 'Open', url: '' } },
    });

    expect(result.rows[0]?.[2]).toBe('Done');
    expect(result.pushes).toEqual([]);
    expect(result.stats.updated).toBe(1);
  });

  it('takes ClickUp as the truth for a row it has no baseline for', () => {
    const grid = [HEADER, ['a', 'Locally edited', 'Open', '']];
    const result = run({ grid, tasks: [task('a', 'Alpha')] });

    expect(result.rows[0]?.[1]).toBe('Alpha');
    expect(result.pushes).toEqual([]);
  });
});

describe('pushing', () => {
  it('collects a sheet-side edit as a push, leaving the cell as typed', () => {
    const grid = [HEADER, ['a', 'Renamed by hand', 'Open', '']];
    const result = run({
      grid,
      tasks: [task('a', 'Alpha')],
      snapshots: { a: { id: 'a', name: 'Alpha', status: 'Open', url: '' } },
    });

    expect(result.pushes).toHaveLength(1);
    expect(result.pushes[0]?.keys).toEqual(['name']);
    expect(result.rows[0]?.[1]).toBe('Renamed by hand');
    expect(result.stats.pushedFields).toBe(1);
  });

  it('reverts a hand edit on a pull-only sync instead of pushing it', () => {
    const grid = [HEADER, ['a', 'Renamed by hand', 'Open', '']];
    const result = run({
      grid,
      direction: 'pull',
      tasks: [task('a', 'Alpha')],
      snapshots: { a: { id: 'a', name: 'Alpha', status: 'Open', url: '' } },
    });

    expect(result.pushes).toEqual([]);
    expect(result.rows[0]?.[1]).toBe('Alpha');
    expect(result.stats.updated).toBe(1);
    // The snapshot follows the reverted value, so the next sync sees no change.
    expect(result.snapshots.get('a')?.name).toBe('Alpha');
  });
});

describe('conflicts', () => {
  it('flags the cell and lets ClickUp win by default', () => {
    const grid = [HEADER, ['a', 'Sheet name', 'Open', '']];
    const result = run({
      grid,
      tasks: [task('a', 'ClickUp name')],
      snapshots: { a: { id: 'a', name: 'Original', status: 'Open', url: '' } },
    });

    expect(result.rows[0]?.[1]).toBe('ClickUp name');
    expect(result.conflicts).toEqual([{ rowIndex: 2, columnIndex: 2 }]);
    expect(result.stats.conflicts).toBe(1);
  });

  it('lets the sheet win under the sheet-wins policy', () => {
    const grid = [HEADER, ['a', 'Sheet name', 'Open', '']];
    const result = run({
      grid,
      policy: 'sheet',
      tasks: [task('a', 'ClickUp name')],
      snapshots: { a: { id: 'a', name: 'Original', status: 'Open', url: '' } },
    });

    expect(result.rows[0]?.[1]).toBe('Sheet name');
    expect(result.pushes[0]?.keys).toEqual(['name']);
    expect(result.conflicts).toHaveLength(1);
  });

  it('points at the right cell when the conflict is on a later row', () => {
    const grid = [HEADER, ['a', 'Alpha', 'Open', ''], ['b', 'Sheet', 'Open', '']];
    const result = run({
      grid,
      tasks: [task('a', 'Alpha'), task('b', 'ClickUp')],
      snapshots: {
        a: { id: 'a', name: 'Alpha', status: 'Open', url: '' },
        b: { id: 'b', name: 'Original', status: 'Open', url: '' },
      },
    });

    expect(result.conflicts).toEqual([{ rowIndex: 3, columnIndex: 2 }]);
  });
});

describe('new rows', () => {
  it('queues a row with no task id for creation in ClickUp', () => {
    const grid = [HEADER, ['', 'Brand new task', 'Open', '']];
    const result = run({ grid });

    expect(result.creations).toEqual([{ outputIndex: 0, values: ['', 'Brand new task', 'Open', ''] }]);
    expect(result.stats.created).toBe(1);
  });

  it('ignores an entirely empty row', () => {
    const grid = [HEADER, ['', '', '', ''], ['', 'Real one', '', '']];
    const result = run({ grid });

    expect(result.creations).toHaveLength(1);
    expect(result.rows).toHaveLength(1);
  });

  it('leaves the row alone when creating tasks is switched off', () => {
    const grid = [HEADER, ['', 'Brand new task', 'Open', '']];
    const result = run({ grid, syncOptions: { createTasksFromNewRows: false } });

    expect(result.creations).toEqual([]);
    expect(result.rows).toHaveLength(1);
    expect(result.stats.skipped).toBe(1);
  });
});

describe('tasks that disappear from ClickUp', () => {
  it('drops the row and forgets its snapshot by default', () => {
    const grid = [HEADER, ['a', 'Alpha', 'Open', ''], ['gone', 'Deleted', 'Open', '']];
    const result = run({
      grid,
      tasks: [task('a', 'Alpha')],
      snapshots: { a: { id: 'a', name: 'Alpha', status: 'Open', url: '' } },
    });

    expect(result.rows.map((row) => row[0])).toEqual(['a']);
    expect(result.removedTaskIds).toEqual(['gone']);
    expect(result.stats.removed).toBe(1);
  });

  it('keeps the row when the option says to', () => {
    const grid = [HEADER, ['gone', 'Deleted', 'Open', '']];
    const result = run({ grid, syncOptions: { removeDeletedRows: false } });

    expect(result.rows).toHaveLength(1);
    expect(result.removedTaskIds).toEqual([]);
  });
});

describe('summarise', () => {
  it('describes what happened, or says nothing changed', () => {
    expect(summarise({ added: 2, updated: 1, pushedFields: 3, created: 0, removed: 0, conflicts: 1, skipped: 0 })).toBe(
      '2 added · 1 updated · 3 pushed · 1 conflicts',
    );
    expect(summarise({ added: 0, updated: 0, pushedFields: 0, created: 0, removed: 0, conflicts: 0, skipped: 0 })).toBe(
      'Already up to date',
    );
  });
});
