/**
 * Row-level change tracking and conflict resolution.
 *
 * Each synced row carries a hidden snapshot of the values as they stood the
 * last time the sheet and ClickUp agreed. Comparing (snapshot, sheet now,
 * ClickUp now) tells us, per field, who changed what — which is what makes a
 * genuinely two-way sync possible instead of one side clobbering the other.
 *
 * Pure functions only, so the rules are unit testable.
 */

var RowState = (function () {

  /** Reduces a cell value to a stable string for comparison. */
  function canon(value) {
    if (value === null || value === undefined || value === '') return '';
    if (value instanceof Date) return isNaN(value.getTime()) ? '' : String(value.getTime());
    if (typeof value === 'boolean') return value ? 'true' : 'false';
    if (typeof value === 'number') return isFinite(value) ? String(value) : '';
    return String(value).trim();
  }

  /**
   * @param {Array<Object>} columns
   * @param {Array<*>} rowValues Cell values in column order.
   * @return {Object<string,string>} Canonical snapshot keyed by column key.
   */
  function snapshot(columns, rowValues) {
    var out = {};
    columns.forEach(function (col, i) {
      out[col.key] = canon(rowValues[i]);
    });
    return out;
  }

  function serialize(snap) {
    return JSON.stringify(snap);
  }

  function deserialize(raw) {
    if (!raw) return null;
    try {
      var parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch (e) {
      return null;
    }
  }

  /** Keys whose canonical value differs between two snapshots. */
  function changedKeys(before, after) {
    var keys = {};
    Object.keys(before || {}).forEach(function (k) { keys[k] = true; });
    Object.keys(after || {}).forEach(function (k) { keys[k] = true; });
    return Object.keys(keys).filter(function (k) {
      return canon((before || {})[k]) !== canon((after || {})[k]);
    });
  }

  /**
   * Decides, field by field, what to do with a row.
   *
   * @param {Object} args
   * @param {Object} args.base Snapshot from the last successful sync (may be null).
   * @param {Object} args.sheet Snapshot of the row as it is in the sheet now.
   * @param {Object} args.remote Snapshot of the task as ClickUp has it now.
   * @param {Array<string>} args.writableKeys Keys the sheet is allowed to push.
   * @param {string} args.policy One of CONFLICT.*
   * @param {number=} args.remoteUpdatedMs ClickUp's date_updated, for 'newest'.
   * @param {number=} args.sheetUpdatedMs When the sheet row was last edited.
   * @return {{push: Array<string>, pull: Array<string>, conflicts: Array<string>}}
   */
  function plan(args) {
    var base = args.base;
    var sheet = args.sheet || {};
    var remote = args.remote || {};
    var writable = args.writableKeys || [];
    var policy = args.policy || 'clickup';

    var push = [];
    var pull = [];
    var conflicts = [];

    // Without a baseline we cannot attribute a difference to either side,
    // so ClickUp is treated as the truth and the row is refreshed wholesale.
    if (!base) {
      return { push: [], pull: changedKeys(sheet, remote), conflicts: [] };
    }

    var allKeys = {};
    Object.keys(sheet).forEach(function (k) { allKeys[k] = true; });
    Object.keys(remote).forEach(function (k) { allKeys[k] = true; });

    Object.keys(allKeys).forEach(function (key) {
      var baseValue = canon(base[key]);
      var sheetValue = canon(sheet[key]);
      var remoteValue = canon(remote[key]);

      var localChanged = sheetValue !== baseValue;
      var remoteChanged = remoteValue !== baseValue;
      var canPush = writable.indexOf(key) !== -1;

      if (!localChanged && !remoteChanged) return;

      if (localChanged && !remoteChanged) {
        if (canPush) push.push(key);
        else pull.push(key); // read-only column edited by hand: put it back.
        return;
      }

      if (!localChanged && remoteChanged) {
        pull.push(key);
        return;
      }

      // Both sides moved.
      if (sheetValue === remoteValue) return; // They happen to agree.

      conflicts.push(key);
      if (!canPush) { pull.push(key); return; }

      if (policy === 'sheet') {
        push.push(key);
      } else if (policy === 'newest') {
        var remoteAt = Number(args.remoteUpdatedMs || 0);
        var sheetAt = Number(args.sheetUpdatedMs || 0);
        if (sheetAt > remoteAt) push.push(key); else pull.push(key);
      } else {
        pull.push(key);
      }
    });

    return { push: push, pull: pull, conflicts: conflicts };
  }

  return {
    canon: canon,
    snapshot: snapshot,
    serialize: serialize,
    deserialize: deserialize,
    changedKeys: changedKeys,
    plan: plan
  };
})();

if (typeof module !== 'undefined') module.exports = RowState;
