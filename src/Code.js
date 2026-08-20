/**
 * Menu, sidebar, and the API surface the sidebar calls through
 * google.script.run.
 *
 * Everything here is thin: validate, delegate, return something the UI can
 * render. The real work lives in SyncEngine, LiveSync and TimeExport.
 */

function onOpen(e) {
  SpreadsheetApp.getUi()
    .createMenu('ClickUp Sync')
    .addItem('Open sidebar', 'showSidebar')
    .addSeparator()
    .addItem('Sync everything now', 'syncAllNow')
    .addItem('Export time tracked', 'showSidebar')
    .addSeparator()
    .addItem('About', 'showAbout')
    .addToUi();
}

function onInstall(e) {
  onOpen(e);
}

function showSidebar() {
  var html = HtmlService.createTemplateFromFile('Sidebar')
    .evaluate()
    .setTitle('ClickUp Sync');
  SpreadsheetApp.getUi().showSidebar(html);
}

function showAbout() {
  SpreadsheetApp.getUi().alert(
    'Sheets ↔ ClickUp Sync',
    'Version ' + CONFIG.VERSION + '\nMade by ' + CONFIG.VENDOR + '\n\n' +
    'Two-way sync between ClickUp lists or views and this spreadsheet.',
    SpreadsheetApp.getUi().ButtonSet.OK
  );
}

/** Lets the sidebar template pull in the CSS and JS partials. */
function include(filename) {
  return HtmlService.createHtmlOutputFromFile(filename).getContent();
}

// ---- state -----------------------------------------------------------------

/** One call that gives the sidebar everything it renders. */
function getSidebarState() {
  var connected = Auth.isConnected();
  var account = connected ? Auth.getAccount() : null;
  var team = connected ? Auth.getTeam() : null;

  var teams = [];
  if (connected && !team) {
    try { teams = ClickUpClient.getTeams(); } catch (e) { teams = []; }
  }

  var syncs = SyncConfig.readAll().map(function (config) {
    return {
      id: config.id,
      kind: config.kind,
      sourceName: config.sourceName,
      sheetName: config.sheetName,
      direction: config.direction,
      schedule: config.schedule,
      scheduleLabel: (CONFIG.SCHEDULES[config.schedule] || {}).label || 'Manual',
      liveSync: !!config.liveSync,
      conflictPolicy: config.conflictPolicy,
      includeClosed: config.includeClosed,
      includeSubtasks: config.includeSubtasks,
      createTasksFromNewRows: config.createTasksFromNewRows,
      removeDeletedRows: config.removeDeletedRows,
      lastSyncAt: config.lastSyncAt,
      lastSyncStatus: config.lastSyncStatus,
      lastSyncMessage: config.lastSyncMessage,
      lastError: config.lastError,
      taskCount: config.taskCount
    };
  });

  var deploymentUrl = '';
  try { deploymentUrl = ScriptApp.getService().getUrl() || ''; } catch (e) { deploymentUrl = ''; }

  return {
    version: CONFIG.VERSION,
    vendor: CONFIG.VENDOR,
    connected: connected,
    account: account,
    team: team,
    teams: teams,
    syncs: syncs,
    otherFiles: SyncConfig.syncsInOtherFiles(),
    timeExport: TimeExport.settings(),
    schedules: CONFIG.SCHEDULES,
    liveSyncReady: !!deploymentUrl,
    deploymentUrl: deploymentUrl,
    activeSheetName: SpreadsheetApp.getActiveSheet().getName()
  };
}

// ---- connection ------------------------------------------------------------

function connectClickUp(token) {
  var result = Auth.connect(token);
  return {
    account: Auth.getAccount(),
    team: Auth.getTeam(),
    teams: result.teams.map(function (t) { return { id: t.id, name: t.name }; })
  };
}

function selectTeam(teamId, teamName) {
  Auth.setTeam(teamId, teamName);
  return Auth.getTeam();
}

function disconnectClickUp() {
  Auth.disconnect();
  return { ok: true };
}

// ---- browsing --------------------------------------------------------------

/** Spaces, folders and lists for the workspace picker. */
function browseSpaces() {
  return ClickUpClient.getSpaces(Auth.requireTeamId()).map(function (space) {
    return { id: space.id, name: space.name };
  });
}

function browseSpace(spaceId) {
  var folders = ClickUpClient.getFolders(spaceId).map(function (folder) {
    return {
      id: folder.id,
      name: folder.name,
      lists: (folder.lists || []).map(function (list) {
        return { id: list.id, name: list.name, taskCount: list.task_count };
      })
    };
  });

  var loose = ClickUpClient.getFolderlessLists(spaceId).map(function (list) {
    return { id: list.id, name: list.name, taskCount: list.task_count };
  });

  return { folders: folders, lists: loose };
}

function browseListViews(listId) {
  return ClickUpClient.getListViews(listId)
    .filter(function (view) { return view.type !== 'conversation' && view.type !== 'doc'; })
    .map(function (view) { return { id: view.id, name: view.name, type: view.type }; });
}

function browseSpaceViews(spaceId) {
  return ClickUpClient.getSpaceViews(spaceId)
    .filter(function (view) { return view.type !== 'conversation' && view.type !== 'doc'; })
    .map(function (view) { return { id: view.id, name: view.name, type: view.type }; });
}

// ---- creating and running syncs -------------------------------------------

/**
 * @param {Object} options {kind, sourceId, sourceName, listId, sheetName,
 *   direction, schedule, includeClosed, includeSubtasks}
 */
function createSync(options) {
  if (!options || !options.sourceId) throw new Error('Pick a list or view first.');

  var baseName = options.sheetName || options.sourceName || 'ClickUp';
  var sheetName = SheetIO.uniqueSheetName(baseName);
  SheetIO.getOrCreateSheet(sheetName);

  var config = SyncConfig.save({
    kind: options.kind || 'list',
    sourceId: String(options.sourceId),
    sourceName: options.sourceName || '',
    listId: String(options.listId || (options.kind === 'list' ? options.sourceId : '')),
    spaceId: String(options.spaceId || ''),
    sheetName: sheetName,
    direction: options.direction || 'two_way',
    schedule: options.schedule || 'manual',
    includeClosed: options.includeClosed !== false,
    includeSubtasks: !!options.includeSubtasks,
    conflictPolicy: options.conflictPolicy || CONFIG.CONFLICT.CLICKUP_WINS
  });

  Triggers.reconcile();
  var result = SyncEngine.run(config.id, { trigger: 'manual' });
  activateSheet(sheetName);
  return { config: SyncConfig.get(config.id), result: result };
}

function runSyncNow(syncId) {
  return SyncEngine.run(syncId, { trigger: 'manual' });
}

function syncAllNow() {
  var results = SyncConfig.readAll().map(function (config) {
    try {
      return { syncId: config.id, ok: true, result: SyncEngine.run(config.id, { trigger: 'manual' }) };
    } catch (err) {
      return { syncId: config.id, ok: false, error: err.message };
    }
  });
  return results;
}

function updateSyncSettings(syncId, patch) {
  var allowed = [
    'direction', 'schedule', 'conflictPolicy', 'includeClosed', 'includeSubtasks',
    'includeArchived', 'createTasksFromNewRows', 'removeDeletedRows',
    'builtInKeys', 'customFieldIds'
  ];
  var clean = {};
  Object.keys(patch || {}).forEach(function (key) {
    if (allowed.indexOf(key) !== -1) clean[key] = patch[key];
  });

  var config = SyncConfig.update(syncId, clean);
  Triggers.reconcile();
  return config;
}

function deleteSync(syncId, alsoDeleteSheet) {
  var config = SyncConfig.get(syncId);
  if (!config) return { ok: true };

  try { LiveSync.disable(syncId); } catch (e) { /* webhook may already be gone */ }
  SyncConfig.remove(syncId);

  if (alsoDeleteSheet) {
    var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(config.sheetName);
    if (sheet && SpreadsheetApp.getActiveSpreadsheet().getSheets().length > 1) {
      SpreadsheetApp.getActiveSpreadsheet().deleteSheet(sheet);
    }
  }

  Triggers.reconcile();
  return { ok: true };
}

function setLiveSync(syncId, enabled) {
  if (enabled) return LiveSync.enable(syncId);
  LiveSync.disable(syncId);
  return { enabled: false };
}

function activateSheet(sheetName) {
  var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(sheetName);
  if (sheet) SpreadsheetApp.getActiveSpreadsheet().setActiveSheet(sheet);
  return { ok: !!sheet };
}

/** Column picker payload: which built-ins and custom fields a sync can show. */
function getSyncColumns(syncId) {
  var config = SyncConfig.get(syncId);
  if (!config) throw new Error('That sync no longer exists.');

  var listId = config.kind === 'list' ? config.sourceId : config.listId;
  var customFields = listId ? ClickUpClient.getListFields(listId) : [];
  var chosenBuiltIns = config.builtInKeys || Schema.defaultBuiltInKeys(config.kind);

  return {
    builtIns: Schema.BUILT_INS.map(function (col) {
      return {
        key: col.key,
        label: col.label,
        readOnly: col.readOnly,
        selected: chosenBuiltIns.indexOf(col.key) !== -1,
        required: col.key === 'id' || col.key === 'name'
      };
    }),
    customFields: customFields.map(function (field) {
      return {
        id: field.id,
        name: field.name,
        type: field.type,
        readOnly: READ_ONLY_CF_TYPES.indexOf(field.type) !== -1,
        selected: !config.customFieldIds || config.customFieldIds.indexOf(field.id) !== -1
      };
    })
  };
}

// ---- time export -----------------------------------------------------------

function runTimeExportNow(options) {
  return TimeExport.run(options || {});
}

function saveTimeExportSettings(patch) {
  return TimeExport.saveSettings(patch || {});
}

// ---- diagnostics -----------------------------------------------------------

/** Surfaces trigger and webhook health for the sidebar's status rows. */
function getHealth() {
  var triggers = ScriptApp.getProjectTriggers().map(function (t) {
    return t.getHandlerFunction();
  });

  var configs = SyncConfig.readAll();
  var wantsSchedule = configs.some(function (c) { return c.schedule !== 'manual'; });
  var wantsTwoWay = configs.some(function (c) { return c.direction === 'two_way' || c.direction === 'push'; });
  var wantsLive = configs.some(function (c) { return c.liveSync; });

  var deploymentUrl = '';
  try { deploymentUrl = ScriptApp.getService().getUrl() || ''; } catch (e) { deploymentUrl = ''; }

  return {
    scheduled: {
      wanted: wantsSchedule,
      ok: !wantsSchedule || triggers.indexOf(Triggers.SCHEDULE_HANDLER) !== -1
    },
    twoWay: {
      wanted: wantsTwoWay,
      ok: !wantsTwoWay || triggers.indexOf(Triggers.EDIT_HANDLER) !== -1
    },
    live: {
      wanted: wantsLive,
      ok: !wantsLive || (!!deploymentUrl && triggers.indexOf(Triggers.LIVE_HANDLER) !== -1),
      deploymentUrl: deploymentUrl
    },
    timeExport: {
      wanted: TimeExport.settings().schedule !== 'off',
      ok: TimeExport.settings().schedule === 'off' || triggers.indexOf(TimeExport.HANDLER) !== -1
    }
  };
}

/** Re-creates any trigger that went missing. */
function repairTriggers() {
  Triggers.reconcile();
  TimeExport.saveSettings({});
  return getHealth();
}
