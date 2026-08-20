import { describe, expect, it } from 'vitest';
import { buildGrid, headerRow, parseGrid } from './grid.js';
import { buildColumns } from '../sync/schema.js';

const COLUMNS = buildColumns(['id', 'name', 'status']);

describe('parseGrid', () => {
  it('reads rows into the sync column order', () => {
    const grid = [
      ['Task ID', 'Task Name', 'Status'],
      ['abc', 'Write brief', 'Open'],
    ];
    const parsed = parseGrid(grid, COLUMNS);
    expect(parsed.rows).toHaveLength(1);
    expect(parsed.rows[0]).toMatchObject({ rowIndex: 2, values: ['abc', 'Write brief', 'Open'], blank: false });
  });

  it('follows the header when columns have been reordered by hand', () => {
    const grid = [
      ['Status', 'Task ID', 'Task Name'],
      ['Done', 'abc', 'Write brief'],
    ];
    expect(parseGrid(grid, COLUMNS).rows[0]?.values).toEqual(['abc', 'Write brief', 'Done']);
  });

  it('tolerates extra columns the sync does not know about', () => {
    const grid = [
      ['Task ID', 'My own notes', 'Task Name', 'Status'],
      ['abc', 'ignore me', 'Write brief', 'Open'],
    ];
    expect(parseGrid(grid, COLUMNS).rows[0]?.values).toEqual(['abc', 'Write brief', 'Open']);
  });

  it('reports a column that is missing from the sheet instead of guessing', () => {
    const grid = [['Task ID', 'Task Name'], ['abc', 'Write brief']];
    const parsed = parseGrid(grid, COLUMNS);
    expect(parsed.missingLabels).toEqual(['Status']);
    expect(parsed.rows[0]?.values).toEqual(['abc', 'Write brief', '']);
  });

  it('pads rows that Sheets truncated to their last non-empty cell', () => {
    const grid = [['Task ID', 'Task Name', 'Status'], ['abc']];
    expect(parseGrid(grid, COLUMNS).rows[0]?.values).toEqual(['abc', '', '']);
  });

  it('marks an entirely empty row blank so it is not mistaken for a new task', () => {
    const grid = [['Task ID', 'Task Name', 'Status'], ['', '', ''], ['', 'A new task', '']];
    const parsed = parseGrid(grid, COLUMNS);
    expect(parsed.rows[0]?.blank).toBe(true);
    expect(parsed.rows[1]?.blank).toBe(false);
  });

  it('handles an empty sheet', () => {
    const parsed = parseGrid([], COLUMNS);
    expect(parsed.rows).toEqual([]);
    expect(parsed.header).toEqual([]);
  });
});

describe('buildGrid', () => {
  it('puts the header first and pads every row to the column count', () => {
    const grid = buildGrid(COLUMNS, [['abc', 'Write brief']]);
    expect(grid[0]).toEqual(headerRow(COLUMNS));
    expect(grid[1]).toEqual(['abc', 'Write brief', '']);
  });

  it('trims a row that is somehow too wide', () => {
    const grid = buildGrid(COLUMNS, [['a', 'b', 'c', 'extra']]);
    expect(grid[1]).toEqual(['a', 'b', 'c']);
  });
});
