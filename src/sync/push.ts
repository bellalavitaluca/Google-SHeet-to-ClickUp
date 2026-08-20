import type { ClickUpClient } from '../clickup/client.js';
import type { ClickUpStatus, ClickUpTask, ClickUpUser, TaskUpdatePayload } from '../clickup/types.js';
import { currentDeltaValues, decodeCell, type CellValue } from './fieldCodec.js';
import { indexByKey, type Column } from './schema.js';

/**
 * Applying sheet-side changes to ClickUp.
 *
 * ClickUp needs three different calls depending on the field: a task PUT,
 * a per-field POST for custom fields, and individual tag add/remove calls.
 * This module groups a row's changes so each row costs as few calls as it can.
 */

export interface PushContext {
  timeZone: string;
  statuses: readonly ClickUpStatus[];
  members: readonly ClickUpUser[];
}

export interface PushOutcome {
  callsMade: number;
  warnings: string[];
}

/** Groups a row's changed keys into the API calls they need. */
export function planPushCalls(
  task: ClickUpTask,
  columns: readonly Column[],
  values: readonly CellValue[],
  keys: readonly string[],
  ctx: PushContext,
): {
  patch: TaskUpdatePayload;
  customFields: Array<{ fieldId: string; body: { value: unknown; value_options?: { time?: boolean } } }>;
  tags: { add: string[]; remove: string[] } | null;
  warnings: string[];
} {
  const keyIndex = indexByKey(columns);
  const patch: TaskUpdatePayload = {};
  const customFields: Array<{ fieldId: string; body: { value: unknown; value_options?: { time?: boolean } } }> = [];
  const warnings: string[] = [];
  let tags: { add: string[]; remove: string[] } | null = null;
  let assigneeIds: number[] | null = null;

  for (const key of keys) {
    const index = keyIndex.get(key);
    if (index === undefined) continue;
    const column = columns[index];
    if (!column) continue;

    const delta = currentDeltaValues(task, column);
    const op = decodeCell(column, values[index] ?? '', {
      timeZone: ctx.timeZone,
      statuses: ctx.statuses,
      members: ctx.members,
      currentUserIds: delta.userIds,
      currentTaskIds: delta.taskIds,
    });

    if (!op) {
      warnings.push(`"${column.label}" on task ${task.id} cannot be written back to ClickUp.`);
      continue;
    }

    switch (op.kind) {
      case 'task':
        Object.assign(patch, op.patch);
        break;
      case 'custom':
        customFields.push({ fieldId: op.fieldId, body: op.body });
        break;
      case 'assignees':
        assigneeIds = op.userIds;
        break;
      case 'tags': {
        const current = (task.tags ?? []).map((tag) => tag.name);
        tags = {
          add: op.names.filter((name) => !current.includes(name)),
          remove: current.filter((name) => !op.names.includes(name)),
        };
        break;
      }
    }
  }

  if (assigneeIds) {
    const current = (task.assignees ?? []).map((user) => Number(user.id));
    const add = assigneeIds.filter((id) => !current.includes(id));
    const rem = current.filter((id) => !assigneeIds.includes(id));
    if (add.length > 0 || rem.length > 0) patch.assignees = { add, rem };
  }

  return { patch, customFields, tags, warnings };
}

export async function applyPush(
  client: ClickUpClient,
  task: ClickUpTask,
  columns: readonly Column[],
  values: readonly CellValue[],
  keys: readonly string[],
  ctx: PushContext,
): Promise<PushOutcome> {
  const plan = planPushCalls(task, columns, values, keys, ctx);
  let callsMade = 0;

  if (Object.keys(plan.patch).length > 0) {
    await client.updateTask(task.id, plan.patch);
    callsMade++;
  }

  for (const field of plan.customFields) {
    await client.setCustomField(task.id, field.fieldId, field.body);
    callsMade++;
  }

  if (plan.tags) {
    for (const name of plan.tags.remove) {
      await client.removeTag(task.id, name);
      callsMade++;
    }
    for (const name of plan.tags.add) {
      await client.addTag(task.id, name);
      callsMade++;
    }
  }

  return { callsMade, warnings: plan.warnings };
}

/**
 * Builds the create payload for a sheet row that has no Task ID yet.
 *
 * Custom fields are set after creation rather than inline: the create endpoint
 * is fussier about them, and a task that exists with some fields unset beats
 * a create that fails outright.
 */
export function planCreate(
  columns: readonly Column[],
  values: readonly CellValue[],
  ctx: PushContext,
): {
  payload: Record<string, unknown>;
  customFields: Array<{ fieldId: string; body: { value: unknown; value_options?: { time?: boolean } } }>;
} | null {
  const keyIndex = indexByKey(columns);
  const nameIndex = keyIndex.get('name');
  const name = nameIndex === undefined ? '' : String(values[nameIndex] ?? '').trim();
  if (!name) return null;

  const payload: Record<string, unknown> = { name };
  const customFields: Array<{ fieldId: string; body: { value: unknown; value_options?: { time?: boolean } } }> = [];

  columns.forEach((column, index) => {
    if (column.readOnly || column.key === 'name') return;
    const value = values[index];
    if (value === '' || value === null || value === undefined) return;

    const op = decodeCell(column, value, {
      timeZone: ctx.timeZone,
      statuses: ctx.statuses,
      members: ctx.members,
    });
    if (!op) return;

    switch (op.kind) {
      case 'task':
        Object.assign(payload, op.patch);
        break;
      case 'custom':
        customFields.push({ fieldId: op.fieldId, body: op.body });
        break;
      case 'assignees':
        payload.assignees = op.userIds;
        break;
      case 'tags':
        if (op.names.length > 0) payload.tags = op.names;
        break;
    }
  });

  return { payload, customFields };
}

export async function createTask(
  client: ClickUpClient,
  listId: string,
  columns: readonly Column[],
  values: readonly CellValue[],
  ctx: PushContext,
): Promise<ClickUpTask> {
  const plan = planCreate(columns, values, ctx);
  if (!plan) throw new Error('a new row needs a task name before it can become a ClickUp task');

  const created = await client.createTask(listId, plan.payload);

  for (const field of plan.customFields) {
    try {
      await client.setCustomField(created.id, field.fieldId, field.body);
    } catch {
      // Keep the task; the next sync reconciles whatever did not stick.
    }
  }

  return client.getTask(created.id);
}
