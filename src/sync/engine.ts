import type { ClickUpClient } from '../clickup/client.js';
import type { ClickUpCustomFieldDefinition, ClickUpStatus, ClickUpTask, ClickUpUser } from '../clickup/types.js';
import { buildConflictRequests, buildFormatRequests } from '../sheets/format.js';
import { buildGrid, parseGrid } from '../sheets/grid.js';
import type { SheetsClient } from '../sheets/client.js';
import {
  deleteSnapshots,
  finishRun,
  loadSnapshots,
  saveSnapshots,
  startRun,
  updateSync,
  type SyncRecord,
} from '../store/repos.js';
import { withSyncLock } from '../store/db.js';
import { errorMessage } from '../util/errors.js';
import { encodeCell } from './fieldCodec.js';
import { applyPush, createTask, type PushContext } from './push.js';
import { reconcile, summarise, type ReconcileStats } from './reconcile.js';
import { snapshotRow } from './rowState.js';
import { nextRunAt } from './schedules.js';
import { buildColumns, dedupeLabels, defaultBuiltInKeys, type Column } from './schema.js';

/**
 * One sync pass: read both sides, reconcile, write both sides.
 *
 * There is no execution-time ceiling here — the Apps Script build had to stop
 * at 4.5 minutes and resume from a trigger, which is why very large lists took
 * several passes to settle. A Cloud Run request can simply finish the job.
 */

export interface SyncDeps {
  sheets: SheetsClient;
  clickup: ClickUpClient;
  /** Workspace the connection is bound to; needed to resolve assignees. */
  teamId: string | null;
}

export interface SyncOutcome {
  syncId: string;
  summary: string;
  stats: ReconcileStats;
  warnings: string[];
  durationMs: number;
  skipped?: 'locked' | 'unchanged';
}

/** Latest Comment costs one API call per task, so it is capped. */
const LATEST_COMMENT_CAP = 500;

export async function runSync(sync: SyncRecord, trigger: string, deps: SyncDeps): Promise<SyncOutcome> {
  const result = await withSyncLock(sync.id, () => execute(sync, trigger, deps));
  if (result === null) {
    return {
      syncId: sync.id,
      summary: 'Another run is already in progress',
      stats: emptyStats(),
      warnings: [],
      durationMs: 0,
      skipped: 'locked',
    };
  }
  return result;
}

async function execute(sync: SyncRecord, trigger: string, deps: SyncDeps): Promise<SyncOutcome> {
  const startedAt = Date.now();
  const runId = await startRun(sync.id, trigger);
  const warnings: string[] = [];

  try {
    const meta = await deps.sheets.getMeta(sync.spreadsheet_id);
    const sheetGid = await deps.sheets.ensureSheet(sync.spreadsheet_id, sync.sheet_title);

    const context = await buildContext(sync, deps.clickup, deps.teamId);
    const columns = context.columns;

    // --- read both sides ---------------------------------------------------
    const remoteTasks = await fetchTasks(sync, deps.clickup);
    const latestComments = context.wantsComments
      ? await fetchLatestComments(remoteTasks, deps.clickup, warnings)
      : undefined;

    const grid = await deps.sheets.readGrid(sync.spreadsheet_id, sync.sheet_title);
    const parsed = parseGrid(grid, columns);
    const snapshots = await loadSnapshots(sync.id);
    const modifiedTime = await safeModifiedTime(deps.sheets, sync.spreadsheet_id);

    // --- decide ------------------------------------------------------------
    const plan = reconcile({
      columns,
      sheetRows: parsed.rows,
      remoteTasks,
      snapshots,
      encodeContext: { timeZone: meta.timeZone, latestComments },
      direction: sync.direction,
      policy: sync.conflict_policy,
      options: sync.options,
      sheetUpdatedMs: modifiedTime ? Date.parse(modifiedTime) : 0,
    });

    const pushContext: PushContext = {
      timeZone: meta.timeZone,
      statuses: context.statuses,
      members: context.members,
    };

    // --- write to ClickUp --------------------------------------------------
    if (sync.direction !== 'pull') {
      for (const push of plan.pushes) {
        try {
          const outcome = await applyPush(deps.clickup, push.task, columns, push.values, push.keys, pushContext);
          warnings.push(...outcome.warnings);
        } catch (err) {
          warnings.push(`Task ${push.task.id}: ${errorMessage(err)}`);
        }
      }

      const targetListId = sync.kind === 'list' ? sync.source_id : sync.target_list_id;
      for (const creation of plan.creations) {
        if (!targetListId) {
          warnings.push('New rows cannot become tasks: this view sync has no target list.');
          break;
        }
        try {
          const created = await createTask(deps.clickup, targetListId, columns, creation.values, pushContext);
          const values = columns.map((column) =>
            encodeCell(column, created, { timeZone: meta.timeZone, latestComments }),
          );
          plan.rows[creation.outputIndex] = values;
          plan.snapshots.set(created.id, snapshotRow(columns, values));
        } catch (err) {
          warnings.push(`A new row could not be created in ClickUp: ${errorMessage(err)}`);
          plan.stats.created--;
        }
      }
    }

    // --- write to the sheet -------------------------------------------------
    const output = buildGrid(columns, plan.rows);
    await deps.sheets.ensureGridSize(sync.spreadsheet_id, sheetGid, output.length + 1, columns.length);
    await deps.sheets.writeGrid(sync.spreadsheet_id, sync.sheet_title, output);
    if (parsed.rows.length > plan.rows.length) {
      await deps.sheets.clearBelow(sync.spreadsheet_id, sync.sheet_title, output.length + 1);
    }

    await deps.sheets.batchUpdate(sync.spreadsheet_id, [
      ...buildFormatRequests({
        sheetId: sheetGid,
        columns,
        rowCount: plan.rows.length,
        statuses: context.statuses,
      }),
      ...buildConflictRequests(sheetGid, columns.length, plan.rows.length, plan.conflicts),
    ]);

    // --- persist ------------------------------------------------------------
    await saveSnapshots(sync.id, plan.snapshots);
    await deleteSnapshots(sync.id, plan.removedTaskIds);

    const summary = summarise(plan.stats);
    const modifiedAfterWrite = await safeModifiedTime(deps.sheets, sync.spreadsheet_id);

    await updateSync(sync.id, {
      columns,
      sheetGid,
      spreadsheetName: meta.title,
      lastSyncAt: new Date(),
      lastSyncStatus: warnings.length > 0 ? 'partial' : 'ok',
      lastSyncMessage: summary,
      lastError: warnings[0] ?? '',
      taskCount: plan.rows.length,
      sheetModifiedTime: modifiedAfterWrite,
      nextRunAt: nextRunAt(sync.schedule),
    });

    await finishRun(runId, plan.stats, warnings[0] ?? null);

    return {
      syncId: sync.id,
      summary,
      stats: plan.stats,
      warnings,
      durationMs: Date.now() - startedAt,
    };
  } catch (err) {
    const message = errorMessage(err);
    await updateSync(sync.id, {
      lastSyncAt: new Date(),
      lastSyncStatus: 'error',
      lastError: message,
      nextRunAt: nextRunAt(sync.schedule),
    });
    await finishRun(runId, null, message);
    throw err;
  }
}

// ---- context ---------------------------------------------------------------

interface SyncContext {
  columns: Column[];
  statuses: ClickUpStatus[];
  members: ClickUpUser[];
  customFields: ClickUpCustomFieldDefinition[];
  wantsComments: boolean;
}

export async function buildContext(
  sync: SyncRecord,
  client: ClickUpClient,
  teamId: string | null,
): Promise<SyncContext> {
  const listId = sync.kind === 'list' ? sync.source_id : sync.target_list_id;

  const [list, customFields, members] = await Promise.all([
    listId ? client.getList(listId).catch(() => null) : Promise.resolve(null),
    listId ? client.getListFields(listId).catch(() => []) : Promise.resolve([]),
    teamId ? client.getMembers(teamId).catch(() => []) : Promise.resolve<ClickUpUser[]>([]),
  ]);

  const builtInKeys = sync.options.builtInKeys ?? defaultBuiltInKeys(sync.kind);
  const columns = dedupeLabels(buildColumns(builtInKeys, customFields, sync.options.customFieldIds));

  return {
    columns,
    statuses: list?.statuses ?? [],
    members,
    customFields,
    wantsComments: builtInKeys.includes('latest_comment'),
  };
}

// ---- fetching --------------------------------------------------------------

async function fetchTasks(sync: SyncRecord, client: ClickUpClient): Promise<ClickUpTask[]> {
  const tasks: ClickUpTask[] = [];
  const pages =
    sync.kind === 'view'
      ? client.viewTasks(sync.source_id)
      : client.listTasks(sync.source_id, {
          includeClosed: sync.options.includeClosed,
          includeSubtasks: sync.options.includeSubtasks,
          includeArchived: sync.options.includeArchived,
        });

  for await (const page of pages) tasks.push(...page);
  return tasks;
}

async function fetchLatestComments(
  tasks: readonly ClickUpTask[],
  client: ClickUpClient,
  warnings: string[],
): Promise<Map<string, string>> {
  const comments = new Map<string, string>();
  const limit = Math.min(tasks.length, LATEST_COMMENT_CAP);

  if (tasks.length > LATEST_COMMENT_CAP) {
    warnings.push(
      `Latest Comment filled for the first ${LATEST_COMMENT_CAP} tasks only — it costs one API call each.`,
    );
  }

  for (let i = 0; i < limit; i++) {
    const task = tasks[i];
    if (!task) continue;
    try {
      const comment = await client.getLatestComment(task.id);
      comments.set(task.id, comment?.comment_text ?? '');
    } catch {
      comments.set(task.id, '');
    }
  }
  return comments;
}

async function safeModifiedTime(sheets: SheetsClient, spreadsheetId: string): Promise<string | null> {
  try {
    return await sheets.getModifiedTime(spreadsheetId);
  } catch {
    // Drive scope may not be granted; the sync still works, it just cannot
    // use the cheap "did anything change?" check.
    return null;
  }
}

function emptyStats(): ReconcileStats {
  return { added: 0, updated: 0, pushedFields: 0, created: 0, removed: 0, conflicts: 0, skipped: 0 };
}
