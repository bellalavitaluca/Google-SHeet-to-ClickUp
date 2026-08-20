import type { CellValue } from '../sync/fieldCodec.js';
import type { Column } from '../sync/schema.js';

/**
 * Mapping between the raw cell grid and the sync's column model.
 *
 * Columns are matched by their header text rather than their position, so a
 * user reordering or hiding columns does not scramble the data. Pure
 * functions, so the matching rules are testable without touching Sheets.
 */

export interface SheetRow {
  /** 1-based row number in the sheet. */
  rowIndex: number;
  /** Values in the sync's column order; '' where the column is absent. */
  values: CellValue[];
  blank: boolean;
}

export interface ParsedGrid {
  header: string[];
  rows: SheetRow[];
  /** Column labels present in the sync but missing from the sheet header. */
  missingLabels: string[];
}

export function parseGrid(grid: readonly CellValue[][], columns: readonly Column[]): ParsedGrid {
  const header = (grid[0] ?? []).map((cell) => String(cell ?? ''));

  const indexByLabel = new Map<string, number>();
  header.forEach((label, index) => {
    if (!indexByLabel.has(label)) indexByLabel.set(label, index);
  });

  const missingLabels = columns.filter((column) => !indexByLabel.has(column.label)).map((column) => column.label);

  const rows: SheetRow[] = [];
  for (let i = 1; i < grid.length; i++) {
    const raw = grid[i] ?? [];
    const values = columns.map((column) => {
      const index = indexByLabel.get(column.label);
      return index === undefined ? '' : normalise(raw[index]);
    });
    rows.push({
      rowIndex: i + 1,
      values,
      blank: values.every((value) => value === '' || value === null || value === undefined),
    });
  }

  return { header, rows, missingLabels };
}

/** Sheets omits trailing empty cells entirely; treat those as blank strings. */
function normalise(value: CellValue | undefined): CellValue {
  return value === undefined || value === null ? '' : value;
}

export function headerRow(columns: readonly Column[]): CellValue[] {
  return columns.map((column) => column.label);
}

/** The full grid to write: header plus one row per task. */
export function buildGrid(columns: readonly Column[], rows: readonly CellValue[][]): CellValue[][] {
  return [headerRow(columns), ...rows.map((row) => padTo(row, columns.length))];
}

function padTo(row: readonly CellValue[], width: number): CellValue[] {
  const padded = row.slice(0, width) as CellValue[];
  while (padded.length < width) padded.push('');
  return padded;
}
