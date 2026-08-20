/**
 * Thin HTTP client for the ClickUp v2 API.
 *
 * Handles the three things that otherwise bite every Apps Script integration:
 * the 100 req/min rate limit, transient 5xx responses, and ClickUp's habit of
 * returning a 200 with an `err` body.
 */

var ClickUpClient = (function () {

  var callTimestamps = [];

  /** Blocks until making another request stays inside the rate limit. */
  function throttle() {
    var now = Date.now();
    callTimestamps = callTimestamps.filter(function (t) { return now - t < 60000; });
    if (callTimestamps.length >= CONFIG.RATE_LIMIT_PER_MINUTE) {
      var waitMs = 60000 - (now - callTimestamps[0]) + 250;
      Utilities.sleep(waitMs);
      return throttle();
    }
    callTimestamps.push(Date.now());
  }

  function callWithToken(token, method, path, options) {
    options = options || {};
    var url = CONFIG.API_BASE + path;
    if (options.query) {
      var qs = buildQuery(options.query);
      if (qs) url += (url.indexOf('?') === -1 ? '?' : '&') + qs;
    }

    var params = {
      method: method,
      headers: { Authorization: token, Accept: 'application/json' },
      muteHttpExceptions: true
    };
    if (options.payload !== undefined) {
      params.contentType = 'application/json';
      params.payload = JSON.stringify(options.payload);
    }

    var attempts = 0;
    var maxAttempts = 4;
    while (true) {
      attempts++;
      throttle();

      var response = UrlFetchApp.fetch(url, params);
      var code = response.getResponseCode();
      var body = response.getContentText();

      if (code === 429 || (code >= 500 && code < 600)) {
        if (attempts >= maxAttempts) {
          throw new Error('ClickUp ' + code + ' after ' + attempts + ' attempts: ' + truncate(body));
        }
        Utilities.sleep(Math.pow(2, attempts) * 1000);
        continue;
      }

      var parsed = null;
      try { parsed = body ? JSON.parse(body) : {}; } catch (e) { parsed = null; }

      if (code === 401) throw new Error('ClickUp rejected the API token. Reconnect in the sidebar.');
      if (code === 403) throw new Error('That ClickUp token has no access to this resource.');
      if (code >= 400 || (parsed && parsed.err)) {
        var msg = (parsed && (parsed.err || parsed.error)) || truncate(body);
        throw new Error('ClickUp ' + code + ': ' + msg);
      }
      return parsed || {};
    }
  }

  function call(method, path, options) {
    var token = Auth.getToken();
    if (!token) throw new Error('Connect your ClickUp account first.');
    return callWithToken(token, method, path, options);
  }

  function buildQuery(query) {
    var parts = [];
    Object.keys(query).forEach(function (key) {
      var value = query[key];
      if (value === undefined || value === null || value === '') return;
      if (Array.isArray(value)) {
        value.forEach(function (v) {
          parts.push(encodeURIComponent(key) + '=' + encodeURIComponent(v));
        });
      } else {
        parts.push(encodeURIComponent(key) + '=' + encodeURIComponent(value));
      }
    });
    return parts.join('&');
  }

  function truncate(text) {
    text = String(text || '');
    return text.length > 300 ? text.slice(0, 300) + '…' : text;
  }

  // ---- Workspace tree ------------------------------------------------------

  function getTeams() {
    return call('get', '/team').teams || [];
  }

  function getSpaces(teamId) {
    return call('get', '/team/' + teamId + '/space', { query: { archived: false } }).spaces || [];
  }

  function getFolders(spaceId) {
    return call('get', '/space/' + spaceId + '/folder', { query: { archived: false } }).folders || [];
  }

  function getFolderlessLists(spaceId) {
    return call('get', '/space/' + spaceId + '/list', { query: { archived: false } }).lists || [];
  }

  function getList(listId) {
    return call('get', '/list/' + listId);
  }

  function getListFields(listId) {
    return call('get', '/list/' + listId + '/field').fields || [];
  }

  function getListViews(listId) {
    var res = call('get', '/list/' + listId + '/view');
    return (res.views || []).concat(requiredViews(res.required_views));
  }

  function getSpaceViews(spaceId) {
    var res = call('get', '/space/' + spaceId + '/view');
    return (res.views || []).concat(requiredViews(res.required_views));
  }

  function requiredViews(required) {
    if (!required) return [];
    return Object.keys(required)
      .map(function (key) { return required[key]; })
      .filter(function (view) { return view && view.id; });
  }

  // ---- Tasks ---------------------------------------------------------------

  /**
   * Pages through every task in a list.
   * @param {function(Array<Object>, number):boolean} onPage Return false to stop.
   */
  function eachListTaskPage(listId, opts, onPage) {
    opts = opts || {};
    var page = opts.startPage || 0;
    while (true) {
      var res = call('get', '/list/' + listId + '/task', {
        query: {
          page: page,
          archived: !!opts.includeArchived,
          include_closed: opts.includeClosed !== false,
          subtasks: !!opts.includeSubtasks,
          order_by: 'created',
          reverse: true
        }
      });
      var tasks = res.tasks || [];
      if (onPage(tasks, page) === false) return;
      if (res.last_page || tasks.length === 0) return;
      page++;
    }
  }

  /** Same, for a saved ClickUp view. */
  function eachViewTaskPage(viewId, opts, onPage) {
    opts = opts || {};
    var page = opts.startPage || 0;
    while (true) {
      var res = call('get', '/view/' + viewId + '/task', { query: { page: page } });
      var tasks = res.tasks || [];
      if (onPage(tasks, page) === false) return;
      if (res.last_page || tasks.length === 0) return;
      page++;
    }
  }

  function getTask(taskId) {
    return call('get', '/task/' + taskId, { query: { include_subtasks: false } });
  }

  function createTask(listId, payload) {
    return call('post', '/list/' + listId + '/task', { payload: payload });
  }

  function updateTask(taskId, payload) {
    return call('put', '/task/' + taskId, { payload: payload });
  }

  function setCustomField(taskId, fieldId, body) {
    return call('post', '/task/' + taskId + '/field/' + fieldId, { payload: body });
  }

  function addTag(taskId, tagName) {
    return call('post', '/task/' + taskId + '/tag/' + encodeURIComponent(tagName));
  }

  function removeTag(taskId, tagName) {
    return call('delete', '/task/' + taskId + '/tag/' + encodeURIComponent(tagName));
  }

  function getLatestComment(taskId) {
    var comments = call('get', '/task/' + taskId + '/comment').comments || [];
    return comments.length ? comments[0] : null;
  }

  function getMembers(teamId) {
    var teams = call('get', '/team').teams || [];
    var team = teams.filter(function (t) { return String(t.id) === String(teamId); })[0];
    return (team && team.members ? team.members : []).map(function (m) { return m.user; });
  }

  // ---- Time tracking -------------------------------------------------------

  function getTimeEntries(teamId, startMs, endMs, extra) {
    var query = { start_date: startMs, end_date: endMs, include_task_tags: true, include_location_names: true };
    Object.keys(extra || {}).forEach(function (k) { query[k] = extra[k]; });
    return call('get', '/team/' + teamId + '/time_entries', { query: query }).data || [];
  }

  // ---- Webhooks ------------------------------------------------------------

  function createWebhook(teamId, payload) {
    return call('post', '/team/' + teamId + '/webhook', { payload: payload });
  }

  function deleteWebhook(webhookId) {
    return call('delete', '/webhook/' + webhookId);
  }

  function listWebhooks(teamId) {
    return call('get', '/team/' + teamId + '/webhook').webhooks || [];
  }

  return {
    call: call,
    callWithToken: callWithToken,
    getTeams: getTeams,
    getSpaces: getSpaces,
    getFolders: getFolders,
    getFolderlessLists: getFolderlessLists,
    getList: getList,
    getListFields: getListFields,
    getListViews: getListViews,
    getSpaceViews: getSpaceViews,
    eachListTaskPage: eachListTaskPage,
    eachViewTaskPage: eachViewTaskPage,
    getTask: getTask,
    createTask: createTask,
    updateTask: updateTask,
    setCustomField: setCustomField,
    addTag: addTag,
    removeTag: removeTag,
    getLatestComment: getLatestComment,
    getMembers: getMembers,
    getTimeEntries: getTimeEntries,
    createWebhook: createWebhook,
    deleteWebhook: deleteWebhook,
    listWebhooks: listWebhooks
  };
})();
