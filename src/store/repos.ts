import type { Column } from '../sync/schema.js';
import type { ConflictPolicy, Snapshot } from '../sync/rowState.js';
import { nextRunAt } from '../sync/schedules.js';
import { query, queryOne } from './db.js';

/** Row shapes as stored, plus the read/write helpers each one needs. */

export type SyncDirection = 'pull' | 'push' | 'two_way';
export type SyncKind = 'list' | 'view';

export interface SyncOptions {
  includeClosed: boolean;
  includeSubtasks: boolean;
  includeArchived: boolean;
  createTasksFromNewRows: boolean;
  removeDeletedRows: boolean;
  builtInKeys: string[] | null;
  customFieldIds: string[] | null;
}

export const DEFAULT_SYNC_OPTIONS: SyncOptions = {
  includeClosed: true,
  includeSubtasks: false,
  includeArchived: false,
  createTasksFromNewRows: true,
  removeDeletedRows: true,
  builtInKeys: null,
  customFieldIds: null,
};

export interface AccountRecord {
  id: string;
  google_user_id: string;
  email: string;
}

export interface ConnectionRecord {
  id: string;
  account_id: string;
  auth_mode: 'personal' | 'oauth';
  encrypted_token: string;
  clickup_user_id: string | null;
  clickup_username: string | null;
  team_id: string | null;
  team_name: string | null;
}

export interface SyncRecord {
  id: string;
  account_id: string;
  connection_id: string;
  spreadsheet_id: string;
  spreadsheet_name: string;
  sheet_title: string;
  sheet_gid: number | null;
  kind: SyncKind;
  source_id: string;
  source_name: string;
  target_list_id: string | null;
  direction: SyncDirection;
  schedule: string;
  conflict_policy: ConflictPolicy;
  live_sync: boolean;
  options: SyncOptions;
  columns: Column[];
  last_sync_at: Date | null;
  last_sync_status: string | null;
  last_sync_message: string;
  last_error: string;
  task_count: number;
  sheet_modified_time: string | null;
  next_run_at: Date | null;
}

// ---- accounts and connections ---------------------------------------------

export async function upsertAccount(googleUserId: string, email: string): Promise<AccountRecord> {
  const row = await queryOne<AccountRecord>(
    `insert into accounts (google_user_id, email)
     values ($1, $2)
     on conflict (google_user_id) do update set email = excluded.email
     returning id, google_user_id, email`,
    [googleUserId, email],
  );
  if (!row) throw new Error('Failed to persist the account record.');
  return row;
}

export function getConnection(accountId: string): Promise<ConnectionRecord | null> {
  return queryOne<ConnectionRecord>('select * from clickup_connections where account_id = $1', [accountId]);
}

export async function saveConnection(input: {
  accountId: string;
  authMode: 'personal' | 'oauth';
  encryptedToken: string;
  clickupUserId?: string | null;
  clickupUsername?: string | null;
  teamId?: string | null;
  teamName?: string | null;
}): Promise<ConnectionRecord> {
  const row = await queryOne<ConnectionRecord>(
    `insert into clickup_connections
       (account_id, auth_mode, encrypted_token, clickup_user_id, clickup_username, team_id, team_name)
     values ($1, $2, $3, $4, $5, $6, $7)
     on conflict (account_id) do update set
       auth_mode        = excluded.auth_mode,
       encrypted_token  = excluded.encrypted_token,
       clickup_user_id  = excluded.clickup_user_id,
       clickup_username = excluded.clickup_username,
       team_id          = coalesce(excluded.team_id, clickup_connections.team_id),
       team_name        = coalesce(excluded.team_name, clickup_connections.team_name),
       updated_at       = now()
     returning *`,
    [
      input.accountId,
      input.authMode,
      input.encryptedToken,
      input.clickupUserId ?? null,
      input.clickupUsername ?? null,
      input.teamId ?? null,
      input.teamName ?? null,
    ],
  );
  if (!row) throw new Error('Failed to persist the ClickUp connection.');
  return row;
}

export async function setConnectionTeam(accountId: string, teamId: string, teamName: string): Promise<void> {
  await query('update clickup_connections set team_id = $2, team_name = $3, updated_at = now() where account_id = $1', [
    accountId,
    teamId,
    teamName,
  ]);
}

export async function deleteConnection(accountId: string): Promise<void> {
  await query('delete from clickup_connections where account_id = $1', [accountId]);
}

// ---- syncs -----------------------------------------------------------------

export function getSync(syncId: string): Promise<SyncRecord | null> {
  return queryOne<SyncRecord>('select * from syncs where id = $1', [syncId]);
}

export function listSyncsForSpreadsheet(accountId: string, spreadsheetId: string): Promise<SyncRecord[]> {
  return query<SyncRecord>(
    'select * from syncs where account_id = $1 and spreadsheet_id = $2 order by created_at',
    [accountId, spreadsheetId],
  );
}

/** Syncs the same user has in other files — the sidebar's cross-file list. */
export function listSyncsInOtherFiles(accountId: string, spreadsheetId: string): Promise<SyncRecord[]> {
  return query<SyncRecord>(
    `select * from syncs
     where account_id = $1 and spreadsheet_id <> $2
     order by coalesce(last_sync_at, created_at) desc
     limit 25`,
    [accountId, spreadsheetId],
  );
}

export async function createSync(input: {
  accountId: string;
  connectionId: string;
  spreadsheetId: string;
  spreadsheetName: string;
  sheetTitle: string;
  sheetGid: number | null;
  kind: SyncKind;
  sourceId: string;
  sourceName: string;
  targetListId: string | null;
  direction: SyncDirection;
  schedule: string;
  conflictPolicy: ConflictPolicy;
  options: SyncOptions;
}): Promise<SyncRecord> {
  const row = await queryOne<SyncRecord>(
    `insert into syncs
       (account_id, connection_id, spreadsheet_id, spreadsheet_name, sheet_title, sheet_gid,
        kind, source_id, source_name, target_list_id, direction, schedule, conflict_policy,
        options, next_run_at)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
     returning *`,
    [
      input.accountId,
      input.connectionId,
      input.spreadsheetId,
      input.spreadsheetName,
      input.sheetTitle,
      input.sheetGid,
      input.kind,
      input.sourceId,
      input.sourceName,
      input.targetListId,
      input.direction,
      input.schedule,
      input.conflictPolicy,
      JSON.stringify(input.options),
      nextRunAt(input.schedule),
    ],
  );
  if (!row) throw new Error('Failed to create the sync.');
  return row;
}

const UPDATABLE_COLUMNS: Record<string, string> = {
  direction: 'direction',
  schedule: 'schedule',
  conflictPolicy: 'conflict_policy',
  liveSync: 'live_sync',
  options: 'options',
  columns: 'columns',
  sheetGid: 'sheet_gid',
  sourceName: 'source_name',
  targetListId: 'target_list_id',
  spreadsheetName: 'spreadsheet_name',
  sheetModifiedTime: 'sheet_modified_time',
  nextRunAt: 'next_run_at',
  lastSyncAt: 'last_sync_at',
  lastSyncStatus: 'last_sync_status',
  lastSyncMessage: 'last_sync_message',
  lastError: 'last_error',
  taskCount: 'task_count',
};

const JSON_COLUMNS = new Set(['options', 'columns']);

export async function updateSync(syncId: string, patch: Record<string, unknown>): Promise<SyncRecord> {
  const assignments: string[] = [];
  const values: unknown[] = [syncId];

  for (const [key, value] of Object.entries(patch)) {
    const column = UPDATABLE_COLUMNS[key];
    if (!column) continue;
    values.push(JSON_COLUMNS.has(key) ? JSON.stringify(value) : value);
    assignments.push(`${column} = $${values.length}`);
  }

  if (assignments.length === 0) {
    const current = await getSync(syncId);
    if (!current) throw new Error('That sync no longer exists.');
    return current;
  }

  const row = await queryOne<SyncRecord>(
    `update syncs set ${assignments.join(', ')}, updated_at = now() where id = $1 returning *`,
    values,
  );
  if (!row) throw new Error('That sync no longer exists.');
  return row;
}

export async function deleteSync(syncId: string): Promise<void> {
  await query('delete from syncs where id = $1', [syncId]);
}

/** Syncs whose cadence has come round, oldest first. */
export function listDueSyncs(limit = 50): Promise<SyncRecord[]> {
  return query<SyncRecord>(
    `select * from syncs
     where schedule <> 'manual' and (next_run_at is null or next_run_at <= now())
     order by next_run_at nulls first
     limit $1`,
    [limit],
  );
}

/** Two-way syncs due for a look at whether the sheet was edited by hand. */
export function listSyncsToPoll(limit = 100): Promise<SyncRecord[]> {
  return query<SyncRecord>(
    `select * from syncs
     where direction in ('two_way', 'push')
     order by coalesce(last_sync_at, to_timestamp(0))
     limit $1`,
    [limit],
  );
}

// ---- row snapshots ---------------------------------------------------------

export async function loadSnapshots(syncId: string): Promise<Map<string, Snapshot>> {
  const rows = await query<{ task_id: string; snapshot: Snapshot }>(
    'select task_id, snapshot from row_states where sync_id = $1',
    [syncId],
  );
  return new Map(rows.map((row) => [row.task_id, row.snapshot]));
}

export async function saveSnapshots(syncId: string, snapshots: Map<string, Snapshot>): Promise<void> {
  if (snapshots.size === 0) return;
  const taskIds = [...snapshots.keys()];
  const payloads = taskIds.map((taskId) => JSON.stringify(snapshots.get(taskId)));

  await query(
    `insert into row_states (sync_id, task_id, snapshot)
     select $1, unnest($2::text[]), unnest($3::jsonb[])
     on conflict (sync_id, task_id) do update
       set snapshot = excluded.snapshot, updated_at = now()`,
    [syncId, taskIds, payloads],
  );
}

export async function deleteSnapshots(syncId: string, taskIds: readonly string[]): Promise<void> {
  if (taskIds.length === 0) return;
  await query('delete from row_states where sync_id = $1 and task_id = any($2::text[])', [syncId, taskIds]);
}

// ---- run history -----------------------------------------------------------

export async function startRun(syncId: string, trigger: string): Promise<number> {
  const row = await queryOne<{ id: string }>(
    'insert into sync_runs (sync_id, trigger) values ($1, $2) returning id',
    [syncId, trigger],
  );
  return Number(row?.id ?? 0);
}

export async function finishRun(
  runId: number,
  stats: unknown,
  error: string | null,
): Promise<void> {
  if (!runId) return;
  await query('update sync_runs set finished_at = now(), stats = $2, error = $3 where id = $1', [
    runId,
    JSON.stringify(stats ?? {}),
    error,
  ]);
}

export function recentRuns(syncId: string, limit = 5) {
  return query<{ trigger: string; started_at: Date; finished_at: Date | null; stats: unknown; error: string | null }>(
    'select trigger, started_at, finished_at, stats, error from sync_runs where sync_id = $1 order by started_at desc limit $2',
    [syncId, limit],
  );
}

// ---- webhooks and live events ----------------------------------------------

export interface WebhookRecord {
  sync_id: string;
  clickup_webhook_id: string;
  secret: string;
  endpoint: string;
}

export async function saveWebhook(record: WebhookRecord): Promise<void> {
  await query(
    `insert into webhooks (sync_id, clickup_webhook_id, secret, endpoint)
     values ($1, $2, $3, $4)
     on conflict (sync_id) do update set
       clickup_webhook_id = excluded.clickup_webhook_id,
       secret = excluded.secret,
       endpoint = excluded.endpoint,
       created_at = now()`,
    [record.sync_id, record.clickup_webhook_id, record.secret, record.endpoint],
  );
}

export function getWebhookForSync(syncId: string): Promise<WebhookRecord | null> {
  return queryOne<WebhookRecord>('select * from webhooks where sync_id = $1', [syncId]);
}

export async function deleteWebhookForSync(syncId: string): Promise<void> {
  await query('delete from webhooks where sync_id = $1', [syncId]);
}

export async function enqueueLiveEvent(syncId: string, taskId: string | null, event: string): Promise<void> {
  await query('insert into live_events (sync_id, task_id, event) values ($1, $2, $3)', [syncId, taskId, event]);
}

/**
 * Marks pending events processed and returns the syncs they touched.
 * Claiming before syncing means a burst of events collapses into one run.
 */
export async function claimLiveEventSyncIds(limit = 50): Promise<string[]> {
  const rows = await query<{ sync_id: string }>(
    `with claimed as (
       update live_events
       set processed_at = now()
       where id in (select id from live_events where processed_at is null order by id limit $1)
       returning sync_id
     )
     select distinct sync_id from claimed`,
    [limit],
  );
  return rows.map((row) => row.sync_id);
}

export async function pruneLiveEvents(olderThanHours = 24): Promise<void> {
  await query(
    `delete from live_events where processed_at is not null and processed_at < now() - ($1 || ' hours')::interval`,
    [olderThanHours],
  );
}
