import { describe, expect, it } from 'vitest';
import type { ClickUpTask } from '../clickup/types.js';
import {
  cellToMs,
  decodeCell,
  encodeCell,
  hoursToMs,
  msToHours,
  priorityId,
  priorityName,
  resolveUserIds,
} from './fieldCodec.js';
import { builtIn, buildColumns, type Column, type CustomColumn } from './schema.js';

const TZ = 'Europe/Rome';
const ctx = { timeZone: TZ };

function column(key: string): Column {
  const found = builtIn(key);
  if (!found) throw new Error(`no built-in column ${key}`);
  return found;
}

function task(partial: Partial<ClickUpTask> = {}): ClickUpTask {
  return { id: 'abc123', name: 'Write the brief', ...partial };
}

describe('built-in columns', () => {
  it('title-cases a status for display but writes back ClickUp casing', () => {
    expect(encodeCell(column('status'), task({ status: { status: 'in progress' } }), ctx)).toBe('In Progress');

    expect(
      decodeCell(column('status'), 'In Progress', {
        timeZone: TZ,
        statuses: [{ status: 'in progress' }, { status: 'complete' }],
      }),
    ).toEqual({ kind: 'task', patch: { status: 'in progress' } });
  });

  it('sends an unrecognised status lower-cased so ClickUp rejects it clearly', () => {
    const op = decodeCell(column('status'), 'Blocked', { timeZone: TZ, statuses: [] });
    expect(op).toEqual({ kind: 'task', patch: { status: 'blocked' } });
  });

  it('leaves a status alone when the cell is empty', () => {
    expect(decodeCell(column('status'), '', ctx)).toBeNull();
  });

  it('maps priority between id and name in both directions', () => {
    expect(priorityName({ id: '1', priority: 'urgent' })).toBe('Urgent');
    expect(priorityName(null)).toBe('');
    expect(priorityId('normal')).toBe(3);
    expect(priorityId('')).toBeNull();
    expect(priorityId('Nonsense')).toBeNull();
  });

  it('writes a due date as a serial number in the sheet time zone', () => {
    const nineAmRome = Date.UTC(2026, 6, 1, 7, 0);
    const cell = encodeCell(column('due_date'), task({ due_date: String(nineAmRome) }), ctx);
    expect(typeof cell).toBe('number');
    expect(cellToMs(cell, TZ)).toBe(nineAmRome);
  });

  it('reads a missing or zero date as an empty cell, not 1970', () => {
    expect(encodeCell(column('due_date'), task({ due_date: null }), ctx)).toBe('');
    expect(encodeCell(column('due_date'), task({ due_date: '0' }), ctx)).toBe('');
  });

  it('clears a due date rather than skipping it when the cell is emptied', () => {
    expect(decodeCell(column('due_date'), '', ctx)).toEqual({
      kind: 'task',
      patch: { due_date: null, due_date_time: false },
    });
  });

  it('flags whether a due date carries a time of day', () => {
    const nineAm = Date.UTC(2026, 6, 1, 7, 0);
    const midnight = Date.UTC(2026, 5, 30, 22, 0);
    const serial = (ms: number) => encodeCell(column('due_date'), task({ due_date: String(ms) }), ctx);

    expect(decodeCell(column('due_date'), serial(nineAm), ctx)).toMatchObject({
      patch: { due_date_time: true },
    });
    expect(decodeCell(column('due_date'), serial(midnight), ctx)).toMatchObject({
      patch: { due_date_time: false },
    });
  });

  it('converts a time estimate between milliseconds and hours', () => {
    expect(msToHours(5_400_000)).toBe(1.5);
    expect(hoursToMs('1.5')).toBe(5_400_000);
    expect(hoursToMs('')).toBeNull();
  });

  it('renders assignees as emails and resolves them back, case-insensitively', () => {
    const withPeople = task({
      assignees: [
        { id: 1, email: 'ada@example.com' },
        { id: 2, username: 'grace' },
      ],
    });
    expect(encodeCell(column('assignees'), withPeople, ctx)).toBe('ada@example.com, grace');

    const members = [{ id: 1, email: 'Ada@Example.com' }, { id: 2, username: 'grace' }];
    expect(decodeCell(column('assignees'), ' ada@example.com , GRACE ', { timeZone: TZ, members })).toEqual({
      kind: 'assignees',
      userIds: [1, 2],
    });
  });

  it('drops a name that matches no workspace member rather than guessing', () => {
    expect(resolveUserIds('nobody@example.com', [{ id: 1, email: 'ada@example.com' }])).toEqual([]);
  });

  it('never produces a write operation for a read-only column', () => {
    expect(decodeCell(column('url'), 'https://typed-by-hand', ctx)).toBeNull();
    expect(decodeCell(column('time_spent'), 12, ctx)).toBeNull();
  });

  it('falls back to plain text content when a task has no description', () => {
    expect(encodeCell(column('description'), task({ text_content: 'from the body' }), ctx)).toBe('from the body');
  });
});

// ---- custom fields ---------------------------------------------------------

const dropdown = buildColumns([], [
  {
    id: 'f1',
    name: 'Client',
    type: 'drop_down',
    type_config: {
      options: [
        { id: 'opt-a', name: 'Alpha', orderindex: 0 },
        { id: 'opt-b', name: 'Beta', orderindex: 1 },
      ],
    },
  },
])[0] as CustomColumn;

const labels = buildColumns([], [
  {
    id: 'f2',
    name: 'Themes',
    type: 'labels',
    type_config: { options: [{ id: 'l1', label: 'Red' }, { id: 'l2', label: 'Blue' }] },
  },
])[0] as CustomColumn;

function withField(id: string, type: string, value: unknown, typeConfig: unknown = {}): ClickUpTask {
  return task({
    custom_fields: [{ id, name: 'field', type: type as never, value, type_config: typeConfig as never }],
  });
}

describe('custom fields', () => {
  it('reads a dropdown by option id and by legacy order index', () => {
    expect(encodeCell(dropdown, withField('f1', 'drop_down', 'opt-b', dropdown.typeConfig), ctx)).toBe('Beta');
    expect(encodeCell(dropdown, withField('f1', 'drop_down', 1, dropdown.typeConfig), ctx)).toBe('Beta');
  });

  it('writes a dropdown as an option id and refuses a value that is not an option', () => {
    expect(decodeCell(dropdown, 'alpha', ctx)).toEqual({
      kind: 'custom',
      fieldId: 'f1',
      body: { value: 'opt-a' },
    });
    expect(decodeCell(dropdown, 'Gamma', ctx)).toBeNull();
  });

  it('clears a dropdown with null', () => {
    expect(decodeCell(dropdown, '', ctx)).toEqual({ kind: 'custom', fieldId: 'f1', body: { value: null } });
  });

  it('renders labels as a comma list and writes them back as option ids', () => {
    expect(encodeCell(labels, withField('f2', 'labels', ['l2', 'l1'], labels.typeConfig), ctx)).toBe('Blue, Red');
    expect(decodeCell(labels, 'Red, Blue', ctx)).toMatchObject({ body: { value: ['l1', 'l2'] } });
  });

  it('rejects a label list whole when one name is unknown, rather than dropping it', () => {
    expect(decodeCell(labels, 'Red, Chartreuse', ctx)).toBeNull();
  });

  it('treats an unset checkbox as false so the cell still renders a checkbox', () => {
    const checkbox = buildColumns([], [{ id: 'f3', name: 'Approved', type: 'checkbox' }])[0] as CustomColumn;
    expect(encodeCell(checkbox, withField('f3', 'checkbox', null), ctx)).toBe(false);
    expect(encodeCell(checkbox, task(), ctx)).toBe(false);
    expect(decodeCell(checkbox, true, ctx)).toMatchObject({ body: { value: true } });
    expect(decodeCell(checkbox, '', ctx)).toMatchObject({ body: { value: false } });
  });

  it('writes a users field as an add/remove delta against its current value', () => {
    const users = buildColumns([], [{ id: 'f4', name: 'Reviewer', type: 'users' }])[0] as CustomColumn;
    const op = decodeCell(users, 'ada@example.com', {
      timeZone: TZ,
      members: [{ id: 1, email: 'ada@example.com' }, { id: 2, email: 'grace@example.com' }],
      currentUserIds: [2],
    });
    expect(op).toMatchObject({ body: { value: { add: [1], rem: [2] } } });
  });

  it('rejects text in a number field instead of sending NaN', () => {
    const number = buildColumns([], [{ id: 'f5', name: 'Budget', type: 'number' }])[0] as CustomColumn;
    expect(decodeCell(number, 'lots', ctx)).toBeNull();
    expect(decodeCell(number, '42', ctx)).toMatchObject({ body: { value: 42 } });
    expect(decodeCell(number, '', ctx)).toMatchObject({ body: { value: null } });
  });

  it('marks field types ClickUp will not accept writes for as read-only', () => {
    for (const type of ['formula', 'rollup', 'automatic_progress', 'attachment', 'location'] as const) {
      const col = buildColumns([], [{ id: 'f9', name: 'x', type }])[0] as CustomColumn;
      expect(col.readOnly, `${type} should be read-only`).toBe(true);
      expect(decodeCell(col, 'whatever', ctx)).toBeNull();
    }
  });

  it('round-trips a date custom field through the sheet time zone', () => {
    const date = buildColumns([], [{ id: 'f6', name: 'Kickoff', type: 'date' }])[0] as CustomColumn;
    const ms = Date.UTC(2026, 6, 1, 7, 30);
    const cell = encodeCell(date, withField('f6', 'date', String(ms)), ctx);
    expect(decodeCell(date, cell, ctx)).toMatchObject({ body: { value: ms, value_options: { time: true } } });
  });
});
