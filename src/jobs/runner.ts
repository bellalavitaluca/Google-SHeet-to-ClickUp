import { accessTokenFromRefresh } from '../auth/googleAuth.js';
import { backgroundRefreshToken, clickupClientFor } from '../auth/session.js';
import { SheetsClient } from '../sheets/client.js';
import {
  claimLiveEventSyncIds,
  getConnection,
  getSync,
  listDueSyncs,
  listSyncsToPoll,
  pruneLiveEvents,
  updateSync,
  type SyncRecord,
} from '../store/repos.js';
import { runSync, type SyncDeps } from '../sync/engine.js';
import { nextRunAt } from '../sync/schedules.js';
import { errorMessage } from '../util/errors.js';

/**
 * Background work. Cloud Scheduler pokes these endpoints; each one is
 * idempotent and safe to run concurrently, because every sync takes a
 * Postgres advisory lock before it touches anything.
 */

export interface JobReport {
  considered: number;
  ran: number;
  skipped: number;
  failed: Array<{ syncId: string; error: string }>;
}

function emptyReport(): JobReport {
  return { considered: 0, ran: 0, skipped: 0, failed: [] };
}

/**
 * Builds the clients a background run needs.
 *
 * Returns null when the user has not granted offline access — nothing can run
 * on their behalf until they do, and the add-on surfaces that as
 * "Action needed" rather than failing silently.
 */
export async function buildDepsForSync(sync: SyncRecord): Promise<SyncDeps | null> {
  const connection = await getConnection(sync.account_id);
  if (!connection) return null;

  const refreshToken = await backgroundRefreshToken(sync.account_id);
  if (!refreshToken) return null;

  const accessToken = await accessTokenFromRefresh(refreshToken);
  return {
    sheets: new SheetsClient(accessToken),
    clickup: clickupClientFor(connection),
    teamId: connection.team_id,
  };
}

async function runOne(sync: SyncRecord, trigger: string, report: JobReport): Promise<void> {
  try {
    const deps = await buildDepsForSync(sync);
    if (!deps) {
      report.skipped++;
      await updateSync(sync.id, {
        lastSyncStatus: 'error',
        lastError: 'Background sync needs Google authorisation. Open the add-on and authorise it.',
        nextRunAt: nextRunAt(sync.schedule),
      });
      return;
    }

    const outcome = await runSync(sync, trigger, deps);
    if (outcome.skipped) report.skipped++;
    else report.ran++;
  } catch (err) {
    report.failed.push({ syncId: sync.id, error: errorMessage(err) });
  }
}

/** Runs every sync whose cadence has come round. */
export async function runDueSyncs(limit = 25): Promise<JobReport> {
  const report = emptyReport();
  const due = await listDueSyncs(limit);
  report.considered = due.length;

  for (const sync of due) await runOne(sync, 'scheduled', report);
  return report;
}

/** Applies whatever ClickUp told us about since the last drain. */
export async function drainLiveEvents(limit = 100): Promise<JobReport> {
  const report = emptyReport();
  const syncIds = await claimLiveEventSyncIds(limit);
  report.considered = syncIds.length;

  for (const syncId of syncIds) {
    const sync = await getSync(syncId);
    if (!sync) {
      report.skipped++;
      continue;
    }
    await runOne(sync, 'live', report);
  }

  await pruneLiveEvents().catch(() => undefined);
  return report;
}

/**
 * Notices hand edits in the sheet.
 *
 * This is the one capability lost by dropping Apps Script: there is no onEdit
 * trigger and no change feed on the Sheets API, so a two-way sync finds out
 * that someone typed in a cell by watching Drive's modifiedTime. One cheap
 * metadata call per sync per tick, and a full sync only when it actually moved.
 */
export async function pollEditedSheets(limit = 100): Promise<JobReport> {
  const report = emptyReport();
  const candidates = await listSyncsToPoll(limit);
  report.considered = candidates.length;

  for (const sync of candidates) {
    try {
      const deps = await buildDepsForSync(sync);
      if (!deps) {
        report.skipped++;
        continue;
      }

      const modifiedTime = await deps.sheets.getModifiedTime(sync.spreadsheet_id);
      if (!modifiedTime || modifiedTime === sync.sheet_modified_time) {
        report.skipped++;
        continue;
      }

      const outcome = await runSync(sync, 'edit', deps);
      if (outcome.skipped) report.skipped++;
      else report.ran++;
    } catch (err) {
      report.failed.push({ syncId: sync.id, error: errorMessage(err) });
    }
  }

  return report;
}
