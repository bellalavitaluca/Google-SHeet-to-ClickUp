/**
 * Time-tracking export.
 *
 * Pulls ClickUp time entries for a date range into their own sheet, either on
 * demand or on a weekly/monthly schedule. Reading other people's entries needs
 * workspace-admin rights in ClickUp; without them the export quietly covers
 * only the connected user, which is what the API returns.
 */

var TimeExport = (function () {

  var PROP_KEY = 'timeExport.settings';
  var HANDLER = 'runTimeExport';

  var COLUMNS = [
    'Date', 'User', 'Task ID', 'Task Name', 'List', 'Space',
    'Billable', 'Duration (h)', 'Description', 'Tags', 'Start', 'End'
  ];

  function settings() {
    var raw = PropertiesService.getDocumentProperties().getProperty(PROP_KEY);
    var stored = {};
    try { stored = raw ? JSON.parse(raw) : {}; } catch (e) { stored = {}; }
    return Object.assign({
      sheetName: 'ClickUp Time',
      range: 'last30',
      schedule: 'off',       // 'off' | 'weekly' | 'monthly'
      onlyMe: false,
      lastRunAt: null,
      lastRunMessage: ''
    }, stored);
  }

  function saveSettings(patch) {
    var merged = Object.assign(settings(), patch || {});
    PropertiesService.getDocumentProperties().setProperty(PROP_KEY, JSON.stringify(merged));
    reconcileTrigger(merged);
    return merged;
  }

  function reconcileTrigger(current) {
    var existing = ScriptApp.getProjectTriggers().filter(function (t) {
      return t.getHandlerFunction() === HANDLER;
    });
    existing.forEach(function (t) { ScriptApp.deleteTrigger(t); });

    if (current.schedule === 'weekly') {
      ScriptApp.newTrigger(HANDLER).timeBased()
        .onWeekDay(ScriptApp.WeekDay.MONDAY).atHour(6).create();
    } else if (current.schedule === 'monthly') {
      ScriptApp.newTrigger(HANDLER).timeBased()
        .onMonthDay(1).atHour(6).create();
    }
  }

  /**
   * Resolves a named range to epoch milliseconds.
   * @return {{start:number, end:number, label:string}}
   */
  function resolveRange(key, customStart, customEnd) {
    var now = new Date();
    var end = now.getTime();
    var start;

    switch (key) {
      case 'last7':
        start = end - 7 * 86400000;
        return { start: start, end: end, label: 'Last 7 days' };
      case 'last30':
        start = end - 30 * 86400000;
        return { start: start, end: end, label: 'Last 30 days' };
      case 'thisMonth':
        start = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
        return { start: start, end: end, label: 'This month' };
      case 'lastMonth': {
        var first = new Date(now.getFullYear(), now.getMonth() - 1, 1).getTime();
        var last = new Date(now.getFullYear(), now.getMonth(), 1).getTime() - 1;
        return { start: first, end: last, label: 'Last month' };
      }
      case 'thisYear':
        start = new Date(now.getFullYear(), 0, 1).getTime();
        return { start: start, end: end, label: 'This year' };
      case 'custom': {
        var s = customStart ? new Date(customStart).getTime() : end - 30 * 86400000;
        var e2 = customEnd ? new Date(customEnd).getTime() : end;
        return { start: s, end: e2, label: 'Custom range' };
      }
      default:
        start = end - 30 * 86400000;
        return { start: start, end: end, label: 'Last 30 days' };
    }
  }

  /**
   * Writes the export sheet.
   * @return {{rows:number, hours:number, sheetName:string, label:string}}
   */
  function run(options) {
    options = options || {};
    var current = settings();
    var rangeKey = options.range || current.range;
    var range = resolveRange(rangeKey, options.start, options.end);
    var sheetName = options.sheetName || current.sheetName;
    var teamId = Auth.requireTeamId();

    var extra = {};
    if (options.onlyMe !== undefined ? options.onlyMe : current.onlyMe) {
      var account = Auth.getAccount();
      if (account) extra.assignee = account.id;
    }

    var entries = ClickUpClient.getTimeEntries(teamId, range.start, range.end, extra);

    var rows = entries.map(function (entry) {
      var durationMs = Number(entry.duration || 0);
      return [
        entry.start ? new Date(Number(entry.start)) : '',
        entry.user ? (entry.user.email || entry.user.username) : '',
        entry.task ? entry.task.id : '',
        entry.task ? entry.task.name : '',
        entry.task_location ? (entry.task_location.list_name || '') : '',
        entry.task_location ? (entry.task_location.space_name || '') : '',
        !!entry.billable,
        Math.round((Math.abs(durationMs) / 3600000) * 100) / 100,
        entry.description || '',
        (entry.tags || []).map(function (t) { return t.name; }).join(', '),
        entry.start ? new Date(Number(entry.start)) : '',
        entry.end ? new Date(Number(entry.end)) : ''
      ];
    });

    rows.sort(function (a, b) {
      var at = a[0] instanceof Date ? a[0].getTime() : 0;
      var bt = b[0] instanceof Date ? b[0].getTime() : 0;
      return bt - at;
    });

    var sheet = SheetIO.getOrCreateSheet(sheetName);
    sheet.clear();
    sheet.getRange(1, 1, 1, COLUMNS.length).setValues([COLUMNS])
      .setFontWeight('bold').setBackground('#f1f3f4');
    sheet.setFrozenRows(1);

    if (rows.length) {
      sheet.getRange(2, 1, rows.length, COLUMNS.length).setValues(rows);
      sheet.getRange(2, 1, rows.length, 1).setNumberFormat('yyyy-mm-dd');
      sheet.getRange(2, 8, rows.length, 1).setNumberFormat('0.00');
      sheet.getRange(2, 11, rows.length, 2).setNumberFormat('yyyy-mm-dd hh:mm');
    }
    sheet.autoResizeColumns(1, COLUMNS.length);

    var totalHours = rows.reduce(function (sum, row) { return sum + Number(row[7] || 0); }, 0);
    var message = rows.length + ' entries · ' + (Math.round(totalHours * 100) / 100) + ' h · ' + range.label;

    saveSettings({
      sheetName: sheetName,
      range: rangeKey,
      lastRunAt: Date.now(),
      lastRunMessage: message
    });

    return {
      rows: rows.length,
      hours: Math.round(totalHours * 100) / 100,
      sheetName: sheetName,
      label: range.label,
      message: message
    };
  }

  return {
    COLUMNS: COLUMNS,
    HANDLER: HANDLER,
    settings: settings,
    saveSettings: saveSettings,
    resolveRange: resolveRange,
    run: run
  };
})();

/** Scheduled weekly/monthly time export. */
function runTimeExport() {
  try {
    TimeExport.run({});
  } catch (err) {
    console.error('Time export failed: ' + err.message);
  }
}
