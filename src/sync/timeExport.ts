import type { ClickUpClient } from '../clickup/client.js';
import type { SheetsClient } from '../sheets/client.js';
import { msToSerial } from '../util/dates.js';
import type { CellValue } from './fieldCodec.js';

/**
 * Time-tracking export: ClickUp time entries for a date range, into their own
 * tab. Reading other people's entries needs workspace-admin rights in ClickUp;
 * without them the API returns only the connected user's, which is what the
 * card warns about.
 */

export const TIME_COLUMNS = [
  'Date',
  'User',
  'Task ID',
  'Task Name',
  'List',
  'Space',
  'Billable',
  'Duration (h)',
  'Description',
  'Tags',
  'Start',
  'End',
] as const;

export type RangeKey = 'last7' | 'last30' | 'thisMonth' | 'lastMonth' | 'thisYear' | 'custom';

export interface ResolvedRange {
  start: number;
  end: number;
  label: string;
}

export function resolveRange(key: RangeKey, now = new Date(), custom?: { start?: string; end?: string }): ResolvedRange {
  const end = now.getTime();
  const day = 86_400_000;

  switch (key) {
    case 'last7':
      return { start: end - 7 * day, end, label: 'Last 7 days' };
    case 'thisMonth':
      return { start: Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1), end, label: 'This month' };
    case 'lastMonth':
      return {
        start: Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1),
        end: Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1) - 1,
        label: 'Last month',
      };
    case 'thisYear':
      return { start: Date.UTC(now.getUTCFullYear(), 0, 1), end, label: 'This year' };
    case 'custom': {
      const start = custom?.start ? Date.parse(custom.start) : end - 30 * day;
      const finish = custom?.end ? Date.parse(custom.end) : end;
      return { start, end: finish, label: 'Custom range' };
    }
    case 'last30':
    default:
      return { start: end - 30 * day, end, label: 'Last 30 days' };
  }
}

export interface TimeExportResult {
  rows: number;
  hours: number;
  sheetTitle: string;
  message: string;
}

export async function exportTimeEntries(options: {
  clickup: ClickUpClient;
  sheets: SheetsClient;
  spreadsheetId: string;
  sheetTitle: string;
  teamId: string;
  range: RangeKey;
  assigneeId?: number | null;
  now?: Date;
}): Promise<TimeExportResult> {
  const range = resolveRange(options.range, options.now ?? new Date());
  const meta = await options.sheets.getMeta(options.spreadsheetId);
  const sheetGid = await options.sheets.ensureSheet(options.spreadsheetId, options.sheetTitle);

  const entries = await options.clickup.getTimeEntries(
    options.teamId,
    range.start,
    range.end,
    options.assigneeId ? { assignee: options.assigneeId } : {},
  );

  const rows: CellValue[][] = entries
    .map((entry) => {
      const durationMs = Math.abs(Number(entry.duration ?? 0));
      const startMs = entry.start ? Number(entry.start) : null;
      const endMs = entry.end ? Number(entry.end) : null;

      return [
        startMs ? msToSerial(startMs, meta.timeZone) : '',
        entry.user?.email ?? entry.user?.username ?? '',
        entry.task?.id ?? '',
        entry.task?.name ?? '',
        entry.task_location?.list_name ?? '',
        entry.task_location?.space_name ?? '',
        Boolean(entry.billable),
        Math.round((durationMs / 3_600_000) * 100) / 100,
        entry.description ?? '',
        (entry.tags ?? []).map((tag) => tag.name).join(', '),
        startMs ? msToSerial(startMs, meta.timeZone) : '',
        endMs ? msToSerial(endMs, meta.timeZone) : '',
      ] satisfies CellValue[];
    })
    .sort((a, b) => Number(b[0] ?? 0) - Number(a[0] ?? 0));

  const grid: CellValue[][] = [[...TIME_COLUMNS], ...rows];
  await options.sheets.ensureGridSize(options.spreadsheetId, sheetGid, grid.length + 1, TIME_COLUMNS.length);
  await options.sheets.writeGrid(options.spreadsheetId, options.sheetTitle, grid);
  await options.sheets.clearBelow(options.spreadsheetId, options.sheetTitle, grid.length + 1);

  await options.sheets.batchUpdate(options.spreadsheetId, [
    {
      updateSheetProperties: {
        properties: { sheetId: sheetGid, gridProperties: { frozenRowCount: 1 } },
        fields: 'gridProperties.frozenRowCount',
      },
    },
    {
      repeatCell: {
        range: { sheetId: sheetGid, startRowIndex: 0, endRowIndex: 1 },
        cell: { userEnteredFormat: { textFormat: { bold: true }, backgroundColor: { red: 0.945, green: 0.953, blue: 0.961 } } },
        fields: 'userEnteredFormat(textFormat,backgroundColor)',
      },
    },
    {
      repeatCell: {
        range: { sheetId: sheetGid, startRowIndex: 1, startColumnIndex: 0, endColumnIndex: 1 },
        cell: { userEnteredFormat: { numberFormat: { type: 'DATE', pattern: 'yyyy-mm-dd' } } },
        fields: 'userEnteredFormat.numberFormat',
      },
    },
    {
      repeatCell: {
        range: { sheetId: sheetGid, startRowIndex: 1, startColumnIndex: 10, endColumnIndex: 12 },
        cell: { userEnteredFormat: { numberFormat: { type: 'DATE_TIME', pattern: 'yyyy-mm-dd hh:mm' } } },
        fields: 'userEnteredFormat.numberFormat',
      },
    },
  ]);

  const totalHours = rows.reduce((sum, row) => sum + Number(row[7] ?? 0), 0);
  return {
    rows: rows.length,
    hours: Math.round(totalHours * 100) / 100,
    sheetTitle: options.sheetTitle,
    message: `${rows.length} entries · ${Math.round(totalHours * 100) / 100} h · ${range.label}`,
  };
}
