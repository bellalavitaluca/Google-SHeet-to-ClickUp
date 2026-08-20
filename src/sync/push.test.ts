import { describe, expect, it } from 'vitest';
import type { ClickUpTask } from '../clickup/types.js';
import { planCreate, planPushCalls, type PushContext } from './push.js';
import { buildColumns } from './schema.js';

const COLUMNS = buildColumns(
  ['id', 'name', 'status', 'assignees', 'tags', 'due_date', 'url'],
  [
    { id: 'f1', name: 'Client', type: 'drop_down', type_config: { options: [{ id: 'opt-a', name: 'Acme' }] } },
    { id: 'f2', name: 'Score', type: 'formula' },
  ],
);

const ctx: PushContext = {
  timeZone: 'UTC',
  statuses: [{ status: 'to do' }, { status: 'in progress' }],
  members: [
    { id: 1, email: 'ada@example.com' },
    { id: 2, email: 'grace@example.com' },
  ],
};

const task: ClickUpTask = {
  id: 't1',
  name: 'Original',
  status: { status: 'to do' },
  assignees: [{ id: 2, email: 'grace@example.com' }],
  tags: [{ name: 'old' }, { name: 'keep' }],
};

/** Values in COLUMNS order. */
function row(overrides: Record<string, unknown> = {}) {
  const base: Record<string, unknown> = {
    'Task ID': 't1',
    'Task Name': 'Original',
    Status: 'To Do',
    Assignees: 'grace@example.com',
    Tags: 'old, keep',
    'Due Date': '',
    'ClickUp Link': '',
    Client: '',
    Score: '',
    ...overrides,
  };
  return COLUMNS.map((column) => (base[column.label] ?? '') as never);
}

describe('planPushCalls', () => {
  it('merges built-in field changes into a single task patch', () => {
    const plan = planPushCalls(task, COLUMNS, row({ 'Task Name': 'Renamed', Status: 'In Progress' }), ['name', 'status'], ctx);
    expect(plan.patch).toEqual({ name: 'Renamed', status: 'in progress' });
    expect(plan.customFields).toEqual([]);
  });

  it('turns an assignee list into an add/remove delta', () => {
    const plan = planPushCalls(task, COLUMNS, row({ Assignees: 'ada@example.com' }), ['assignees'], ctx);
    expect(plan.patch.assignees).toEqual({ add: [1], rem: [2] });
  });

  it('omits the assignee delta entirely when nothing changed', () => {
    const plan = planPushCalls(task, COLUMNS, row(), ['assignees'], ctx);
    expect(plan.patch.assignees).toBeUndefined();
  });

  it('works out which tags to add and which to remove', () => {
    const plan = planPushCalls(task, COLUMNS, row({ Tags: 'keep, brand new' }), ['tags'], ctx);
    expect(plan.tags).toEqual({ add: ['brand new'], remove: ['old'] });
  });

  it('sends a custom field as its own write', () => {
    const plan = planPushCalls(task, COLUMNS, row({ Client: 'Acme' }), ['cf:f1'], ctx);
    expect(plan.customFields).toEqual([{ fieldId: 'f1', body: { value: 'opt-a' } }]);
    expect(plan.patch).toEqual({});
  });

  it('warns rather than silently dropping a value ClickUp will not take', () => {
    const plan = planPushCalls(task, COLUMNS, row({ Client: 'Not an option' }), ['cf:f1'], ctx);
    expect(plan.customFields).toEqual([]);
    expect(plan.warnings[0]).toContain('Client');
    expect(plan.warnings[0]).toContain('t1');
  });

  it('ignores a key the column set no longer contains', () => {
    const plan = planPushCalls(task, COLUMNS, row(), ['cf:deleted-field'], ctx);
    expect(plan.patch).toEqual({});
    expect(plan.warnings).toEqual([]);
  });
});

describe('planCreate', () => {
  it('builds a create payload from the filled-in cells', () => {
    const plan = planCreate(COLUMNS, row({ 'Task ID': '', 'Task Name': 'Fresh task', Status: 'In Progress', Assignees: 'ada@example.com', Tags: 'launch' }), ctx);
    expect(plan?.payload).toMatchObject({
      name: 'Fresh task',
      status: 'in progress',
      assignees: [1],
      tags: ['launch'],
    });
  });

  it('defers custom fields to a second call', () => {
    const plan = planCreate(COLUMNS, row({ 'Task ID': '', 'Task Name': 'Fresh', Client: 'Acme' }), ctx);
    expect(plan?.customFields).toEqual([{ fieldId: 'f1', body: { value: 'opt-a' } }]);
    expect(plan?.payload.custom_fields).toBeUndefined();
  });

  it('refuses a row with no name', () => {
    expect(planCreate(COLUMNS, row({ 'Task ID': '', 'Task Name': '   ' }), ctx)).toBeNull();
  });

  it('never sends a read-only column on create', () => {
    const plan = planCreate(COLUMNS, row({ 'Task ID': '', 'Task Name': 'Fresh', 'ClickUp Link': 'https://x', Score: '99' }), ctx);
    expect(JSON.stringify(plan?.payload)).not.toContain('https://x');
    expect(plan?.customFields).toEqual([]);
  });
});
