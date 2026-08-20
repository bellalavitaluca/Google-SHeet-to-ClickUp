const test = require('node:test');
const assert = require('node:assert');
const { load } = require('./loader');

const g = load();
const { FieldCodec, Schema } = g;

const COL = (over) => Object.assign({ key: 'x', kind: 'builtin', readOnly: false }, over);

test('status is title-cased for display but pushed with ClickUp casing', () => {
  const col = Schema.builtIn('status');
  assert.strictEqual(
    FieldCodec.encodeBuiltIn(col, { status: { status: 'in progress' } }),
    'In Progress'
  );

  const op = FieldCodec.decodeBuiltIn(col, 'In Progress', {
    statuses: [{ status: 'in progress' }, { status: 'complete' }]
  });
  assert.deepStrictEqual(op, { type: 'task', patch: { status: 'in progress' } });
});

test('an unknown status is still sent, lower-cased, so ClickUp can reject it clearly', () => {
  const op = FieldCodec.decodeBuiltIn(Schema.builtIn('status'), 'Blocked', { statuses: [] });
  assert.strictEqual(op.patch.status, 'blocked');
});

test('priority maps between id and name in both directions', () => {
  assert.strictEqual(FieldCodec.priorityName({ id: '1', priority: 'urgent' }), 'Urgent');
  assert.strictEqual(FieldCodec.priorityName(null), '');
  assert.strictEqual(FieldCodec.priorityId('normal'), 3);
  assert.strictEqual(FieldCodec.priorityId(''), null);
  assert.strictEqual(FieldCodec.priorityId('Nonsense'), null);
});

test('dates round-trip through epoch milliseconds', () => {
  const ms = Date.UTC(2026, 6, 1, 9, 30);
  const cell = FieldCodec.msToDate(String(ms));
  assert.ok(cell instanceof Date);
  assert.strictEqual(cell.getTime(), ms);
  assert.strictEqual(FieldCodec.dateToMs(cell), ms);
});

test('a zero or empty date reads as a blank cell, not 1970', () => {
  assert.strictEqual(FieldCodec.msToDate(0), '');
  assert.strictEqual(FieldCodec.msToDate(null), '');
  assert.strictEqual(FieldCodec.msToDate(''), '');
});

test('a blank due date clears the field rather than being skipped', () => {
  const op = FieldCodec.decodeBuiltIn(Schema.builtIn('due_date'), '');
  assert.strictEqual(op.patch.due_date, null);
});

test('time estimate converts between milliseconds and hours', () => {
  assert.strictEqual(FieldCodec.msToHours(5400000), 1.5);
  assert.strictEqual(FieldCodec.hoursToMs('1.5'), 5400000);
  assert.strictEqual(FieldCodec.hoursToMs(''), null);
});

test('assignees render as emails and resolve back to user ids, case-insensitively', () => {
  const col = Schema.builtIn('assignees');
  const task = { assignees: [{ id: 1, email: 'ada@example.com' }, { id: 2, username: 'grace' }] };
  assert.strictEqual(FieldCodec.encodeBuiltIn(col, task), 'ada@example.com, grace');

  const members = [{ id: 1, email: 'Ada@Example.com' }, { id: 2, username: 'grace' }];
  const op = FieldCodec.decodeBuiltIn(col, ' ada@example.com , GRACE ', { members });
  assert.deepStrictEqual(op, { type: 'assignees', ids: [1, 2] });
});

test('a name that matches no workspace member is dropped rather than guessed', () => {
  const ids = FieldCodec.resolveUserIds('nobody@example.com', [{ id: 1, email: 'ada@example.com' }]);
  assert.deepStrictEqual(ids, []);
});

test('read-only columns never produce a write operation', () => {
  assert.strictEqual(FieldCodec.decode(COL({ key: 'url', readOnly: true }), 'anything'), null);
});

// ---- custom fields ---------------------------------------------------------

const DROPDOWN = {
  key: 'cf:1', kind: 'custom', fieldId: '1', fieldType: 'drop_down', readOnly: false,
  typeConfig: { options: [{ id: 'opt-a', name: 'Alpha', orderindex: 0 }, { id: 'opt-b', name: 'Beta', orderindex: 1 }] }
};

test('a dropdown reads by option id and by legacy order index', () => {
  const byId = { custom_fields: [{ id: '1', type: 'drop_down', value: 'opt-b', type_config: DROPDOWN.typeConfig }] };
  const byIndex = { custom_fields: [{ id: '1', type: 'drop_down', value: 1, type_config: DROPDOWN.typeConfig }] };
  assert.strictEqual(FieldCodec.encodeCustom(DROPDOWN, byId), 'Beta');
  assert.strictEqual(FieldCodec.encodeCustom(DROPDOWN, byIndex), 'Beta');
});

test('a dropdown writes the option id, and refuses a value that is not an option', () => {
  assert.deepStrictEqual(
    FieldCodec.decodeCustom(DROPDOWN, 'alpha'),
    { type: 'custom', fieldId: '1', body: { value: 'opt-a' } }
  );
  assert.strictEqual(FieldCodec.decodeCustom(DROPDOWN, 'Gamma'), null);
});

test('clearing a dropdown sends null', () => {
  assert.deepStrictEqual(
    FieldCodec.decodeCustom(DROPDOWN, ''),
    { type: 'custom', fieldId: '1', body: { value: null } }
  );
});

const LABELS = {
  key: 'cf:2', kind: 'custom', fieldId: '2', fieldType: 'labels', readOnly: false,
  typeConfig: { options: [{ id: 'l1', label: 'Red' }, { id: 'l2', label: 'Blue' }] }
};

test('labels render as a comma list and write back as option ids', () => {
  const task = { custom_fields: [{ id: '2', type: 'labels', value: ['l2', 'l1'], type_config: LABELS.typeConfig }] };
  assert.strictEqual(FieldCodec.encodeCustom(LABELS, task), 'Blue, Red');
  assert.deepStrictEqual(FieldCodec.decodeCustom(LABELS, 'Red, Blue').body.value, ['l1', 'l2']);
});

test('a label list containing an unknown name is rejected whole, not silently trimmed', () => {
  assert.strictEqual(FieldCodec.decodeCustom(LABELS, 'Red, Chartreuse'), null);
});

test('an empty checkbox custom field reads as false, not blank', () => {
  const col = { key: 'cf:3', kind: 'custom', fieldId: '3', fieldType: 'checkbox', readOnly: false, typeConfig: {} };
  const task = { custom_fields: [{ id: '3', type: 'checkbox', value: null }] };
  assert.strictEqual(FieldCodec.encodeCustom(col, task), false);
  assert.strictEqual(FieldCodec.decodeCustom(col, 'true').body.value, true);
  assert.strictEqual(FieldCodec.decodeCustom(col, '').body.value, false);
});

test('a date custom field carries whether the value has a time component', () => {
  const col = { key: 'cf:4', kind: 'custom', fieldId: '4', fieldType: 'date', readOnly: false, typeConfig: {} };
  const dateOnly = new Date(2026, 0, 5, 0, 0, 0);
  const withTime = new Date(2026, 0, 5, 14, 30, 0);
  assert.strictEqual(FieldCodec.decodeCustom(col, dateOnly).body.value_options.time, false);
  assert.strictEqual(FieldCodec.decodeCustom(col, withTime).body.value_options.time, true);
});

test('a users custom field is written as an add/remove delta against its current value', () => {
  const col = { key: 'cf:5', kind: 'custom', fieldId: '5', fieldType: 'users', readOnly: false, typeConfig: {} };
  const op = FieldCodec.decodeCustom(col, 'ada@example.com', {
    members: [{ id: 1, email: 'ada@example.com' }, { id: 2, email: 'grace@example.com' }],
    currentUserIds: [2]
  });
  assert.deepStrictEqual(op.body.value, { add: [1], rem: [2] });
});

test('field types ClickUp will not accept writes for decode to null', () => {
  ['location', 'attachment', 'formula'].forEach((type) => {
    const col = { key: 'cf:9', kind: 'custom', fieldId: '9', fieldType: type, readOnly: false, typeConfig: {} };
    assert.strictEqual(FieldCodec.decodeCustom(col, 'whatever'), null, type + ' should not be writable');
  });
});

test('a number custom field rejects text instead of sending NaN', () => {
  const col = { key: 'cf:6', kind: 'custom', fieldId: '6', fieldType: 'number', readOnly: false, typeConfig: {} };
  assert.strictEqual(FieldCodec.decodeCustom(col, 'lots'), null);
  assert.strictEqual(FieldCodec.decodeCustom(col, '42').body.value, 42);
});
