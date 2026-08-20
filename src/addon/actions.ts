import { config } from '../config.js';
import { clickupClientFor, hasBackgroundGrant, loadAccountContext, requireConnection } from '../auth/session.js';
import { backgroundConsentUrl } from '../auth/googleAuth.js';
import { SheetsClient } from '../sheets/client.js';
import {
  createSync,
  deleteSync as deleteSyncRecord,
  DEFAULT_SYNC_OPTIONS,
  getSync,
  listSyncsForSpreadsheet,
  listSyncsInOtherFiles,
  saveConnection,
  setConnectionTeam,
  deleteConnection,
  updateSync,
  type SyncRecord,
} from '../store/repos.js';
import { runSync } from '../sync/engine.js';
import { exportTimeEntries, type RangeKey } from '../sync/timeExport.js';
import { isScheduleKey } from '../sync/schedules.js';
import { encryptSecret } from '../util/crypto.js';
import { AppError, errorMessage } from '../util/errors.js';
import { disableLiveSync, enableLiveSync } from '../webhooks/liveSync.js';
import {
  columnsCard,
  configureSyncCard,
  connectCard,
  errorCard,
  homeCard,
  listPickerCard,
  spacePickerCard,
  syncSettingsCard,
  timeExportCard,
  viewPickerCard,
  workspaceCard,
} from './cards.js';
import {
  actionName,
  checkedWithPrefix,
  formValue,
  isChecked,
  parameter,
  selectedValue,
  spreadsheetId,
  spreadsheetTitle,
  userOAuthToken,
  type AddonEvent,
} from './event.js';
import { notifyAndReplace, renderCard, replaceCard } from './responses.js';

/**
 * Dispatch for every card interaction.
 *
 * Each handler validates, does one thing, and returns the card the user should
 * see next. Errors become an error card rather than a 500, so a mistake never
 * leaves the side panel blank.
 */

export async function handleAddonEvent(event: AddonEvent): Promise<unknown> {
  try {
    return await dispatch(event);
  } catch (err) {
    const message = err instanceof AppError ? err.message : errorMessage(err);
    return replaceCard(errorCard(message));
  }
}

async function dispatch(event: AddonEvent): Promise<unknown> {
  const name = actionName(event);
  switch (name) {
    case 'home':
      return renderCard(await buildHome(event));
    case 'connect':
      return connect(event);
    case 'select_team':
      return selectTeam(event);
    case 'disconnect':
      return disconnect(event);
    case 'pick_space':
      return pickSpace(event);
    case 'pick_source':
      return pickSource(event);
    case 'configure_sync':
      return replaceCard(
        configureSyncCard({
          kind: parameter(event, 'kind'),
          sourceId: parameter(event, 'sourceId'),
          sourceName: parameter(event, 'sourceName'),
          spaceId: parameter(event, 'spaceId'),
        }),
      );
    case 'create_sync':
      return createSyncAction(event);
    case 'run_sync':
      return runSyncAction(event);
    case 'sync_settings':
      return syncSettings(event);
    case 'save_sync':
      return saveSync(event);
    case 'toggle_live':
      return toggleLive(event);
    case 'delete_sync':
      return deleteSyncAction(event);
    case 'columns_form':
      return columnsForm(event);
    case 'save_columns':
      return saveColumns(event);
    case 'time_export_form':
      return replaceCard(timeExportCard(spreadsheetId(event)));
    case 'run_time_export':
      return runTimeExport(event);
    default:
      return renderCard(errorCard(`Unknown action "${name}".`));
  }
}

// ---- home ------------------------------------------------------------------

export async function buildHome(event: AddonEvent) {
  const token = userOAuthToken(event);
  const context = await loadAccountContext(token);
  const fileId = spreadsheetId(event);

  if (!context.connection) {
    return connectCard();
  }
  if (!context.connection.team_id) {
    const client = clickupClientFor(context.connection);
    const teams = await client.getTeams();
    if (teams.length === 1 && teams[0]) {
      await setConnectionTeam(context.account.id, teams[0].id, teams[0].name);
    } else {
      return workspaceCard(teams.map((team) => ({ id: team.id, name: team.name })));
    }
  }

  const [syncs, otherFiles, background] = await Promise.all([
    fileId ? listSyncsForSpreadsheet(context.account.id, fileId) : Promise.resolve<SyncRecord[]>([]),
    fileId ? listSyncsInOtherFiles(context.account.id, fileId) : Promise.resolve<SyncRecord[]>([]),
    hasBackgroundGrant(context.account.id),
  ]);

  return homeCard({
    connected: true,
    clickupUser: context.connection.clickup_username,
    teamName: context.connection.team_name,
    googleEmail: context.account.email,
    backgroundAuthorised: background,
    syncs,
    otherFiles,
    spreadsheetId: fileId,
    timeExportSummary: null,
    backgroundConsentUrl: backgroundConsentUrl(context.account.id),
  });
}

// ---- connection ------------------------------------------------------------

async function connect(event: AddonEvent) {
  const token = formValue(event, 'token').trim();
  if (!token) return replaceCard(connectCard('Paste your ClickUp API token first.'));

  const context = await loadAccountContext(userOAuthToken(event));
  const settings = config();

  const probe = clickupClientFor({
    id: '',
    account_id: context.account.id,
    auth_mode: 'personal',
    encrypted_token: encryptSecret(token, settings.encryptionKey),
    clickup_user_id: null,
    clickup_username: null,
    team_id: null,
    team_name: null,
  });

  let user;
  let teams;
  try {
    user = await probe.getUser();
    teams = await probe.getTeams();
  } catch (err) {
    return replaceCard(connectCard(errorMessage(err)));
  }

  await saveConnection({
    accountId: context.account.id,
    authMode: 'personal',
    encryptedToken: encryptSecret(token, settings.encryptionKey),
    clickupUserId: String(user.id),
    clickupUsername: user.email ?? user.username ?? null,
    teamId: teams.length === 1 ? (teams[0]?.id ?? null) : null,
    teamName: teams.length === 1 ? (teams[0]?.name ?? null) : null,
  });

  return notifyAndReplace('ClickUp connected.', await buildHome(event));
}

async function selectTeam(event: AddonEvent) {
  const context = await loadAccountContext(userOAuthToken(event));
  await setConnectionTeam(context.account.id, parameter(event, 'teamId'), parameter(event, 'teamName'));
  return replaceCard(await buildHome(event));
}

async function disconnect(event: AddonEvent) {
  const context = await loadAccountContext(userOAuthToken(event));
  await deleteConnection(context.account.id);
  return notifyAndReplace('ClickUp disconnected.', connectCard());
}

// ---- pickers ---------------------------------------------------------------

async function pickSpace(event: AddonEvent) {
  const context = await loadAccountContext(userOAuthToken(event));
  const client = clickupClientFor(requireConnection(context));
  const teamId = requireConnection(context).team_id;
  if (!teamId) throw new AppError('Pick a ClickUp workspace first.', 400);

  const spaces = await client.getSpaces(teamId);
  return replaceCard(spacePickerCard(parameter(event, 'kind'), spaces));
}

async function pickSource(event: AddonEvent) {
  const context = await loadAccountContext(userOAuthToken(event));
  const client = clickupClientFor(requireConnection(context));
  const kind = parameter(event, 'kind');
  const spaceId = parameter(event, 'spaceId');
  const spaceName = parameter(event, 'spaceName');

  if (kind === 'view') {
    const views = await client.getSpaceViews(spaceId);
    const usable = views.filter((view) => view.type !== 'conversation' && view.type !== 'doc');
    return replaceCard(viewPickerCard(spaceName, usable, spaceId));
  }

  const [folders, loose] = await Promise.all([client.getFolders(spaceId), client.getFolderlessLists(spaceId)]);
  const groups = [
    { header: 'Lists', lists: loose },
    ...folders.map((folder) => ({ header: folder.name, lists: folder.lists ?? [] })),
  ];
  return replaceCard(listPickerCard(spaceName, groups, spaceId));
}

// ---- syncs -----------------------------------------------------------------

async function createSyncAction(event: AddonEvent) {
  const token = userOAuthToken(event);
  const context = await loadAccountContext(token);
  const connection = requireConnection(context);
  const fileId = spreadsheetId(event);
  if (!fileId) throw new AppError('Open a spreadsheet before creating a sync.', 400);

  const sheets = new SheetsClient(token);
  const kind = parameter(event, 'kind') === 'view' ? 'view' : 'list';
  const sourceId = parameter(event, 'sourceId');
  const sourceName = parameter(event, 'sourceName');

  const requestedTitle = formValue(event, 'sheetTitle').trim() || sourceName;
  const sheetTitle = await sheets.uniqueSheetTitle(fileId, requestedTitle);
  const sheetGid = await sheets.ensureSheet(fileId, sheetTitle);

  const schedule = selectedValue(event, 'schedule', 'manual');
  const sync = await createSync({
    accountId: context.account.id,
    connectionId: connection.id,
    spreadsheetId: fileId,
    spreadsheetName: spreadsheetTitle(event),
    sheetTitle,
    sheetGid,
    kind,
    sourceId,
    sourceName,
    targetListId: kind === 'list' ? sourceId : formValue(event, 'targetListId').trim() || null,
    direction: directionFrom(selectedValue(event, 'direction', 'two_way')),
    schedule: isScheduleKey(schedule) ? schedule : 'manual',
    conflictPolicy: 'clickup',
    options: {
      ...DEFAULT_SYNC_OPTIONS,
      includeClosed: isChecked(event, 'includeClosed'),
      includeSubtasks: isChecked(event, 'includeSubtasks'),
    },
  });

  const outcome = await runSync(sync, 'manual', {
    sheets,
    clickup: clickupClientFor(connection),
    teamId: connection.team_id,
  });

  return notifyAndReplace(`${sourceName}: ${outcome.summary}`, await buildHome(event));
}

async function runSyncAction(event: AddonEvent) {
  const token = userOAuthToken(event);
  const context = await loadAccountContext(token);
  const connection = requireConnection(context);
  const sync = await requireOwnedSync(parameter(event, 'syncId'), context.account.id);

  const outcome = await runSync(sync, 'manual', {
    sheets: new SheetsClient(token),
    clickup: clickupClientFor(connection),
    teamId: connection.team_id,
  });

  return notifyAndReplace(`${sync.source_name}: ${outcome.summary}`, await buildHome(event));
}

async function syncSettings(event: AddonEvent) {
  const context = await loadAccountContext(userOAuthToken(event));
  const sync = await requireOwnedSync(parameter(event, 'syncId'), context.account.id);
  return replaceCard(syncSettingsCard(sync));
}

async function saveSync(event: AddonEvent) {
  const context = await loadAccountContext(userOAuthToken(event));
  const sync = await requireOwnedSync(parameter(event, 'syncId'), context.account.id);
  const schedule = selectedValue(event, 'schedule', sync.schedule);

  await updateSync(sync.id, {
    direction: directionFrom(selectedValue(event, 'direction', sync.direction)),
    schedule: isScheduleKey(schedule) ? schedule : 'manual',
    conflictPolicy: conflictFrom(selectedValue(event, 'conflictPolicy', sync.conflict_policy)),
    options: {
      ...sync.options,
      includeClosed: isChecked(event, 'includeClosed'),
      includeSubtasks: isChecked(event, 'includeSubtasks'),
      createTasksFromNewRows: isChecked(event, 'createTasksFromNewRows'),
      removeDeletedRows: isChecked(event, 'removeDeletedRows'),
    },
  });

  return notifyAndReplace('Settings saved.', await buildHome(event));
}

async function toggleLive(event: AddonEvent) {
  const context = await loadAccountContext(userOAuthToken(event));
  const connection = requireConnection(context);
  const sync = await requireOwnedSync(parameter(event, 'syncId'), context.account.id);
  const client = clickupClientFor(connection);

  if (parameter(event, 'enable') === 'true') {
    if (!connection.team_id) throw new AppError('Pick a ClickUp workspace first.', 400);
    await enableLiveSync(sync, client, connection.team_id);
    return notifyAndReplace('Live sync on.', await buildHome(event));
  }

  await disableLiveSync(sync, client);
  return notifyAndReplace('Live sync off.', await buildHome(event));
}

async function deleteSyncAction(event: AddonEvent) {
  const context = await loadAccountContext(userOAuthToken(event));
  const connection = requireConnection(context);
  const sync = await requireOwnedSync(parameter(event, 'syncId'), context.account.id);

  await disableLiveSync(sync, clickupClientFor(connection)).catch(() => undefined);
  await deleteSyncRecord(sync.id);

  return notifyAndReplace('Sync deleted. The sheet tab is still there.', await buildHome(event));
}

async function columnsForm(event: AddonEvent) {
  const context = await loadAccountContext(userOAuthToken(event));
  const connection = requireConnection(context);
  const sync = await requireOwnedSync(parameter(event, 'syncId'), context.account.id);

  const listId = sync.kind === 'list' ? sync.source_id : sync.target_list_id;
  const fields = listId ? await clickupClientFor(connection).getListFields(listId) : [];
  return replaceCard(columnsCard(sync, fields));
}

async function saveColumns(event: AddonEvent) {
  const token = userOAuthToken(event);
  const context = await loadAccountContext(token);
  const connection = requireConnection(context);
  const sync = await requireOwnedSync(parameter(event, 'syncId'), context.account.id);

  const builtInKeys = checkedWithPrefix(event, 'builtin:');
  // Task ID and name are the spine of the mapping; never let them be dropped.
  for (const required of ['id', 'name']) {
    if (!builtInKeys.includes(required)) builtInKeys.unshift(required);
  }

  const updated = await updateSync(sync.id, {
    options: {
      ...sync.options,
      builtInKeys,
      customFieldIds: checkedWithPrefix(event, 'custom:'),
    },
  });

  const outcome = await runSync(updated, 'manual', {
    sheets: new SheetsClient(token),
    clickup: clickupClientFor(connection),
    teamId: connection.team_id,
  });

  return notifyAndReplace(`Columns updated. ${outcome.summary}`, await buildHome(event));
}

// ---- time export -----------------------------------------------------------

async function runTimeExport(event: AddonEvent) {
  const token = userOAuthToken(event);
  const context = await loadAccountContext(token);
  const connection = requireConnection(context);
  if (!connection.team_id) throw new AppError('Pick a ClickUp workspace first.', 400);

  const fileId = spreadsheetId(event);
  if (!fileId) throw new AppError('Open a spreadsheet before exporting.', 400);

  const sheets = new SheetsClient(token);
  const requested = formValue(event, 'sheetTitle').trim() || 'ClickUp Time';

  const result = await exportTimeEntries({
    clickup: clickupClientFor(connection),
    sheets,
    spreadsheetId: fileId,
    sheetTitle: requested,
    teamId: connection.team_id,
    range: selectedValue(event, 'range', 'last30') as RangeKey,
    assigneeId: isChecked(event, 'onlyMe') ? Number(connection.clickup_user_id) : null,
  });

  return notifyAndReplace(result.message, await buildHome(event));
}

// ---- helpers ---------------------------------------------------------------

async function requireOwnedSync(syncId: string, accountId: string): Promise<SyncRecord> {
  const sync = await getSync(syncId);
  if (!sync) throw new AppError('That sync no longer exists.', 404);
  // Sync ids appear in card parameters, which come back from the client.
  if (sync.account_id !== accountId) throw new AppError('That sync belongs to another account.', 403);
  return sync;
}

function directionFrom(value: string) {
  return value === 'pull' || value === 'push' ? value : 'two_way';
}

function conflictFrom(value: string) {
  return value === 'sheet' || value === 'newest' ? value : 'clickup';
}
