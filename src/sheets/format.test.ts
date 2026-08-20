import { describe, expect, it } from 'vitest';
import { buildConflictRequests, buildFormatRequests } from './format.js';
import { buildColumns } from '../sync/schema.js';

const columns = buildColumns(
  ['id', 'name', 'status', 'priority', 'due_date', 'time_estimate', 'url'],
  [
    { id: 'f1', name: 'Client', type: 'drop_down', type_config: { options: [{ id: 'a', name: 'Acme' }] } },
    { id: 'f2', name: 'Signed', type: 'checkbox' },
    { id: 'f3', name: 'Fee', type: 'currency' },
  ],
);

const requests = buildFormatRequests({
  sheetId: 42,
  columns,
  rowCount: 10,
  statuses: [{ status: 'to do' }, { status: 'in progress' }],
});

describe('buildFormatRequests', () => {
  it('freezes the header row', () => {
    expect(requests[0]?.updateSheetProperties?.properties?.gridProperties?.frozenRowCount).toBe(1);
  });

  it('formats date columns as dates and estimates as two decimals', () => {
    const patterns = requests
      .map((request) => request.repeatCell?.cell?.userEnteredFormat?.numberFormat)
      .filter(Boolean);
    expect(patterns).toContainEqual({ type: 'DATE', pattern: 'yyyy-mm-dd' });
    expect(patterns).toContainEqual({ type: 'NUMBER', pattern: '0.00' });
    expect(patterns).toContainEqual({ type: 'CURRENCY', pattern: '#,##0.00' });
  });

  it('offers the list real statuses as a dropdown, title-cased', () => {
    const validations = requests.map((request) => request.setDataValidation?.rule).filter(Boolean);
    const statusRule = validations.find((rule) =>
      rule?.condition?.values?.some((value) => value.userEnteredValue === 'In Progress'),
    );
    expect(statusRule).toBeDefined();
    expect(statusRule?.strict).toBe(false);
  });

  it('turns a checkbox custom field into a real checkbox', () => {
    const booleanRule = requests.find((request) => request.setDataValidation?.rule?.condition?.type === 'BOOLEAN');
    expect(booleanRule).toBeDefined();
  });

  it('sets a width for every column', () => {
    const widths = requests.filter((request) => request.updateDimensionProperties);
    expect(widths).toHaveLength(columns.length);
  });
});

describe('buildConflictRequests', () => {
  it('clears previous highlights before applying new ones', () => {
    const [clear, ...rest] = buildConflictRequests(42, 5, 10, [{ rowIndex: 3, columnIndex: 2 }]);
    expect(clear?.repeatCell?.range).toMatchObject({ startRowIndex: 1, endRowIndex: 11 });
    expect(clear?.repeatCell?.cell?.note).toBe('');
    expect(rest).toHaveLength(1);
  });

  it('converts 1-based cell coordinates to the half-open ranges the API wants', () => {
    const [, highlight] = buildConflictRequests(42, 5, 10, [{ rowIndex: 3, columnIndex: 2 }]);
    expect(highlight?.repeatCell?.range).toMatchObject({
      startRowIndex: 2,
      endRowIndex: 3,
      startColumnIndex: 1,
      endColumnIndex: 2,
    });
    expect(highlight?.repeatCell?.cell?.note).toContain('conflict policy');
  });

  it('skips the clearing pass when the sheet has no body rows yet', () => {
    expect(buildConflictRequests(42, 5, 0, [])).toEqual([]);
  });
});
