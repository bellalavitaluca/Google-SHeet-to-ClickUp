import type {
  ClickUpCustomFieldValue,
  ClickUpPriority,
  ClickUpStatus,
  ClickUpTask,
  ClickUpUser,
  CustomFieldWrite,
  TaskUpdatePayload,
} from '../clickup/types.js';
import { hasTimeOfDay, msToSerial, serialToMs } from '../util/dates.js';
import { PRIORITIES, type Column, type CustomColumn } from './schema.js';

/**
 * Translation between ClickUp task JSON and spreadsheet cell values.
 *
 * Pure functions throughout: no network, no clock, no Google client. The
 * fiddly per-type behaviour of ClickUp custom fields is pinned down here and
 * covered by tests, because it is the part that fails quietly when wrong.
 */

/** What the Sheets API gives and takes with UNFORMATTED_VALUE / RAW. */
export type CellValue = string | number | boolean | null;

export interface EncodeContext {
  /** The spreadsheet's time zone, for date columns. */
  timeZone: string;
  /** Latest comment text per task id, when that column is enabled. */
  latestComments?: Map<string, string>;
}

export interface DecodeContext {
  timeZone: string;
  statuses?: readonly ClickUpStatus[];
  members?: readonly ClickUpUser[];
  /** Current value of a `users` custom field, for add/remove deltas. */
  currentUserIds?: readonly number[];
  /** Current value of a `tasks` custom field, for add/remove deltas. */
  currentTaskIds?: readonly string[];
}

export type WriteOp =
  | { kind: 'task'; patch: TaskUpdatePayload }
  | { kind: 'custom'; fieldId: string; body: CustomFieldWrite }
  | { kind: 'assignees'; userIds: number[] }
  | { kind: 'tags'; names: string[] };

// ---- small helpers ---------------------------------------------------------

const isBlank = (value: CellValue): boolean => value === null || value === undefined || value === '';

const text = (value: CellValue): string => (value === null || value === undefined ? '' : String(value));

const eqi = (a: unknown, b: unknown): boolean =>
  String(a ?? '').trim().toLowerCase() === String(b ?? '').trim().toLowerCase();

export function splitList(value: CellValue): string[] {
  if (isBlank(value)) return [];
  return text(value)
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
}

export function titleCase(value: string): string {
  return value.replace(/\S+/g, (word) => word.charAt(0).toUpperCase() + word.slice(1));
}

export function toBool(value: CellValue): boolean {
  if (typeof value === 'boolean') return value;
  const normalised = text(value).trim().toLowerCase();
  return normalised === 'true' || normalised === 'yes' || normalised === '1' || normalised === 'y';
}

function numericMs(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed !== 0 ? parsed : null;
}

function msToCell(value: unknown, timeZone: string): CellValue {
  const ms = numericMs(value);
  return ms === null ? '' : msToSerial(ms, timeZone);
}

/** A date cell arrives as a serial number; be tolerant of a typed-in string. */
export function cellToMs(value: CellValue, timeZone: string): number | null {
  if (isBlank(value)) return null;
  if (typeof value === 'number') {
    // Anything past 10^11 was never a serial date — treat it as epoch millis.
    return value > 1e11 ? Math.round(value) : serialToMs(value, timeZone);
  }
  const parsed = Date.parse(text(value));
  return Number.isNaN(parsed) ? null : parsed;
}

export function msToHours(value: unknown): CellValue {
  const ms = numericMs(value);
  return ms === null ? '' : Math.round((ms / 3_600_000) * 100) / 100;
}

export function hoursToMs(value: CellValue): number | null {
  if (isBlank(value)) return null;
  const hours = Number(value);
  return Number.isFinite(hours) ? Math.round(hours * 3_600_000) : null;
}

export function describeUser(user: ClickUpUser | undefined | null): string {
  if (!user) return '';
  return user.email ?? user.username ?? String(user.id ?? '');
}

/** Resolves "ada@example.com, Grace" against workspace members to user ids. */
export function resolveUserIds(value: CellValue, members: readonly ClickUpUser[] = []): number[] {
  const ids: number[] = [];
  for (const name of splitList(value)) {
    const match = members.find(
      (member) => eqi(member.email, name) || eqi(member.username, name) || String(member.id) === name,
    );
    if (match) ids.push(Number(match.id));
  }
  return ids;
}

export function priorityName(priority: ClickUpPriority | null | undefined): string {
  if (!priority) return '';
  const id = Number(priority.id);
  const match = PRIORITIES.find((entry) => entry.id === id);
  if (match) return match.name;
  return priority.priority ? titleCase(priority.priority) : '';
}

export function priorityId(value: CellValue): number | null {
  if (isBlank(value)) return null;
  return PRIORITIES.find((entry) => eqi(entry.name, value))?.id ?? null;
}

// ---- built-in columns ------------------------------------------------------

function encodeBuiltIn(column: Column, task: ClickUpTask, ctx: EncodeContext): CellValue {
  switch (column.key) {
    case 'id':
      return task.id;
    case 'name':
      return task.name ?? '';
    case 'status':
      return task.status ? titleCase(task.status.status) : '';
    case 'assignees':
      return (task.assignees ?? []).map(describeUser).join(', ');
    case 'priority':
      return priorityName(task.priority);
    case 'due_date':
      return msToCell(task.due_date, ctx.timeZone);
    case 'start_date':
      return msToCell(task.start_date, ctx.timeZone);
    case 'time_estimate':
      return msToHours(task.time_estimate);
    case 'time_spent':
      return msToHours(task.time_spent);
    case 'tags':
      return (task.tags ?? []).map((tag) => tag.name).join(', ');
    case 'description':
      return task.description ?? task.text_content ?? '';
    case 'latest_comment':
      return ctx.latestComments?.get(task.id) ?? '';
    case 'parent':
      return task.parent ?? '';
    case 'list_name':
      return task.list?.name ?? '';
    case 'date_created':
      return msToCell(task.date_created, ctx.timeZone);
    case 'date_updated':
      return msToCell(task.date_updated, ctx.timeZone);
    case 'url':
      return task.url ?? '';
    default:
      return '';
  }
}

function decodeBuiltIn(column: Column, value: CellValue, ctx: DecodeContext): WriteOp | null {
  switch (column.key) {
    case 'name':
      return { kind: 'task', patch: { name: text(value) } };

    case 'description':
      return { kind: 'task', patch: { description: text(value) } };

    case 'status': {
      const wanted = text(value).trim();
      if (!wanted) return null;
      const known = ctx.statuses?.find((status) => eqi(status.status, wanted));
      return { kind: 'task', patch: { status: known ? known.status : wanted.toLowerCase() } };
    }

    case 'priority':
      return { kind: 'task', patch: { priority: priorityId(value) } };

    case 'due_date': {
      const ms = cellToMs(value, ctx.timeZone);
      return {
        kind: 'task',
        patch: { due_date: ms, due_date_time: ms !== null && hasTimeOfDay(ms, ctx.timeZone) },
      };
    }

    case 'start_date': {
      const ms = cellToMs(value, ctx.timeZone);
      return {
        kind: 'task',
        patch: { start_date: ms, start_date_time: ms !== null && hasTimeOfDay(ms, ctx.timeZone) },
      };
    }

    case 'time_estimate':
      return { kind: 'task', patch: { time_estimate: hoursToMs(value) } };

    case 'assignees':
      return { kind: 'assignees', userIds: resolveUserIds(value, ctx.members) };

    case 'tags':
      return { kind: 'tags', names: splitList(value) };

    default:
      return null;
  }
}

// ---- custom fields ---------------------------------------------------------

function findField(task: ClickUpTask, fieldId: string): ClickUpCustomFieldValue | undefined {
  return task.custom_fields?.find((field) => field.id === fieldId);
}

function optionLabel(option: { name?: string; label?: string }): string {
  return option.name ?? option.label ?? '';
}

function encodeCustom(column: CustomColumn, task: ClickUpTask, ctx: EncodeContext): CellValue {
  const field = findField(task, column.fieldId);
  if (!field) return column.fieldType === 'checkbox' ? false : '';

  const value = field.value;
  const config = field.type_config ?? column.typeConfig;

  if (value === null || value === undefined || value === '') {
    // An unset checkbox is false, not blank — otherwise the sheet shows an
    // empty cell where a real checkbox belongs.
    return column.fieldType === 'checkbox' ? false : '';
  }

  switch (column.fieldType) {
    case 'drop_down': {
      const options = config.options ?? [];
      const match = options.find(
        (option) => option.id === value || String(option.orderindex) === String(value),
      );
      return match ? optionLabel(match) : '';
    }

    case 'labels': {
      const options = config.options ?? [];
      const ids = Array.isArray(value) ? value : [value];
      return ids
        .map((id) => options.find((option) => option.id === id))
        .filter((option): option is NonNullable<typeof option> => Boolean(option))
        .map(optionLabel)
        .join(', ');
    }

    case 'users': {
      const users = (Array.isArray(value) ? value : [value]) as ClickUpUser[];
      return users.map(describeUser).join(', ');
    }

    case 'tasks': {
      const tasks = (Array.isArray(value) ? value : [value]) as Array<{ id?: string }>;
      return tasks.map((entry) => entry?.id ?? String(entry)).join(', ');
    }

    case 'checkbox':
      return toBool(value as CellValue);

    case 'date':
      return msToCell(value, ctx.timeZone);

    case 'number':
    case 'currency':
    case 'emoji':
      return Number(value);

    case 'manual_progress':
    case 'automatic_progress': {
      const progress = value as { percent_complete?: number } | null;
      return progress?.percent_complete === undefined ? '' : Number(progress.percent_complete);
    }

    case 'location': {
      const location = value as { formatted_address?: string } | null;
      return location?.formatted_address ?? '';
    }

    case 'attachment': {
      const files = (Array.isArray(value) ? value : [value]) as Array<{ url?: string }>;
      return files.map((file) => file?.url ?? '').filter(Boolean).join(', ');
    }

    default:
      return typeof value === 'object' ? JSON.stringify(value) : String(value);
  }
}

function decodeCustom(column: CustomColumn, value: CellValue, ctx: DecodeContext): WriteOp | null {
  const config = column.typeConfig;
  const write = (body: CustomFieldWrite): WriteOp => ({
    kind: 'custom',
    fieldId: column.fieldId,
    body,
  });

  switch (column.fieldType) {
    case 'text':
    case 'short_text':
    case 'url':
    case 'email':
    case 'phone':
      return write({ value: text(value) });

    case 'number':
    case 'currency':
    case 'emoji': {
      if (isBlank(value)) return write({ value: null });
      const parsed = Number(value);
      return Number.isFinite(parsed) ? write({ value: parsed }) : null;
    }

    case 'checkbox':
      return write({ value: toBool(value) });

    case 'date': {
      const ms = cellToMs(value, ctx.timeZone);
      if (ms === null) return write({ value: null });
      return write({ value: ms, value_options: { time: hasTimeOfDay(ms, ctx.timeZone) } });
    }

    case 'drop_down': {
      if (isBlank(value)) return write({ value: null });
      const option = (config.options ?? []).find((entry) => eqi(optionLabel(entry), value));
      return option ? write({ value: option.id }) : null;
    }

    case 'labels': {
      if (isBlank(value)) return write({ value: [] });
      const wanted = splitList(value);
      const ids = wanted
        .map((name) => (config.options ?? []).find((option) => eqi(optionLabel(option), name))?.id)
        .filter((id): id is string => Boolean(id));
      // Writing a partial list would silently drop a label; reject instead.
      return ids.length === wanted.length ? write({ value: ids }) : null;
    }

    case 'users': {
      const wanted = resolveUserIds(value, ctx.members);
      const current = [...(ctx.currentUserIds ?? [])];
      return write({
        value: {
          add: wanted.filter((id) => !current.includes(id)),
          rem: current.filter((id) => !wanted.includes(id)),
        },
      });
    }

    case 'tasks': {
      const wanted = splitList(value);
      const current = [...(ctx.currentTaskIds ?? [])];
      return write({
        value: {
          add: wanted.filter((id) => !current.includes(id)),
          rem: current.filter((id) => !wanted.includes(id)),
        },
      });
    }

    case 'manual_progress': {
      if (isBlank(value)) return write({ value: null });
      const percent = Number(value);
      return Number.isFinite(percent) ? write({ value: { current: percent } }) : null;
    }

    default:
      // formula, rollup, automatic_progress, attachment, location: read-only.
      return null;
  }
}

// ---- dispatch --------------------------------------------------------------

export function encodeCell(column: Column, task: ClickUpTask, ctx: EncodeContext): CellValue {
  return column.kind === 'custom' ? encodeCustom(column, task, ctx) : encodeBuiltIn(column, task, ctx);
}

export function decodeCell(column: Column, value: CellValue, ctx: DecodeContext): WriteOp | null {
  if (column.readOnly) return null;
  return column.kind === 'custom' ? decodeCustom(column, value, ctx) : decodeBuiltIn(column, value, ctx);
}

/** Current value of a delta-style custom field on a task. */
export function currentDeltaValues(task: ClickUpTask, column: Column): {
  userIds: number[];
  taskIds: string[];
} {
  if (column.kind !== 'custom') return { userIds: [], taskIds: [] };
  const value = findField(task, column.fieldId)?.value;
  if (!Array.isArray(value)) return { userIds: [], taskIds: [] };

  if (column.fieldType === 'users') {
    return { userIds: (value as ClickUpUser[]).map((user) => Number(user.id)), taskIds: [] };
  }
  if (column.fieldType === 'tasks') {
    return { userIds: [], taskIds: (value as Array<{ id?: string }>).map((entry) => entry?.id ?? String(entry)) };
  }
  return { userIds: [], taskIds: [] };
}
