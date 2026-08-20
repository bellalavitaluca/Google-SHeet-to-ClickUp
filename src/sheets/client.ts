import { sheets as sheetsApi, type sheets_v4 } from '@googleapis/sheets';
import { drive as driveApi } from '@googleapis/drive';
import { OAuth2Client } from 'google-auth-library';
import { AppError } from '../util/errors.js';
import type { CellValue } from '../sync/fieldCodec.js';

/**
 * Google Sheets and Drive access on behalf of the add-on user.
 *
 * The add-on framework hands us a short-lived user OAuth token with every
 * request, so there is no token to store or refresh — a client is built per
 * request and thrown away.
 */

export interface SpreadsheetMeta {
  spreadsheetId: string;
  title: string;
  /** Drives every date conversion; see util/dates.ts. */
  timeZone: string;
  sheets: Array<{ sheetId: number; title: string; rowCount: number; columnCount: number }>;
}

export class SheetsClient {
  private readonly sheets: sheets_v4.Sheets;
  private readonly drive: ReturnType<typeof driveApi>;

  constructor(userOAuthToken: string) {
    const auth = new OAuth2Client();
    auth.setCredentials({ access_token: userOAuthToken });
    this.sheets = sheetsApi({ version: 'v4', auth });
    this.drive = driveApi({ version: 'v3', auth });
  }

  async getMeta(spreadsheetId: string): Promise<SpreadsheetMeta> {
    const response = await this.sheets.spreadsheets.get({
      spreadsheetId,
      fields: 'properties(title,timeZone),sheets(properties(sheetId,title,gridProperties))',
    });

    const properties = response.data.properties;
    return {
      spreadsheetId,
      title: properties?.title ?? 'Untitled',
      timeZone: properties?.timeZone || 'UTC',
      sheets: (response.data.sheets ?? []).map((sheet) => ({
        sheetId: sheet.properties?.sheetId ?? 0,
        title: sheet.properties?.title ?? '',
        rowCount: sheet.properties?.gridProperties?.rowCount ?? 1000,
        columnCount: sheet.properties?.gridProperties?.columnCount ?? 26,
      })),
    };
  }

  /**
   * Drive's modifiedTime for the file — one cheap call that says whether the
   * sheet is worth re-reading. The Sheets API has no change feed, so this is
   * how hand edits are noticed without pulling the whole grid every minute.
   */
  async getModifiedTime(spreadsheetId: string): Promise<string | null> {
    const response = await this.drive.files.get({
      fileId: spreadsheetId,
      fields: 'modifiedTime',
      supportsAllDrives: true,
    });
    return response.data.modifiedTime ?? null;
  }

  /** Creates the tab if it is missing; returns its numeric sheet id. */
  async ensureSheet(spreadsheetId: string, title: string): Promise<number> {
    const meta = await this.getMeta(spreadsheetId);
    const existing = meta.sheets.find((sheet) => sheet.title === title);
    if (existing) return existing.sheetId;

    const response = await this.sheets.spreadsheets.batchUpdate({
      spreadsheetId,
      requestBody: { requests: [{ addSheet: { properties: { title } } }] },
    });

    const sheetId = response.data.replies?.[0]?.addSheet?.properties?.sheetId;
    if (sheetId === null || sheetId === undefined) {
      throw new AppError(`Could not create a sheet tab named "${title}".`);
    }
    return sheetId;
  }

  /** A tab name not already taken in the spreadsheet. */
  async uniqueSheetTitle(spreadsheetId: string, preferred: string): Promise<string> {
    const meta = await this.getMeta(spreadsheetId);
    const taken = new Set(meta.sheets.map((sheet) => sheet.title));
    const base = preferred.slice(0, 90).trim() || 'ClickUp';
    if (!taken.has(base)) return base;
    for (let suffix = 2; suffix < 100; suffix++) {
      const candidate = `${base.slice(0, 85)} (${suffix})`;
      if (!taken.has(candidate)) return candidate;
    }
    return `${base.slice(0, 80)} ${Date.now()}`;
  }

  /**
   * Reads a whole tab. UNFORMATTED_VALUE keeps numbers as numbers and
   * SERIAL_NUMBER keeps dates as serials, which is what fieldCodec expects.
   */
  async readGrid(spreadsheetId: string, sheetTitle: string): Promise<CellValue[][]> {
    const response = await this.sheets.spreadsheets.values.get({
      spreadsheetId,
      range: `'${escapeTitle(sheetTitle)}'`,
      valueRenderOption: 'UNFORMATTED_VALUE',
      dateTimeRenderOption: 'SERIAL_NUMBER',
      majorDimension: 'ROWS',
    });
    return (response.data.values ?? []) as CellValue[][];
  }

  async writeGrid(spreadsheetId: string, sheetTitle: string, values: CellValue[][]): Promise<void> {
    if (values.length === 0) return;
    const width = Math.max(...values.map((row) => row.length));
    await this.sheets.spreadsheets.values.update({
      spreadsheetId,
      range: `'${escapeTitle(sheetTitle)}'!A1:${columnLetter(width)}${values.length}`,
      valueInputOption: 'RAW',
      requestBody: { values: values as unknown[][] },
    });
  }

  /** Clears everything from `fromRow` (1-based) downwards. */
  async clearBelow(spreadsheetId: string, sheetTitle: string, fromRow: number): Promise<void> {
    await this.sheets.spreadsheets.values.clear({
      spreadsheetId,
      range: `'${escapeTitle(sheetTitle)}'!A${fromRow}:ZZZ`,
    });
  }

  async batchUpdate(spreadsheetId: string, requests: sheets_v4.Schema$Request[]): Promise<void> {
    if (requests.length === 0) return;
    await this.sheets.spreadsheets.batchUpdate({ spreadsheetId, requestBody: { requests } });
  }

  /** Makes sure the grid is at least this big before writing into it. */
  async ensureGridSize(
    spreadsheetId: string,
    sheetId: number,
    rows: number,
    columns: number,
  ): Promise<void> {
    await this.batchUpdate(spreadsheetId, [
      {
        updateSheetProperties: {
          properties: { sheetId, gridProperties: { rowCount: Math.max(rows, 2), columnCount: Math.max(columns, 1) } },
          fields: 'gridProperties.rowCount,gridProperties.columnCount',
        },
      },
    ]);
  }
}

/** A single quote inside a sheet title has to be doubled in an A1 range. */
export function escapeTitle(title: string): string {
  return title.replace(/'/g, "''");
}

/** 1 -> A, 26 -> Z, 27 -> AA. */
export function columnLetter(index: number): string {
  let result = '';
  let remaining = index;
  while (remaining > 0) {
    const modulo = (remaining - 1) % 26;
    result = String.fromCharCode(65 + modulo) + result;
    remaining = Math.floor((remaining - modulo) / 26);
  }
  return result || 'A';
}
