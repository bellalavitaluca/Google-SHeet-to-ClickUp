const test = require('node:test');
const assert = require('node:assert');
const { load } = require('./loader');

const g = load();
const { RowState } = g;

const COLUMNS = [
  { key: 'id', label: 'Task ID' },
  { key: 'name', label: 'Task Name' },
  { key: 'status', label: 'Status' },
  { key: 'url', label: 'ClickUp Link' }
];
const WRITABLE = ['name', 'status'];

function plan(base, sheet, remote, extra) {
  return RowState.plan(Object.assign({
    base, sheet, remote, writableKeys: WRITABLE, policy: 'clickup'
  }, extra || {}));
}

test('canonical values ignore formatting differences that do not matter', () => {
  assert.strictEqual(RowState.canon('  hello '), 'hello');
  assert.strictEqual(RowState.canon(null), '');
  assert.strictEqual(RowState.canon(true), 'true');
  assert.strictEqual(RowState.canon(3), '3');
  assert.strictEqual(RowState.canon(new Date(1750000000000)), '1750000000000');
  assert.strictEqual(RowState.canon(new Date('nope')), '');
});

test('a snapshot is keyed by column key, not position', () => {
  const snap = RowState.snapshot(COLUMNS, ['abc', 'Write docs', 'Open', 'https://x']);
  assert.deepStrictEqual(snap, { id: 'abc', name: 'Write docs', status: 'Open', url: 'https://x' });
});

test('a change only in the sheet is pushed to ClickUp', () => {
  const base = { name: 'Old', status: 'Open' };
  const result = plan(base, { name: 'New', status: 'Open' }, { name: 'Old', status: 'Open' });
  assert.deepStrictEqual(result.push, ['name']);
  assert.deepStrictEqual(result.pull, []);
  assert.deepStrictEqual(result.conflicts, []);
});

test('a change only in ClickUp is pulled into the sheet', () => {
  const base = { name: 'Old', status: 'Open' };
  const result = plan(base, { name: 'Old', status: 'Open' }, { name: 'Old', status: 'Done' });
  assert.deepStrictEqual(result.pull, ['status']);
  assert.deepStrictEqual(result.push, []);
});

test('identical edits on both sides are not treated as a conflict', () => {
  const base = { name: 'Old' };
  const result = plan(base, { name: 'New' }, { name: 'New' });
  assert.deepStrictEqual(result, { push: [], pull: [], conflicts: [] });
});

test('when both sides changed, the default policy lets ClickUp win and flags it', () => {
  const base = { name: 'Old' };
  const result = plan(base, { name: 'Sheet version' }, { name: 'ClickUp version' });
  assert.deepStrictEqual(result.pull, ['name']);
  assert.deepStrictEqual(result.push, []);
  assert.deepStrictEqual(result.conflicts, ['name']);
});

test('the sheet-wins policy pushes instead, still flagging the conflict', () => {
  const result = plan({ name: 'Old' }, { name: 'Sheet' }, { name: 'ClickUp' }, { policy: 'sheet' });
  assert.deepStrictEqual(result.push, ['name']);
  assert.deepStrictEqual(result.conflicts, ['name']);
});

test('the newest-wins policy compares the two timestamps', () => {
  const args = { policy: 'newest', remoteUpdatedMs: 1000, sheetUpdatedMs: 2000 };
  assert.deepStrictEqual(plan({ name: 'Old' }, { name: 'S' }, { name: 'C' }, args).push, ['name']);

  args.sheetUpdatedMs = 500;
  assert.deepStrictEqual(plan({ name: 'Old' }, { name: 'S' }, { name: 'C' }, args).pull, ['name']);
});

test('hand-editing a read-only column puts the ClickUp value back', () => {
  const base = { url: 'https://real' };
  const result = plan(base, { url: 'https://typo' }, { url: 'https://real' });
  assert.deepStrictEqual(result.pull, ['url']);
  assert.deepStrictEqual(result.push, []);
});

test('with no baseline, ClickUp is taken as the truth for the whole row', () => {
  const result = plan(null, { name: 'Sheet', status: 'Open' }, { name: 'ClickUp', status: 'Open' });
  assert.deepStrictEqual(result.pull, ['name']);
  assert.deepStrictEqual(result.push, []);
  assert.deepStrictEqual(result.conflicts, []);
});

test('a pull-only sync never pushes, even when the sheet changed', () => {
  const result = plan({ name: 'Old' }, { name: 'Edited' }, { name: 'Old' }, { writableKeys: [] });
  assert.deepStrictEqual(result.push, []);
  assert.deepStrictEqual(result.pull, ['name']);
});

test('serialize and deserialize survive a round trip, and bad state is ignored', () => {
  const snap = { name: 'x', status: 'Open' };
  assert.deepStrictEqual(RowState.deserialize(RowState.serialize(snap)), snap);
  assert.strictEqual(RowState.deserialize('not json'), null);
  assert.strictEqual(RowState.deserialize(''), null);
});
