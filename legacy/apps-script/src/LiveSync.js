/**
 * Live sync: ClickUp webhooks landing on this project's web app deployment.
 *
 * ClickUp posts task events to the deployment URL. Apps Script cannot read
 * request headers, so the webhook's HMAC signature is unavailable to us; a
 * high-entropy secret in the query string plays that role instead, and every
 * event is re-fetched from the API before it is trusted.
 *
 * The handler only enqueues. A one-minute trigger drains the queue from
 * inside the spreadsheet's own context, which is where document properties
 * and the sheet itself are reachable.
 */

var LiveSync = (function () {

  var EVENTS = [
    'taskCreated',
    'taskUpdated',
    'taskDeleted',
    'taskStatusUpdated',
    'taskAssigneeUpdated',
    'taskDueDateUpdated',
    'taskTagUpdated',
    'taskMoved',
    'taskCommentPosted',
    'taskPriorityUpdated',
    'taskTimeEstimateUpdated'
  ];

  function userProps() {
    return PropertiesService.getUserProperties();
  }

  function secret() {
    var existing = userProps().getProperty(CONFIG.PROP.WEBHOOK_SECRET);
    if (existing) return existing;
    var fresh = Utilities.getUuid().replace(/-/g, '');
    userProps().setProperty(CONFIG.PROP.WEBHOOK_SECRET, fresh);
    return fresh;
  }

  function deploymentUrl() {
    var url = ScriptApp.getService().getUrl();
    if (!url) {
      throw new Error(
        'Live sync needs a web app deployment. In the Apps Script editor: Deploy → ' +
        'New deployment → Web app, execute as yourself, access "Anyone", then try again.'
      );
    }
    return url;
  }

  function readRegistry() {
    var raw = userProps().getProperty(CONFIG.PROP.WEBHOOKS);
    if (!raw) return {};
    try { return JSON.parse(raw) || {}; } catch (e) { return {}; }
  }

  function writeRegistry(map) {
    userProps().setProperty(CONFIG.PROP.WEBHOOKS, JSON.stringify(map));
  }

  /** Registers (or re-registers) the ClickUp webhook backing one sync. */
  function enable(syncId) {
    var config = SyncConfig.get(syncId);
    if (!config) throw new Error('That sync no longer exists.');

    disable(syncId); // never leave a stale webhook behind

    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var endpoint = deploymentUrl() +
      '?k=' + encodeURIComponent(secret()) +
      '&sync=' + encodeURIComponent(syncId) +
      '&ss=' + encodeURIComponent(ss.getId());

    var payload = { endpoint: endpoint, events: EVENTS };
    if (config.kind === 'list') payload.list_id = config.sourceId;
    else if (config.listId) payload.list_id = config.listId;

    var created = ClickUpClient.createWebhook(Auth.requireTeamId(), payload);
    var webhookId = created.id || (created.webhook && created.webhook.id);

    var registry = readRegistry();
    registry[syncId] = {
      webhookId: webhookId,
      spreadsheetId: ss.getId(),
      endpoint: endpoint,
      createdAt: Date.now()
    };
    writeRegistry(registry);

    SyncConfig.update(syncId, { liveSync: true });
    Triggers.reconcile();
    return { webhookId: webhookId, endpoint: endpoint };
  }

  function disable(syncId) {
    var registry = readRegistry();
    var entry = registry[syncId];
    if (entry && entry.webhookId) {
      try { ClickUpClient.deleteWebhook(entry.webhookId); } catch (e) { /* already gone */ }
    }
    delete registry[syncId];
    writeRegistry(registry);

    if (SyncConfig.get(syncId)) SyncConfig.update(syncId, { liveSync: false });
    Triggers.reconcile();
  }

  function unregisterAll() {
    var registry = readRegistry();
    Object.keys(registry).forEach(function (syncId) {
      try { ClickUpClient.deleteWebhook(registry[syncId].webhookId); } catch (e) { /* ignore */ }
    });
    writeRegistry({});
  }

  function status(syncId) {
    var entry = readRegistry()[syncId];
    if (!entry) return { enabled: false };
    return { enabled: true, webhookId: entry.webhookId, since: entry.createdAt };
  }

  // ---- queue ---------------------------------------------------------------

  function enqueue(event) {
    var props = userProps();
    var raw = props.getProperty('sync.liveQueue');
    var queue = [];
    try { queue = raw ? JSON.parse(raw) : []; } catch (e) { queue = []; }
    queue.push(event);
    // Keep the queue bounded; a full sync catches up anything dropped.
    if (queue.length > 500) queue = queue.slice(queue.length - 500);
    props.setProperty('sync.liveQueue', JSON.stringify(queue));
  }

  function takeQueue() {
    var props = userProps();
    var raw = props.getProperty('sync.liveQueue');
    props.deleteProperty('sync.liveQueue');
    try { return raw ? JSON.parse(raw) : []; } catch (e) { return []; }
  }

  function verify(key) {
    return key && key === userProps().getProperty(CONFIG.PROP.WEBHOOK_SECRET);
  }

  return {
    EVENTS: EVENTS,
    enable: enable,
    disable: disable,
    unregisterAll: unregisterAll,
    status: status,
    enqueue: enqueue,
    takeQueue: takeQueue,
    verify: verify,
    deploymentUrl: deploymentUrl,
    secret: secret
  };
})();

/**
 * Web app endpoint for ClickUp webhooks.
 *
 * Kept to a few milliseconds of work: ClickUp retries and eventually disables
 * endpoints that are slow or fail, so the real sync happens on a trigger.
 */
function doPost(e) {
  try {
    if (!e || !e.parameter || !LiveSync.verify(e.parameter.k)) {
      return ContentService.createTextOutput(JSON.stringify({ ok: false }))
        .setMimeType(ContentService.MimeType.JSON);
    }

    var body = {};
    try { body = JSON.parse(e.postData.contents); } catch (parseErr) { body = {}; }

    LiveSync.enqueue({
      syncId: e.parameter.sync,
      spreadsheetId: e.parameter.ss,
      taskId: body.task_id || '',
      event: body.event || '',
      at: Date.now()
    });

    return ContentService.createTextOutput(JSON.stringify({ ok: true }))
      .setMimeType(ContentService.MimeType.JSON);
  } catch (err) {
    console.error('doPost: ' + err.message);
    return ContentService.createTextOutput(JSON.stringify({ ok: false }))
      .setMimeType(ContentService.MimeType.JSON);
  }
}

/** Health check for the deployment URL. */
function doGet() {
  return ContentService.createTextOutput(JSON.stringify({
    ok: true,
    service: 'sheets-clickup-sync',
    version: CONFIG.VERSION
  })).setMimeType(ContentService.MimeType.JSON);
}

/** Every minute: applies whatever ClickUp told us about. */
function drainLiveQueue() {
  var events = LiveSync.takeQueue();
  if (!events.length) return;

  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var currentId = ss ? ss.getId() : '';

  var bySync = {};
  var forOtherFiles = [];

  var MAX_AGE_MS = 60 * 60 * 1000;
  var now = Date.now();

  events.forEach(function (event) {
    if (now - Number(event.at || 0) > MAX_AGE_MS) return; // a scheduled sync will catch it
    if (event.spreadsheetId && event.spreadsheetId !== currentId) {
      forOtherFiles.push(event);
      return;
    }
    if (!event.syncId) return;
    bySync[event.syncId] = true;
  });

  // Hand back anything meant for a different spreadsheet, so its own
  // trigger can pick it up.
  forOtherFiles.forEach(function (event) { LiveSync.enqueue(event); });

  Object.keys(bySync).forEach(function (syncId) {
    try {
      SyncEngine.run(syncId, { trigger: 'live' });
    } catch (err) {
      console.error('Live sync ' + syncId + ' failed: ' + err.message);
    }
  });
}
