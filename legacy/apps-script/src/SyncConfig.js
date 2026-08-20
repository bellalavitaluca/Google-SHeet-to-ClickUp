/**
 * Persistence for sync definitions.
 *
 * A sync config lives in the document that owns the sheet, so it travels with
 * a copied spreadsheet. A lightweight copy is also mirrored into the user's
 * property store, which is what powers the "Syncs in other files" section of
 * the sidebar — the same list the ClickUp add-on shows.
 */

var SyncConfig = (function () {

  function docProps() {
    return PropertiesService.getDocumentProperties();
  }

  function userProps() {
    return PropertiesService.getUserProperties();
  }

  function readAll() {
    var raw = docProps().getProperty(CONFIG.PROP.SYNCS);
    if (!raw) return [];
    try { return JSON.parse(raw) || []; } catch (e) { return []; }
  }

  function writeAll(configs) {
    docProps().setProperty(CONFIG.PROP.SYNCS, JSON.stringify(configs));
  }

  function get(syncId) {
    return readAll().filter(function (c) { return c.id === syncId; })[0] || null;
  }

  function getBySheet(sheetName) {
    return readAll().filter(function (c) { return c.sheetName === sheetName; })[0] || null;
  }

  function newId() {
    return 'sync_' + Utilities.getUuid().replace(/-/g, '').slice(0, 12);
  }

  /**
   * @param {Object} config Partial config; defaults are filled in here.
   * @return {Object} The stored config.
   */
  function save(config) {
    var configs = readAll();
    var existing = configs.filter(function (c) { return c.id === config.id; })[0];

    var merged = Object.assign({
      id: config.id || newId(),
      kind: 'list',              // 'list' | 'view'
      sourceId: '',              // ClickUp list id or view id
      sourceName: '',
      listId: '',                // list to create new tasks in
      spaceId: '',
      sheetName: '',
      direction: 'two_way',      // 'pull' | 'push' | 'two_way'
      schedule: 'manual',        // key into CONFIG.SCHEDULES
      liveSync: false,
      conflictPolicy: CONFIG.CONFLICT.CLICKUP_WINS,
      includeClosed: true,
      includeSubtasks: false,
      includeArchived: false,
      createTasksFromNewRows: true,
      removeDeletedRows: true,
      builtInKeys: null,
      customFieldIds: null,      // null = every custom field
      columns: [],
      lastSyncAt: null,
      lastSyncStatus: null,      // 'ok' | 'error' | 'partial'
      lastSyncMessage: '',
      lastError: '',
      taskCount: 0,
      resumeCursor: null
    }, existing || {}, config);

    if (existing) {
      configs = configs.map(function (c) { return c.id === merged.id ? merged : c; });
    } else {
      configs.push(merged);
    }
    writeAll(configs);
    registerInUserIndex(merged);
    return merged;
  }

  function update(syncId, patch) {
    var config = get(syncId);
    if (!config) throw new Error('That sync no longer exists.');
    return save(Object.assign({}, config, patch, { id: syncId }));
  }

  function remove(syncId) {
    var config = get(syncId);
    writeAll(readAll().filter(function (c) { return c.id !== syncId; }));
    if (config) unregisterFromUserIndex(syncId);
  }

  // ---- cross-file registry -------------------------------------------------

  function readRegistry() {
    var raw = userProps().getProperty(CONFIG.PROP.REGISTRY);
    if (!raw) return [];
    try { return JSON.parse(raw) || []; } catch (e) { return []; }
  }

  function writeRegistry(entries) {
    // The user property store caps out at 500 KB; keep the index small.
    userProps().setProperty(CONFIG.PROP.REGISTRY, JSON.stringify(entries.slice(0, 200)));
  }

  function registerInUserIndex(config) {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    if (!ss) return;
    var entry = {
      syncId: config.id,
      spreadsheetId: ss.getId(),
      spreadsheetName: ss.getName(),
      url: ss.getUrl(),
      sheetName: config.sheetName,
      sourceName: config.sourceName,
      kind: config.kind,
      direction: config.direction,
      schedule: config.schedule,
      liveSync: !!config.liveSync,
      updatedAt: Date.now()
    };
    var entries = readRegistry().filter(function (e) { return e.syncId !== config.id; });
    entries.unshift(entry);
    writeRegistry(entries);
  }

  function unregisterFromUserIndex(syncId) {
    writeRegistry(readRegistry().filter(function (e) { return e.syncId !== syncId; }));
  }

  /** Registry entries that belong to spreadsheets other than this one. */
  function syncsInOtherFiles() {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var currentId = ss ? ss.getId() : '';
    return readRegistry().filter(function (e) { return e.spreadsheetId !== currentId; });
  }

  return {
    readAll: readAll,
    get: get,
    getBySheet: getBySheet,
    save: save,
    update: update,
    remove: remove,
    newId: newId,
    readRegistry: readRegistry,
    syncsInOtherFiles: syncsInOtherFiles,
    unregisterFromUserIndex: unregisterFromUserIndex
  };
})();
