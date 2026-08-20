/**
 * Installable triggers: scheduled syncs, resuming long syncs, and pushing
 * sheet edits back to ClickUp shortly after they happen.
 *
 * One hourly trigger drives every schedule. The handler decides which syncs
 * are actually due, which keeps the per-user trigger quota out of the way no
 * matter how many syncs a file has.
 */

var Triggers = (function () {

  var SCHEDULE_HANDLER = 'runScheduledSyncs';
  var RESUME_HANDLER = 'resumeSync';
  var EDIT_HANDLER = 'handleEdit';
  var PUSH_HANDLER = 'runPendingEdits';
  var LIVE_HANDLER = 'drainLiveQueue';

  function all() {
    return ScriptApp.getProjectTriggers();
  }

  function findByHandler(handler) {
    return all().filter(function (t) { return t.getHandlerFunction() === handler; });
  }

  function deleteByHandler(handler) {
    findByHandler(handler).forEach(function (t) { ScriptApp.deleteTrigger(t); });
  }

  /** Keeps the hourly scheduler alive only while some sync needs it. */
  function syncScheduleTrigger() {
    var needed = SyncConfig.readAll().some(function (c) { return c.schedule && c.schedule !== 'manual'; });
    var existing = findByHandler(SCHEDULE_HANDLER);

    if (needed && existing.length === 0) {
      ScriptApp.newTrigger(SCHEDULE_HANDLER).timeBased().everyHours(1).create();
    } else if (!needed && existing.length > 0) {
      deleteByHandler(SCHEDULE_HANDLER);
    }
    return needed;
  }

  /** The onEdit trigger only exists while some sync pushes edits back. */
  function syncEditTrigger() {
    var needed = SyncConfig.readAll().some(function (c) {
      return c.direction === 'two_way' || c.direction === 'push';
    });
    var existing = findByHandler(EDIT_HANDLER);

    if (needed && existing.length === 0) {
      ScriptApp.newTrigger(EDIT_HANDLER)
        .forSpreadsheet(SpreadsheetApp.getActiveSpreadsheet())
        .onEdit()
        .create();
    } else if (!needed && existing.length > 0) {
      deleteByHandler(EDIT_HANDLER);
    }
    return needed;
  }

  /** The live-sync drain runs every minute while any sync has it switched on. */
  function syncLiveTrigger() {
    var needed = SyncConfig.readAll().some(function (c) { return c.liveSync; });
    var existing = findByHandler(LIVE_HANDLER);

    if (needed && existing.length === 0) {
      ScriptApp.newTrigger(LIVE_HANDLER).timeBased().everyMinutes(1).create();
    } else if (!needed && existing.length > 0) {
      deleteByHandler(LIVE_HANDLER);
    }
    return needed;
  }

  /** Brings every trigger in line with the current set of sync configs. */
  function reconcile() {
    return {
      scheduled: syncScheduleTrigger(),
      edits: syncEditTrigger(),
      live: syncLiveTrigger()
    };
  }

  /** Queues a continuation for a sync that ran out of execution time. */
  function scheduleResume(syncId) {
    var pending = PropertiesService.getDocumentProperties().getProperty('sync.resume') || '';
    var ids = pending ? pending.split(',') : [];
    if (ids.indexOf(syncId) === -1) ids.push(syncId);
    PropertiesService.getDocumentProperties().setProperty('sync.resume', ids.join(','));

    if (findByHandler(RESUME_HANDLER).length === 0) {
      ScriptApp.newTrigger(RESUME_HANDLER).timeBased().after(60 * 1000).create();
    }
  }

  /** Debounced push of edits made in the sheet. */
  function schedulePush() {
    if (findByHandler(PUSH_HANDLER).length > 0) return;
    ScriptApp.newTrigger(PUSH_HANDLER).timeBased().after(60 * 1000).create();
  }

  function isDue(config, now) {
    if (!config.schedule || config.schedule === 'manual') return false;
    var spec = CONFIG.SCHEDULES[config.schedule];
    if (!spec || !spec.hours) return false;
    if (!config.lastSyncAt) return true;
    return now - Number(config.lastSyncAt) >= spec.hours * 3600 * 1000 - 60 * 1000;
  }

  return {
    SCHEDULE_HANDLER: SCHEDULE_HANDLER,
    RESUME_HANDLER: RESUME_HANDLER,
    EDIT_HANDLER: EDIT_HANDLER,
    PUSH_HANDLER: PUSH_HANDLER,
    LIVE_HANDLER: LIVE_HANDLER,
    reconcile: reconcile,
    findByHandler: findByHandler,
    deleteByHandler: deleteByHandler,
    scheduleResume: scheduleResume,
    schedulePush: schedulePush,
    isDue: isDue
  };
})();

// ---- trigger entry points (must be top-level functions) --------------------

/** Hourly: runs every sync whose cadence has come round. */
function runScheduledSyncs() {
  var now = Date.now();
  SyncConfig.readAll().forEach(function (config) {
    if (!Triggers.isDue(config, now)) return;
    try {
      SyncEngine.run(config.id, { trigger: 'scheduled' });
    } catch (err) {
      console.error('Scheduled sync ' + config.id + ' failed: ' + err.message);
    }
  });
}

/** Continues syncs that hit the Apps Script execution limit. */
function resumeSync() {
  var props = PropertiesService.getDocumentProperties();
  var ids = (props.getProperty('sync.resume') || '').split(',').filter(Boolean);
  props.deleteProperty('sync.resume');
  Triggers.deleteByHandler(Triggers.RESUME_HANDLER);

  ids.forEach(function (syncId) {
    try {
      SyncEngine.run(syncId, { trigger: 'resume' });
    } catch (err) {
      console.error('Resume of ' + syncId + ' failed: ' + err.message);
    }
  });
}

/**
 * onEdit: notes which synced sheets changed and schedules a push.
 *
 * The handler stays deliberately cheap — an onEdit trigger runs on every
 * keystroke-sized change, so the actual API work is deferred by a minute and
 * batched.
 */
function handleEdit(e) {
  if (!e || !e.range) return;
  try {
    var sheetName = e.range.getSheet().getName();
    var config = SyncConfig.getBySheet(sheetName);
    if (!config) return;
    if (config.direction !== 'two_way' && config.direction !== 'push') return;
    if (e.range.getRow() === 1) return; // header edit

    var props = PropertiesService.getDocumentProperties();
    var pending = (props.getProperty(CONFIG.PROP.DIRTY) || '').split(',').filter(Boolean);
    if (pending.indexOf(config.id) === -1) pending.push(config.id);
    props.setProperty(CONFIG.PROP.DIRTY, pending.join(','));
    props.setProperty('sync.lastEdit.' + config.id, String(Date.now()));

    Triggers.schedulePush();
  } catch (err) {
    console.error('handleEdit: ' + err.message);
  }
}

/** Runs a minute after the last edit, pushing whatever changed. */
function runPendingEdits() {
  var props = PropertiesService.getDocumentProperties();
  var ids = (props.getProperty(CONFIG.PROP.DIRTY) || '').split(',').filter(Boolean);
  props.deleteProperty(CONFIG.PROP.DIRTY);
  Triggers.deleteByHandler(Triggers.PUSH_HANDLER);

  ids.forEach(function (syncId) {
    try {
      SyncEngine.run(syncId, { trigger: 'edit' });
    } catch (err) {
      console.error('Edit push for ' + syncId + ' failed: ' + err.message);
    }
  });
}
