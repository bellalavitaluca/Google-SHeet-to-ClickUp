/**
 * The sync itself: pull ClickUp into the sheet, push sheet edits back.
 *
 * One pass does both directions. Row order in the sheet is preserved — tasks
 * keep the row they were on, new ones are appended — so formulas and notes
 * next to the synced range stay meaningful between runs.
 */

var SyncEngine = (function () {

  /**
   * @param {string} syncId
   * @param {{trigger?:string, taskIds?:Array<string>}=} opts
   * @return {Object} A result summary for the sidebar.
   */
  function run(syncId, opts) {
    opts = opts || {};
    var lock = LockService.getDocumentLock();
    if (!lock.tryLock(CONFIG.LOCK_TIMEOUT_MS)) {
      throw new Error('Another sync is already running on this file. Try again in a moment.');
    }
    try {
      return execute(syncId, opts, Date.now());
    } catch (err) {
      SyncConfig.update(syncId, {
        lastSyncAt: Date.now(),
        lastSyncStatus: 'error',
        lastError: String(err && err.message ? err.message : err)
      });
      throw err;
    } finally {
      lock.releaseLock();
    }
  }

  function execute(syncId, opts, startedAt) {
    var config = SyncConfig.get(syncId);
    if (!config) throw new Error('That sync no longer exists in this file.');

    var ctx = buildContext(config);
    var columns = ctx.columns;
    var keyIndex = Schema.indexByKey(columns);
    var idIndex = keyIndex['id'];

    var sheet = SheetIO.getOrCreateSheet(config.sheetName);
    // Read first: readGrid matches data to the header that is on the sheet
    // right now. Rewriting the header before reading would leave the values
    // sitting under the wrong columns whenever the column set changed.
    var grid = SheetIO.readGrid(sheet, columns);
    SheetIO.writeHeader(sheet, columns);

    var stats = {
      pulled: 0, updated: 0, pushed: 0, created: 0,
      removed: 0, conflicts: 0, skipped: 0, warnings: []
    };

    // --- what ClickUp has right now -----------------------------------------
    var remoteTasks = fetchTasks(config, ctx, startedAt, stats);
    var remoteById = {};
    remoteTasks.forEach(function (task) { remoteById[task.id] = task; });

    var comments = ctx.wantsComments ? fetchLatestComments(remoteTasks, startedAt, stats) : {};

    var remoteRows = {};
    remoteTasks.forEach(function (task) {
      var values = columns.map(function (col) {
        return FieldCodec.encode(col, task, { latestComment: comments[task.id] });
      });
      remoteRows[task.id] = { values: values, snapshot: RowState.snapshot(columns, values) };
    });

    // --- reconcile row by row -----------------------------------------------
    var writableKeys = effectiveWritableKeys(config, columns);
    var policy = config.direction === 'push' ? CONFIG.CONFLICT.SHEET_WINS : config.conflictPolicy;
    var sheetEditedAt = lastEditTime(syncId);

    var output = [];
    var pushOps = [];
    var creations = [];
    var conflictCells = [];
    var seen = {};

    grid.rows.forEach(function (row) {
      var taskId = String(row.values[idIndex] || '').trim();

      if (!taskId) {
        if (row.blank) return;
        if (config.direction !== 'pull' && config.createTasksFromNewRows) {
          creations.push(row);
        } else {
          output.push({ values: row.values, state: row.state || {} });
          stats.skipped++;
        }
        return;
      }

      var remote = remoteRows[taskId];
      if (!remote) {
        // The task is gone from ClickUp (deleted, moved, or filtered out).
        if (config.removeDeletedRows) { stats.removed++; return; }
        output.push({ values: row.values, state: row.state || {} });
        return;
      }

      seen[taskId] = true;
      var task = remoteById[taskId];
      var sheetSnapshot = RowState.snapshot(columns, row.values);

      var decision = RowState.plan({
        base: row.state,
        sheet: sheetSnapshot,
        remote: remote.snapshot,
        writableKeys: writableKeys,
        policy: policy,
        remoteUpdatedMs: Number(task.date_updated || 0),
        sheetUpdatedMs: sheetEditedAt
      });

      var values = row.values.slice();
      decision.pull.forEach(function (key) {
        var i = keyIndex[key];
        if (i !== undefined) values[i] = remote.values[i];
      });

      if (decision.push.length && config.direction !== 'pull') {
        pushOps.push({ task: task, keys: decision.push, values: values, outputIndex: output.length });
      } else if (decision.push.length) {
        stats.skipped += decision.push.length;
      }

      if (decision.pull.length) stats.updated++;

      decision.conflicts.forEach(function (key) {
        var i = keyIndex[key];
        if (i !== undefined) {
          conflictCells.push({ outputIndex: output.length, columnIndex: i + 1 });
          stats.conflicts++;
        }
      });

      output.push({ values: values, state: RowState.snapshot(columns, values) });
    });

    // Tasks that are in ClickUp but not yet in the sheet.
    remoteTasks.forEach(function (task) {
      if (seen[task.id]) return;
      var remote = remoteRows[task.id];
      output.push({ values: remote.values, state: remote.snapshot });
      stats.pulled++;
    });

    // --- write back to ClickUp ----------------------------------------------
    if (config.direction !== 'pull') {
      pushOps.forEach(function (op) {
        if (overBudget(startedAt)) { stats.skipped++; return; }
        try {
          var applied = applyPush(op.task, columns, keyIndex, op.values, op.keys, ctx);
          stats.pushed += applied.count;
          applied.warnings.forEach(function (w) { pushWarning(stats, w); });
        } catch (err) {
          pushWarning(stats, 'Row for task ' + op.task.id + ': ' + err.message);
        }
      });

      creations.forEach(function (row) {
        if (overBudget(startedAt)) {
          output.push({ values: row.values, state: row.state || {} });
          stats.skipped++;
          return;
        }
        try {
          var created = createTask(config, columns, keyIndex, row.values, ctx);
          var values = columns.map(function (col) { return FieldCodec.encode(col, created, {}); });
          output.push({ values: values, state: RowState.snapshot(columns, values) });
          stats.created++;
        } catch (err) {
          pushWarning(stats, 'New row could not be created in ClickUp: ' + err.message);
          output.push({ values: row.values, state: row.state || {} });
        }
      });
    }

    // --- write the sheet -----------------------------------------------------
    SheetIO.clearConflictFlags(sheet, columns);
    SheetIO.writeGrid(sheet, columns, output);
    SheetIO.applyFormatting(sheet, columns, { statuses: ctx.statuses });
    SheetIO.flagConflicts(sheet, columns, conflictCells.map(function (cell) {
      return { rowIndex: cell.outputIndex + 2, columnIndex: cell.columnIndex };
    }));

    var partial = overBudget(startedAt);
    var saved = SyncConfig.update(syncId, {
      columns: columns,
      lastSyncAt: Date.now(),
      lastSyncStatus: partial ? 'partial' : (stats.warnings.length ? 'partial' : 'ok'),
      lastSyncMessage: summarize(stats),
      lastError: stats.warnings.length ? stats.warnings[0] : '',
      taskCount: output.length
    });

    if (partial) Triggers.scheduleResume(syncId);

    return {
      syncId: syncId,
      sheetName: saved.sheetName,
      durationMs: Date.now() - startedAt,
      partial: partial,
      stats: stats,
      summary: summarize(stats)
    };
  }

  // ---- context -------------------------------------------------------------

  /** Everything a sync needs that comes from ClickUp's metadata, fetched once. */
  function buildContext(config) {
    var listId = config.kind === 'list' ? config.sourceId : config.listId;
    var list = listId ? ClickUpClient.getList(listId) : null;
    var customFields = listId ? ClickUpClient.getListFields(listId) : [];
    var statuses = (list && list.statuses) || [];
    var members = ClickUpClient.getMembers(Auth.requireTeamId());

    var builtInKeys = config.builtInKeys || Schema.defaultBuiltInKeys(config.kind);
    var columns = Schema.build(builtInKeys, customFields, config.customFieldIds);

    return {
      list: list,
      listId: listId,
      statuses: statuses,
      members: members,
      customFields: customFields,
      columns: columns,
      wantsComments: builtInKeys.indexOf('latest_comment') !== -1
    };
  }

  function effectiveWritableKeys(config, columns) {
    if (config.direction === 'pull') return [];
    return Schema.writableColumns(columns).map(function (col) { return col.key; });
  }

  // ---- fetching ------------------------------------------------------------

  function fetchTasks(config, ctx, startedAt, stats) {
    var tasks = [];
    var onPage = function (page) {
      tasks = tasks.concat(page);
      if (overBudget(startedAt)) {
        pushWarning(stats, 'Stopped after ' + tasks.length + ' tasks to stay inside the Apps Script time limit; the rest resume shortly.');
        return false;
      }
      return true;
    };

    if (config.kind === 'view') {
      ClickUpClient.eachViewTaskPage(config.sourceId, {}, onPage);
    } else {
      ClickUpClient.eachListTaskPage(config.sourceId, {
        includeClosed: config.includeClosed,
        includeSubtasks: config.includeSubtasks,
        includeArchived: config.includeArchived
      }, onPage);
    }
    return tasks;
  }

  /**
   * The latest comment costs one request per task, so it is capped. Anything
   * beyond the cap is left blank rather than silently burning the rate limit.
   */
  function fetchLatestComments(tasks, startedAt, stats) {
    var MAX = 250;
    var out = {};
    for (var i = 0; i < tasks.length; i++) {
      if (i >= MAX || overBudget(startedAt)) {
        pushWarning(stats, 'Latest Comment filled for the first ' + i + ' tasks only (one API call each).');
        break;
      }
      try {
        var comment = ClickUpClient.getLatestComment(tasks[i].id);
        out[tasks[i].id] = comment ? comment.comment_text : '';
      } catch (e) {
        out[tasks[i].id] = '';
      }
    }
    return out;
  }

  // ---- pushing -------------------------------------------------------------

  function applyPush(task, columns, keyIndex, values, keys, ctx) {
    var patch = {};
    var customOps = [];
    var assigneeIds = null;
    var tagNames = null;
    var warnings = [];

    keys.forEach(function (key) {
      var i = keyIndex[key];
      if (i === undefined) return;
      var column = columns[i];

      var op = FieldCodec.decode(column, values[i], {
        statuses: ctx.statuses,
        members: ctx.members,
        currentUserIds: currentCustomUserIds(task, column),
        currentTaskIds: currentCustomTaskIds(task, column)
      });

      if (!op) {
        warnings.push('"' + column.label + '" on task ' + task.id + ' could not be written back to ClickUp.');
        return;
      }
      if (op.type === 'task') Object.assign(patch, op.patch);
      else if (op.type === 'custom') customOps.push(op);
      else if (op.type === 'assignees') assigneeIds = op.ids;
      else if (op.type === 'tags') tagNames = op.names;
    });

    var count = 0;

    if (assigneeIds) {
      var current = (task.assignees || []).map(function (u) { return Number(u.id); });
      var add = assigneeIds.filter(function (id) { return current.indexOf(id) === -1; });
      var rem = current.filter(function (id) { return assigneeIds.indexOf(id) === -1; });
      if (add.length || rem.length) patch.assignees = { add: add, rem: rem };
    }

    if (Object.keys(patch).length) {
      ClickUpClient.updateTask(task.id, patch);
      count += Object.keys(patch).length;
    }

    customOps.forEach(function (op) {
      ClickUpClient.setCustomField(task.id, op.fieldId, op.body);
      count++;
    });

    if (tagNames) {
      var currentTags = (task.tags || []).map(function (t) { return t.name; });
      currentTags.filter(function (t) { return tagNames.indexOf(t) === -1; })
        .forEach(function (t) { ClickUpClient.removeTag(task.id, t); count++; });
      tagNames.filter(function (t) { return currentTags.indexOf(t) === -1; })
        .forEach(function (t) { ClickUpClient.addTag(task.id, t); count++; });
    }

    return { count: count, warnings: warnings };
  }

  function currentCustomUserIds(task, column) {
    if (column.kind !== 'custom' || column.fieldType !== 'users') return [];
    var field = (task.custom_fields || []).filter(function (f) { return f.id === column.fieldId; })[0];
    var value = field && field.value;
    if (!Array.isArray(value)) return [];
    return value.map(function (u) { return Number(u.id); });
  }

  function currentCustomTaskIds(task, column) {
    if (column.kind !== 'custom' || column.fieldType !== 'tasks') return [];
    var field = (task.custom_fields || []).filter(function (f) { return f.id === column.fieldId; })[0];
    var value = field && field.value;
    if (!Array.isArray(value)) return [];
    return value.map(function (t) { return t && t.id ? t.id : String(t); });
  }

  /** Creates a ClickUp task from a sheet row that has no Task ID yet. */
  function createTask(config, columns, keyIndex, values, ctx) {
    var listId = config.kind === 'list' ? config.sourceId : config.listId;
    if (!listId) throw new Error('This view sync has no target list for new tasks.');

    var nameIndex = keyIndex['name'];
    var name = nameIndex === undefined ? '' : String(values[nameIndex] || '').trim();
    if (!name) throw new Error('a task needs a name');

    var payload = { name: name };
    var deferred = [];
    var tagNames = null;

    columns.forEach(function (column, i) {
      if (column.readOnly || column.key === 'name') return;
      var value = values[i];
      if (value === '' || value === null || value === undefined) return;

      var op = FieldCodec.decode(column, value, {
        statuses: ctx.statuses,
        members: ctx.members,
        currentUserIds: [],
        currentTaskIds: []
      });
      if (!op) return;

      if (op.type === 'task') Object.assign(payload, op.patch);
      else if (op.type === 'custom') deferred.push(op);
      else if (op.type === 'assignees') payload.assignees = op.ids;
      else if (op.type === 'tags') tagNames = op.names;
    });

    if (tagNames && tagNames.length) payload.tags = tagNames;

    var created = ClickUpClient.createTask(listId, payload);
    deferred.forEach(function (op) {
      try { ClickUpClient.setCustomField(created.id, op.fieldId, op.body); } catch (e) { /* keep the task */ }
    });

    return ClickUpClient.getTask(created.id);
  }

  // ---- misc ----------------------------------------------------------------

  /**
   * When the sheet was last edited, recorded by the onEdit trigger. It is a
   * per-sync rather than per-row timestamp, which is as fine-grained as
   * Sheets lets us be without storing an edit log.
   */
  function lastEditTime(syncId) {
    var raw = PropertiesService.getDocumentProperties().getProperty('sync.lastEdit.' + syncId);
    return raw ? Number(raw) : 0;
  }

  function overBudget(startedAt) {
    return Date.now() - startedAt > CONFIG.EXECUTION_BUDGET_MS;
  }

  function pushWarning(stats, message) {
    if (stats.warnings.indexOf(message) === -1) stats.warnings.push(message);
  }

  function summarize(stats) {
    var parts = [];
    if (stats.pulled) parts.push(stats.pulled + ' added');
    if (stats.updated) parts.push(stats.updated + ' updated');
    if (stats.pushed) parts.push(stats.pushed + ' pushed');
    if (stats.created) parts.push(stats.created + ' created in ClickUp');
    if (stats.removed) parts.push(stats.removed + ' removed');
    if (stats.conflicts) parts.push(stats.conflicts + ' conflicts');
    if (stats.skipped) parts.push(stats.skipped + ' skipped');
    return parts.length ? parts.join(' · ') : 'Already up to date';
  }

  /** Refreshes only the rows for specific tasks — used by live sync. */
  function runForTasks(syncId, taskIds) {
    return run(syncId, { trigger: 'live', taskIds: taskIds });
  }

  return {
    run: run,
    runForTasks: runForTasks,
    buildContext: buildContext,
    summarize: summarize
  };
})();
