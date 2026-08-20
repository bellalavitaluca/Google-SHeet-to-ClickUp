import type { sheets_v4 } from '@googleapis/sheets';
import type { ClickUpStatus } from '../clickup/types.js';
import { PRIORITIES, type Column } from '../sync/schema.js';
import { titleCase } from '../sync/fieldCodec.js';

/**
 * Builds the batchUpdate requests that make a synced tab readable: frozen
 * bold header, sensible number formats, checkboxes, and dropdowns matching the
 * list's real statuses.
 */

const HEADER_BACKGROUND = { red: 0.945, green: 0.953, blue: 0.961 };
const CONFLICT_BACKGROUND = { red: 1, green: 0.953, blue: 0.804 };

const CONFLICT_NOTE =
  'Changed in both ClickUp and this sheet since the last sync. ' +
  "The sync's conflict policy decided the winner.";

export interface FormatContext {
  sheetId: number;
  columns: readonly Column[];
  rowCount: number;
  statuses?: readonly ClickUpStatus[];
}

export function buildFormatRequests(ctx: FormatContext): sheets_v4.Schema$Request[] {
  const { sheetId, columns } = ctx;
  const bodyRows = Math.max(ctx.rowCount, 1);
  const requests: sheets_v4.Schema$Request[] = [];

  requests.push({
    updateSheetProperties: {
      properties: { sheetId, gridProperties: { frozenRowCount: 1 } },
      fields: 'gridProperties.frozenRowCount',
    },
  });

  requests.push({
    repeatCell: {
      range: { sheetId, startRowIndex: 0, endRowIndex: 1, startColumnIndex: 0, endColumnIndex: columns.length },
      cell: {
        userEnteredFormat: {
          textFormat: { bold: true },
          backgroundColor: HEADER_BACKGROUND,
          verticalAlignment: 'MIDDLE',
        },
      },
      fields: 'userEnteredFormat(textFormat,backgroundColor,verticalAlignment)',
    },
  });

  columns.forEach((column, index) => {
    const bodyRange = {
      sheetId,
      startRowIndex: 1,
      endRowIndex: bodyRows + 1,
      startColumnIndex: index,
      endColumnIndex: index + 1,
    };

    requests.push({
      updateDimensionProperties: {
        range: { sheetId, dimension: 'COLUMNS', startIndex: index, endIndex: index + 1 },
        properties: { pixelSize: column.widthPx },
        fields: 'pixelSize',
      },
    });

    const numberFormat = numberFormatFor(column);
    if (numberFormat) {
      requests.push({
        repeatCell: {
          range: bodyRange,
          cell: { userEnteredFormat: { numberFormat } },
          fields: 'userEnteredFormat.numberFormat',
        },
      });
    }

    const validation = validationFor(column, ctx.statuses);
    if (validation) {
      requests.push({ setDataValidation: { range: bodyRange, rule: validation } });
    }

    if (column.readOnly) {
      requests.push({
        repeatCell: {
          range: { sheetId, startRowIndex: 0, endRowIndex: 1, startColumnIndex: index, endColumnIndex: index + 1 },
          cell: { userEnteredFormat: { textFormat: { italic: true, foregroundColor: { red: 0.37, green: 0.39, blue: 0.4 } } } },
          fields: 'userEnteredFormat.textFormat',
        },
      });
    }
  });

  return requests;
}

function numberFormatFor(column: Column): sheets_v4.Schema$NumberFormat | null {
  const isDate =
    column.key === 'due_date' ||
    column.key === 'start_date' ||
    column.key === 'date_created' ||
    column.key === 'date_updated' ||
    (column.kind === 'custom' && column.fieldType === 'date');

  if (isDate) return { type: 'DATE', pattern: 'yyyy-mm-dd' };
  if (column.key === 'time_estimate' || column.key === 'time_spent') return { type: 'NUMBER', pattern: '0.00' };
  if (column.kind === 'custom' && column.fieldType === 'currency') return { type: 'CURRENCY', pattern: '#,##0.00' };
  return null;
}

function validationFor(
  column: Column,
  statuses: readonly ClickUpStatus[] | undefined,
): sheets_v4.Schema$DataValidationRule | null {
  if (column.key === 'status' && statuses && statuses.length > 0) {
    return oneOf(statuses.map((status) => titleCase(status.status)));
  }
  if (column.key === 'priority') {
    return oneOf(PRIORITIES.map((priority) => priority.name));
  }
  if (column.kind === 'custom' && column.fieldType === 'checkbox') {
    return { condition: { type: 'BOOLEAN' }, strict: true };
  }
  if (column.kind === 'custom' && column.fieldType === 'drop_down') {
    const options = (column.typeConfig.options ?? [])
      .map((option) => option.name ?? option.label ?? '')
      .filter(Boolean);
    return options.length > 0 ? oneOf(options) : null;
  }
  return null;
}

function oneOf(values: string[]): sheets_v4.Schema$DataValidationRule {
  return {
    condition: { type: 'ONE_OF_LIST', values: values.map((value) => ({ userEnteredValue: value })) },
    // Not strict: a status can be renamed in ClickUp between syncs, and a hard
    // rejection would block the sync from writing the new value.
    strict: false,
    showCustomUi: true,
  };
}

export interface ConflictCell {
  rowIndex: number; // 1-based, as in the sheet
  columnIndex: number; // 1-based
}

export function buildConflictRequests(
  sheetId: number,
  columnCount: number,
  rowCount: number,
  conflicts: readonly ConflictCell[],
): sheets_v4.Schema$Request[] {
  const requests: sheets_v4.Schema$Request[] = [];

  if (rowCount > 0 && columnCount > 0) {
    requests.push({
      repeatCell: {
        range: {
          sheetId,
          startRowIndex: 1,
          endRowIndex: rowCount + 1,
          startColumnIndex: 0,
          endColumnIndex: columnCount,
        },
        cell: { userEnteredFormat: { backgroundColor: { red: 1, green: 1, blue: 1 } }, note: '' },
        fields: 'userEnteredFormat.backgroundColor,note',
      },
    });
  }

  for (const cell of conflicts) {
    requests.push({
      repeatCell: {
        range: {
          sheetId,
          startRowIndex: cell.rowIndex - 1,
          endRowIndex: cell.rowIndex,
          startColumnIndex: cell.columnIndex - 1,
          endColumnIndex: cell.columnIndex,
        },
        cell: { userEnteredFormat: { backgroundColor: CONFLICT_BACKGROUND }, note: CONFLICT_NOTE },
        fields: 'userEnteredFormat.backgroundColor,note',
      },
    });
  }

  return requests;
}
