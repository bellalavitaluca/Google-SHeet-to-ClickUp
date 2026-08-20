/**
 * Column schema for a synced sheet.
 *
 * A schema is an ordered list of columns. Each column knows how to move one
 * piece of a ClickUp task in and out of a spreadsheet cell. Built-in columns
 * cover the fields every task has; `cf:<id>` columns cover custom fields.
 */

var Schema = (function () {

  /** Columns present on every sync, in the order they are written. */
  var BUILT_INS = [
    { key: 'id',             label: 'Task ID',        kind: 'builtin', readOnly: true,  width: 110 },
    { key: 'name',           label: 'Task Name',      kind: 'builtin', readOnly: false, width: 280 },
    { key: 'status',         label: 'Status',         kind: 'builtin', readOnly: false, width: 130 },
    { key: 'assignees',      label: 'Assignees',      kind: 'builtin', readOnly: false, width: 180 },
    { key: 'priority',       label: 'Priority',       kind: 'builtin', readOnly: false, width: 90 },
    { key: 'due_date',       label: 'Due Date',       kind: 'builtin', readOnly: false, width: 110 },
    { key: 'start_date',     label: 'Start Date',     kind: 'builtin', readOnly: false, width: 110 },
    { key: 'time_estimate',  label: 'Estimate (h)',   kind: 'builtin', readOnly: false, width: 100 },
    { key: 'time_spent',     label: 'Tracked (h)',    kind: 'builtin', readOnly: true,  width: 100 },
    { key: 'tags',           label: 'Tags',           kind: 'builtin', readOnly: false, width: 160 },
    { key: 'description',    label: 'Description',    kind: 'builtin', readOnly: false, width: 320 },
    { key: 'latest_comment', label: 'Latest Comment', kind: 'builtin', readOnly: true,  width: 320 },
    { key: 'parent',         label: 'Parent Task',    kind: 'builtin', readOnly: true,  width: 110 },
    { key: 'list_name',      label: 'List',           kind: 'builtin', readOnly: true,  width: 150 },
    { key: 'date_created',   label: 'Created',        kind: 'builtin', readOnly: true,  width: 130 },
    { key: 'date_updated',   label: 'Updated',        kind: 'builtin', readOnly: true,  width: 130 },
    { key: 'url',            label: 'ClickUp Link',   kind: 'builtin', readOnly: true,  width: 120 }
  ];

  /** Built-ins that are hidden unless the user opts in — they add noise. */
  var OPTIONAL_BUILT_INS = ['latest_comment', 'parent', 'list_name', 'date_created', 'date_updated', 'time_spent'];

  function defaultBuiltInKeys(syncKind) {
    return BUILT_INS
      .filter(function (col) {
        if (OPTIONAL_BUILT_INS.indexOf(col.key) === -1) return true;
        // View syncs can span several lists, so the list name earns its place.
        return syncKind === 'view' && col.key === 'list_name';
      })
      .map(function (col) { return col.key; });
  }

  function builtIn(key) {
    return BUILT_INS.filter(function (col) { return col.key === key; })[0] || null;
  }

  /**
   * Builds the column list for a sync.
   *
   * @param {Array<string>} builtInKeys Which built-in columns to include.
   * @param {Array<Object>} customFields ClickUp custom field definitions.
   * @param {Array<string>=} customFieldIds Which custom fields to include (default: all).
   * @return {Array<Object>} Ordered column descriptors.
   */
  function build(builtInKeys, customFields, customFieldIds) {
    var columns = [];

    builtInKeys.forEach(function (key) {
      var col = builtIn(key);
      if (col) columns.push(cloneColumn(col));
    });

    (customFields || []).forEach(function (field) {
      if (customFieldIds && customFieldIds.indexOf(field.id) === -1) return;
      columns.push({
        key: 'cf:' + field.id,
        label: field.name,
        kind: 'custom',
        fieldId: field.id,
        fieldType: field.type,
        typeConfig: field.type_config || {},
        readOnly: READ_ONLY_CF_TYPES.indexOf(field.type) !== -1,
        width: 150
      });
    });

    return columns;
  }

  function cloneColumn(col) {
    var copy = {};
    Object.keys(col).forEach(function (k) { copy[k] = col[k]; });
    return copy;
  }

  /** Columns the push phase is allowed to write back to ClickUp. */
  function writableColumns(columns) {
    return columns.filter(function (col) { return !col.readOnly; });
  }

  function indexByKey(columns) {
    var map = {};
    columns.forEach(function (col, i) { map[col.key] = i; });
    return map;
  }

  return {
    BUILT_INS: BUILT_INS,
    OPTIONAL_BUILT_INS: OPTIONAL_BUILT_INS,
    defaultBuiltInKeys: defaultBuiltInKeys,
    builtIn: builtIn,
    build: build,
    writableColumns: writableColumns,
    indexByKey: indexByKey
  };
})();

if (typeof module !== 'undefined') module.exports = Schema;
