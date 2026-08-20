import type { ClickUpCustomFieldDefinition, CustomFieldType, CustomFieldTypeConfig } from '../clickup/types.js';

/**
 * The column model for a synced sheet.
 *
 * A sync is an ordered list of columns; each one knows how to move a piece of
 * a ClickUp task in and out of a spreadsheet cell. Built-ins cover the fields
 * every task has, `cf:<id>` columns cover custom fields.
 */

export type BuiltInKey =
  | 'id'
  | 'name'
  | 'status'
  | 'assignees'
  | 'priority'
  | 'due_date'
  | 'start_date'
  | 'time_estimate'
  | 'time_spent'
  | 'tags'
  | 'description'
  | 'latest_comment'
  | 'parent'
  | 'list_name'
  | 'date_created'
  | 'date_updated'
  | 'url';

interface BuiltInColumn {
  key: BuiltInKey;
  label: string;
  kind: 'builtin';
  readOnly: boolean;
  widthPx: number;
}

export interface CustomColumn {
  key: string;
  label: string;
  kind: 'custom';
  fieldId: string;
  fieldType: CustomFieldType;
  typeConfig: CustomFieldTypeConfig;
  readOnly: boolean;
  widthPx: number;
}

export type Column = BuiltInColumn | CustomColumn;

export type SyncKind = 'list' | 'view';

/** Custom field types ClickUp exposes but refuses writes for. */
export const READ_ONLY_FIELD_TYPES: ReadonlySet<CustomFieldType> = new Set([
  'formula',
  'rollup',
  'automatic_progress',
  'attachment',
  'location',
]);

export const PRIORITIES = [
  { id: 1, name: 'Urgent' },
  { id: 2, name: 'High' },
  { id: 3, name: 'Normal' },
  { id: 4, name: 'Low' },
] as const;

export const BUILT_INS: readonly BuiltInColumn[] = [
  { key: 'id', label: 'Task ID', kind: 'builtin', readOnly: true, widthPx: 110 },
  { key: 'name', label: 'Task Name', kind: 'builtin', readOnly: false, widthPx: 280 },
  { key: 'status', label: 'Status', kind: 'builtin', readOnly: false, widthPx: 130 },
  { key: 'assignees', label: 'Assignees', kind: 'builtin', readOnly: false, widthPx: 180 },
  { key: 'priority', label: 'Priority', kind: 'builtin', readOnly: false, widthPx: 90 },
  { key: 'due_date', label: 'Due Date', kind: 'builtin', readOnly: false, widthPx: 110 },
  { key: 'start_date', label: 'Start Date', kind: 'builtin', readOnly: false, widthPx: 110 },
  { key: 'time_estimate', label: 'Estimate (h)', kind: 'builtin', readOnly: false, widthPx: 100 },
  { key: 'time_spent', label: 'Tracked (h)', kind: 'builtin', readOnly: true, widthPx: 100 },
  { key: 'tags', label: 'Tags', kind: 'builtin', readOnly: false, widthPx: 160 },
  { key: 'description', label: 'Description', kind: 'builtin', readOnly: false, widthPx: 320 },
  { key: 'latest_comment', label: 'Latest Comment', kind: 'builtin', readOnly: true, widthPx: 320 },
  { key: 'parent', label: 'Parent Task', kind: 'builtin', readOnly: true, widthPx: 110 },
  { key: 'list_name', label: 'List', kind: 'builtin', readOnly: true, widthPx: 150 },
  { key: 'date_created', label: 'Created', kind: 'builtin', readOnly: true, widthPx: 130 },
  { key: 'date_updated', label: 'Updated', kind: 'builtin', readOnly: true, widthPx: 130 },
  { key: 'url', label: 'ClickUp Link', kind: 'builtin', readOnly: true, widthPx: 120 },
];

/** Built-ins that stay off unless asked for — they add noise or cost. */
const OPTIONAL: ReadonlySet<BuiltInKey> = new Set([
  'latest_comment',
  'parent',
  'list_name',
  'date_created',
  'date_updated',
  'time_spent',
]);

export function defaultBuiltInKeys(kind: SyncKind): BuiltInKey[] {
  return BUILT_INS.filter((column) => {
    if (!OPTIONAL.has(column.key)) return true;
    // A view can span several lists, so knowing which one earns its place.
    return kind === 'view' && column.key === 'list_name';
  }).map((column) => column.key);
}

export function builtIn(key: string): BuiltInColumn | undefined {
  return BUILT_INS.find((column) => column.key === key);
}

export function buildColumns(
  builtInKeys: readonly string[],
  customFields: readonly ClickUpCustomFieldDefinition[] = [],
  customFieldIds: readonly string[] | null = null,
): Column[] {
  const columns: Column[] = [];

  for (const key of builtInKeys) {
    const column = builtIn(key);
    if (column) columns.push({ ...column });
  }

  for (const field of customFields) {
    if (customFieldIds && !customFieldIds.includes(field.id)) continue;
    columns.push({
      key: `cf:${field.id}`,
      label: field.name,
      kind: 'custom',
      fieldId: field.id,
      fieldType: field.type,
      typeConfig: field.type_config ?? {},
      readOnly: READ_ONLY_FIELD_TYPES.has(field.type),
      widthPx: 150,
    });
  }

  return columns;
}

export function writableColumns(columns: readonly Column[]): Column[] {
  return columns.filter((column) => !column.readOnly);
}

export function indexByKey(columns: readonly Column[]): Map<string, number> {
  return new Map(columns.map((column, index) => [column.key, index]));
}

/** Duplicate labels would make header-based column matching ambiguous. */
export function dedupeLabels(columns: Column[]): Column[] {
  const seen = new Map<string, number>();
  return columns.map((column) => {
    const count = seen.get(column.label) ?? 0;
    seen.set(column.label, count + 1);
    return count === 0 ? column : { ...column, label: `${column.label} (${count + 1})` };
  });
}
