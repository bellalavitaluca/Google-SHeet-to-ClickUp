/**
 * Translation layer between ClickUp task JSON and spreadsheet cell values.
 *
 * Every function here is pure — no Apps Script services, no network — so the
 * mapping rules can be unit tested outside of Apps Script. This is where the
 * fiddly per-type behaviour of ClickUp custom fields is pinned down.
 */

var FieldCodec = (function () {

  // ---- helpers -------------------------------------------------------------

  function msToDate(ms) {
    if (ms === null || ms === undefined || ms === '') return '';
    var n = Number(ms);
    if (!isFinite(n) || n === 0) return '';
    return new Date(n);
  }

  function dateToMs(value) {
    if (value === '' || value === null || value === undefined) return null;
    if (value instanceof Date) return isNaN(value.getTime()) ? null : value.getTime();
    if (typeof value === 'number') {
      // A bare number is a spreadsheet serial date only if it is implausible
      // as an epoch. Anything past 10^11 is already milliseconds.
      if (value > 1e11) return value;
      return serialToMs(value);
    }
    var parsed = new Date(String(value));
    return isNaN(parsed.getTime()) ? null : parsed.getTime();
  }

  /** Google Sheets serial date (days since 1899-12-30) to epoch ms, UTC. */
  function serialToMs(serial) {
    return Math.round((serial - 25569) * 86400 * 1000);
  }

  function hasTimeComponent(value) {
    if (!(value instanceof Date)) return false;
    return value.getHours() !== 0 || value.getMinutes() !== 0 || value.getSeconds() !== 0;
  }

  function msToHours(ms) {
    if (!ms) return '';
    return Math.round((Number(ms) / 3600000) * 100) / 100;
  }

  function hoursToMs(value) {
    if (value === '' || value === null || value === undefined) return null;
    var n = Number(value);
    if (!isFinite(n)) return null;
    return Math.round(n * 3600000);
  }

  function splitList(value) {
    if (Array.isArray(value)) return value.map(String).map(trim).filter(Boolean);
    if (value === '' || value === null || value === undefined) return [];
    return String(value).split(',').map(trim).filter(Boolean);
  }

  function trim(s) { return String(s).trim(); }

  function titleCase(s) {
    return String(s || '').replace(/\w\S*/g, function (word) {
      return word.charAt(0).toUpperCase() + word.slice(1);
    });
  }

  function toBool(value) {
    if (typeof value === 'boolean') return value;
    var s = String(value).trim().toLowerCase();
    return s === 'true' || s === 'yes' || s === '1' || s === 'y' || s === 'x' || s === '✓';
  }

  function eqi(a, b) {
    return String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();
  }

  // ---- people --------------------------------------------------------------

  function describeUser(user) {
    if (!user) return '';
    return user.email || user.username || String(user.id || '');
  }

  /** Resolves "alice@x.com, Bob" against workspace members to ClickUp user ids. */
  function resolveUserIds(names, members) {
    var ids = [];
    splitList(names).forEach(function (name) {
      var match = (members || []).filter(function (m) {
        return eqi(m.email, name) || eqi(m.username, name) || String(m.id) === name;
      })[0];
      if (match) ids.push(Number(match.id));
    });
    return ids;
  }

  // ---- built-in columns ----------------------------------------------------

  /**
   * @param {Object} column Column descriptor from Schema.
   * @param {Object} task ClickUp task JSON.
   * @param {Object=} ctx { latestComment: string }
   * @return {*} The value to write into the cell.
   */
  function encodeBuiltIn(column, task, ctx) {
    ctx = ctx || {};
    switch (column.key) {
      case 'id':            return task.id || '';
      case 'name':          return task.name || '';
      case 'status':        return task.status ? titleCase(task.status.status) : '';
      case 'assignees':     return (task.assignees || []).map(describeUser).join(', ');
      case 'priority':      return priorityName(task.priority);
      case 'due_date':      return msToDate(task.due_date);
      case 'start_date':    return msToDate(task.start_date);
      case 'time_estimate': return msToHours(task.time_estimate);
      case 'time_spent':    return msToHours(task.time_spent);
      case 'tags':          return (task.tags || []).map(function (t) { return t.name; }).join(', ');
      case 'description':   return task.description || task.text_content || '';
      case 'latest_comment':return ctx.latestComment || '';
      case 'parent':        return task.parent || '';
      case 'list_name':     return task.list ? task.list.name : '';
      case 'date_created':  return msToDate(task.date_created);
      case 'date_updated':  return msToDate(task.date_updated);
      case 'url':           return task.url || '';
      default:              return '';
    }
  }

  function priorityName(priority) {
    if (!priority) return '';
    var id = Number(priority.id !== undefined ? priority.id : priority);
    var match = PRIORITIES.filter(function (p) { return p.id === id; })[0];
    return match ? match.name : (priority.priority ? titleCase(priority.priority) : '');
  }

  function priorityId(name) {
    if (name === '' || name === null || name === undefined) return null;
    var match = PRIORITIES.filter(function (p) { return eqi(p.name, name); })[0];
    return match ? match.id : null;
  }

  /**
   * Turns an edited cell into an instruction the push phase can execute.
   *
   * @return {?Object} One of:
   *   {type:'task', patch:{...}}          merge into PUT /task/{id}
   *   {type:'assignees', ids:[...]}       needs the task's current assignees
   *   {type:'tags', names:[...]}          needs the task's current tags
   *   null when the column cannot be pushed.
   */
  function decodeBuiltIn(column, cellValue, ctx) {
    ctx = ctx || {};
    switch (column.key) {
      case 'name':
        return { type: 'task', patch: { name: String(cellValue == null ? '' : cellValue) } };

      case 'description':
        return { type: 'task', patch: { description: String(cellValue == null ? '' : cellValue) } };

      case 'status': {
        var status = trim(cellValue);
        if (!status) return null;
        var known = (ctx.statuses || []).filter(function (s) { return eqi(s.status, status); })[0];
        return { type: 'task', patch: { status: known ? known.status : status.toLowerCase() } };
      }

      case 'priority':
        return { type: 'task', patch: { priority: priorityId(cellValue) } };

      case 'due_date': {
        var due = dateToMs(cellValue);
        return { type: 'task', patch: { due_date: due, due_date_time: hasTimeComponent(cellValue) } };
      }

      case 'start_date': {
        var start = dateToMs(cellValue);
        return { type: 'task', patch: { start_date: start, start_date_time: hasTimeComponent(cellValue) } };
      }

      case 'time_estimate':
        return { type: 'task', patch: { time_estimate: hoursToMs(cellValue) } };

      case 'assignees':
        return { type: 'assignees', ids: resolveUserIds(cellValue, ctx.members) };

      case 'tags':
        return { type: 'tags', names: splitList(cellValue) };

      default:
        return null;
    }
  }

  // ---- custom fields -------------------------------------------------------

  function findCustomField(task, fieldId) {
    return (task.custom_fields || []).filter(function (f) { return f.id === fieldId; })[0] || null;
  }

  function encodeCustom(column, task) {
    var field = findCustomField(task, column.fieldId);
    if (!field) return '';
    var value = field.value;
    var config = field.type_config || column.typeConfig || {};

    if (value === null || value === undefined || value === '') {
      // A checkbox with no value is unchecked, not blank.
      return field.type === 'checkbox' ? false : '';
    }

    switch (field.type) {
      case 'drop_down':
        return dropDownLabel(config, value);

      case 'labels':
        return labelNames(config, value).join(', ');

      case 'users':
        return (Array.isArray(value) ? value : [value]).map(describeUser).join(', ');

      case 'tasks':
        return (Array.isArray(value) ? value : [value])
          .map(function (t) { return t && t.id ? t.id : String(t); }).join(', ');

      case 'checkbox':
        return toBool(value);

      case 'date':
        return msToDate(value);

      case 'number':
      case 'currency':
      case 'emoji':
        return Number(value);

      case 'manual_progress':
      case 'automatic_progress':
        return value && value.percent_complete !== undefined ? Number(value.percent_complete) : '';

      case 'location':
        return value && value.formatted_address ? value.formatted_address : '';

      case 'attachment':
        return (Array.isArray(value) ? value : [value])
          .map(function (a) { return a && a.url ? a.url : ''; }).filter(Boolean).join(', ');

      case 'formula':
        return typeof value === 'object' ? JSON.stringify(value) : value;

      default:
        return typeof value === 'object' ? JSON.stringify(value) : String(value);
    }
  }

  function dropDownLabel(config, value) {
    var options = config.options || [];
    var match = options.filter(function (o) {
      return o.id === value || String(o.orderindex) === String(value);
    })[0];
    return match ? (match.name !== undefined ? match.name : match.label) : '';
  }

  function labelNames(config, value) {
    var options = config.options || [];
    var ids = Array.isArray(value) ? value : [value];
    return ids.map(function (id) {
      var match = options.filter(function (o) { return o.id === id; })[0];
      return match ? (match.label !== undefined ? match.label : match.name) : '';
    }).filter(Boolean);
  }

  /**
   * @return {?Object} {type:'custom', fieldId, body:{value, value_options?}}
   *   or null when the value cannot be represented.
   */
  function decodeCustom(column, cellValue, ctx) {
    ctx = ctx || {};
    var config = column.typeConfig || {};
    var blank = cellValue === '' || cellValue === null || cellValue === undefined;

    function body(value, options) {
      var payload = { value: value };
      if (options) payload.value_options = options;
      return { type: 'custom', fieldId: column.fieldId, body: payload };
    }

    switch (column.fieldType) {
      case 'text':
      case 'short_text':
      case 'url':
      case 'email':
      case 'phone':
        return body(blank ? '' : String(cellValue));

      case 'number':
      case 'currency':
      case 'emoji': {
        if (blank) return body(null);
        var n = Number(cellValue);
        return isFinite(n) ? body(n) : null;
      }

      case 'checkbox':
        return body(toBool(cellValue));

      case 'date': {
        var ms = dateToMs(cellValue);
        if (ms === null) return body(null);
        return body(ms, { time: hasTimeComponent(cellValue) });
      }

      case 'drop_down': {
        if (blank) return body(null);
        var option = (config.options || []).filter(function (o) {
          return eqi(o.name !== undefined ? o.name : o.label, cellValue);
        })[0];
        return option ? body(option.id) : null;
      }

      case 'labels': {
        if (blank) return body([]);
        var wanted = splitList(cellValue);
        var ids = wanted.map(function (name) {
          var option = (config.options || []).filter(function (o) {
            return eqi(o.label !== undefined ? o.label : o.name, name);
          })[0];
          return option ? option.id : null;
        }).filter(Boolean);
        return ids.length === wanted.length ? body(ids) : null;
      }

      case 'users': {
        var ids = resolveUserIds(cellValue, ctx.members);
        var current = (ctx.currentUserIds || []).map(Number);
        var add = ids.filter(function (id) { return current.indexOf(id) === -1; });
        var rem = current.filter(function (id) { return ids.indexOf(id) === -1; });
        return { type: 'custom', fieldId: column.fieldId, body: { value: { add: add, rem: rem } } };
      }

      case 'manual_progress': {
        if (blank) return body(null);
        var pct = Number(cellValue);
        return isFinite(pct) ? body({ current: pct }) : null;
      }

      case 'tasks': {
        var taskIds = splitList(cellValue);
        var currentTasks = (ctx.currentTaskIds || []);
        return {
          type: 'custom',
          fieldId: column.fieldId,
          body: {
            value: {
              add: taskIds.filter(function (id) { return currentTasks.indexOf(id) === -1; }),
              rem: currentTasks.filter(function (id) { return taskIds.indexOf(id) === -1; })
            }
          }
        };
      }

      default:
        return null; // location, attachment, formula, rollup: read-only here.
    }
  }

  // ---- dispatch ------------------------------------------------------------

  function encode(column, task, ctx) {
    return column.kind === 'custom' ? encodeCustom(column, task) : encodeBuiltIn(column, task, ctx);
  }

  function decode(column, cellValue, ctx) {
    if (column.readOnly) return null;
    return column.kind === 'custom' ? decodeCustom(column, cellValue, ctx) : decodeBuiltIn(column, cellValue, ctx);
  }

  return {
    encode: encode,
    decode: decode,
    encodeBuiltIn: encodeBuiltIn,
    decodeBuiltIn: decodeBuiltIn,
    encodeCustom: encodeCustom,
    decodeCustom: decodeCustom,
    priorityName: priorityName,
    priorityId: priorityId,
    resolveUserIds: resolveUserIds,
    msToDate: msToDate,
    dateToMs: dateToMs,
    msToHours: msToHours,
    hoursToMs: hoursToMs,
    splitList: splitList,
    titleCase: titleCase,
    toBool: toBool
  };
})();

if (typeof module !== 'undefined') module.exports = FieldCodec;
