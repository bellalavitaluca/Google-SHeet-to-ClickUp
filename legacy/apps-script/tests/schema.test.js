const test = require('node:test');
const assert = require('node:assert');
const { load } = require('./loader');

const g = load();
const { Schema } = g;

test('a list sync starts with the useful columns and leaves the noisy ones out', () => {
  const keys = Schema.defaultBuiltInKeys('list');
  assert.ok(keys.includes('id'));
  assert.ok(keys.includes('name'));
  assert.ok(keys.includes('status'));
  assert.ok(!keys.includes('latest_comment'), 'latest comment costs an API call per task');
  assert.ok(!keys.includes('date_created'));
});

test('a view sync also shows which list each task came from', () => {
  assert.ok(Schema.defaultBuiltInKeys('view').includes('list_name'));
});

test('custom fields become cf:<id> columns carrying their type config', () => {
  const fields = [
    { id: 'f1', name: 'Client', type: 'drop_down', type_config: { options: [{ id: 'o', name: 'Acme' }] } },
    { id: 'f2', name: 'Score', type: 'formula', type_config: {} }
  ];
  const columns = Schema.build(['id', 'name'], fields);

  assert.deepStrictEqual(columns.map((c) => c.key), ['id', 'name', 'cf:f1', 'cf:f2']);
  assert.strictEqual(columns[2].fieldType, 'drop_down');
  assert.deepStrictEqual(columns[2].typeConfig.options[0].name, 'Acme');
  assert.strictEqual(columns[3].readOnly, true, 'a formula field cannot be written back');
});

test('a custom field allow-list limits which fields become columns', () => {
  const fields = [
    { id: 'f1', name: 'Client', type: 'text' },
    { id: 'f2', name: 'Notes', type: 'text' }
  ];
  const columns = Schema.build(['id'], fields, ['f2']);
  assert.deepStrictEqual(columns.map((c) => c.key), ['id', 'cf:f2']);
});

test('only writable columns are offered to the push phase', () => {
  const columns = Schema.build(['id', 'name', 'url'], []);
  assert.deepStrictEqual(Schema.writableColumns(columns).map((c) => c.key), ['name']);
});
