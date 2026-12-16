// Tests apps-script/Code.gs against the emulator seeded with the real sheet's structure.
const assert = require('assert');
const { makeEnv, seedFromReal, display } = require('./gas-emulator');

let pass = 0;
function test(name, fn) { try { fn(); pass++; console.log('  ✓ ' + name); } catch (e) { console.log('  ✗ ' + name + '\n    ' + e.stack); process.exitCode = 1; } }

const { env, sheets } = makeEnv(seedFromReal());
const call = (body) => JSON.parse(env.doPost({ postData: { contents: JSON.stringify(body) } }).getContent());
const get = (params) => JSON.parse(env.doGet({ parameter: params }).getContent());
const snapshot = (name) => sheets[name].cells.map((r) => r.map((c) => display(c)));

test('refuses requests before setup()', () => { assert.strictEqual(call({ action: 'load', token: 'x' }).ok, false); });
const token = env.setup();
test('setup() creates a token', () => assert.ok(token.length >= 32));
test('wrong token rejected with AUTH', () => { const r = call({ action: 'load', token: 'nope' }); assert.strictEqual(r.code, 'AUTH'); });

const before = { a: snapshot('App_Activities'), l: snapshot('App_Logs'), p: snapshot('App_Pauses') };
let s;
test('load returns all 20 activities with normalised times/dates', () => {
  s = call({ action: 'load', token });
  assert.strictEqual(s.ok, true);
  assert.strictEqual(s.activities.length, 20);
  const fajr = s.activities.find((a) => a.id === 'fajr');
  assert.deepStrictEqual([fajr.time, fajr.type, fajr.order, fajr.group, fajr.days], ['3:30', 'prayer', 1, 'religious', 'all']);
  const t = s.activities.find((a) => a.name === 'test');
  assert.strictEqual(t.activeFrom, '2026-11-03'); assert.strictEqual(t.archivedFrom, '');
  assert.strictEqual(s.activities.find((a) => a.id === 'work-end').days, 'weekday');
});
test('load returns existing logs and pauses', () => {
  assert.deepStrictEqual(s.logs, { '2026-11-03': { reading: 1, dhuhr: 1, asr: 0 } });
  assert.deepStrictEqual(s.pauses, { '2026-11-02': true });
});
test('GET load works too', () => assert.strictEqual(get({ action: 'load', token }).activities.length, 20));
test('load does not modify the sheet', () => {
  assert.deepStrictEqual(snapshot('App_Activities'), before.a); assert.deepStrictEqual(snapshot('App_Logs'), before.l); assert.deepStrictEqual(snapshot('App_Pauses'), before.p);
});

test('setLog updates an existing row in place (no duplicate)', () => {
  const r = call({ action: 'batch', token, ops: [{ opId: '1', type: 'setLog', date: '2026-11-03', activityId: 'asr', value: 1, at: '2026-12-15T10:00:00.000Z' }] });
  assert.strictEqual(r.results[0].ok, true);
  assert.strictEqual(r.logs['2026-11-03'].asr, 1);
  assert.strictEqual(sheets.App_Logs.getLastRow(), 4);
  const row = sheets.App_Logs.cells[3];
  assert.strictEqual(row[2].v, 1); assert.strictEqual(row[3].v, '2026-12-15T10:00:00.000Z');
});
test('setLog appends new row with same cell types as the old app', () => {
  call({ action: 'batch', token, ops: [{ opId: '2', type: 'setLog', date: '2026-12-15', activityId: 'fajr', value: 1, at: '2026-12-15T01:00:00.000Z' }] });
  const row = sheets.App_Logs.cells[4];
  assert.ok(row[0].v instanceof Date, 'date stored as real date'); assert.strictEqual(display(row[0]), '2026-12-15');
  assert.strictEqual(row[1].v, 'fajr'); assert.strictEqual(row[2].v, 1); assert.strictEqual(typeof row[3].v, 'string');
});
test('replaying the same op is idempotent (safe retries)', () => {
  const op = { opId: '3', type: 'setLog', date: '2026-12-15', activityId: 'fajr', value: 1 };
  call({ action: 'batch', token, ops: [op] }); call({ action: 'batch', token, ops: [op] });
  assert.strictEqual(sheets.App_Logs.getLastRow(), 6 - 1);
});
test('unticking writes 0, never deletes', () => {
  const r = call({ action: 'batch', token, ops: [{ opId: '4', type: 'setLog', date: '2026-12-15', activityId: 'fajr', value: 0 }] });
  assert.strictEqual(r.logs['2026-12-15'].fajr, 0); assert.strictEqual(sheets.App_Logs.getLastRow(), 5);
});
test('pause and un-pause a day', () => {
  let r = call({ action: 'batch', token, ops: [{ opId: '5', type: 'setPause', date: '2026-12-14', paused: true }] });
  assert.strictEqual(r.pauses['2026-12-14'], true); assert.strictEqual(sheets.App_Pauses.cells[2][1].v, true);
  r = call({ action: 'batch', token, ops: [{ opId: '6', type: 'setPause', date: '2026-12-14', paused: false }] });
  assert.strictEqual(r.pauses['2026-12-14'], undefined); assert.strictEqual(sheets.App_Pauses.cells[2][1].v, false);
  assert.strictEqual(sheets.App_Pauses.getLastRow(), 3);
  assert.strictEqual(r.pauses['2026-11-02'], true, 'old pause kept');
});
test('un-pausing a never-paused day writes nothing', () => {
  call({ action: 'batch', token, ops: [{ opId: '7', type: 'setPause', date: '2026-12-01', paused: false }] });
  assert.strictEqual(sheets.App_Pauses.getLastRow(), 3);
});
test('add activity → appended with ActiveFrom, time stored as time', () => {
  const r = call({ action: 'batch', token, ops: [{ opId: '8', type: 'saveActivity', activity: { id: 'new-1', name: 'Stretch', time: '21:15', type: 'regular', details: '10 min', group: 'wellness', days: 'all', order: 100, activeFrom: '2026-12-15' } }] });
  const a = r.activities.find((x) => x.id === 'new-1');
  assert.deepStrictEqual([a.name, a.time, a.activeFrom, a.archivedFrom, a.order], ['Stretch', '21:15', '2026-12-15', '', 100]);
  const row = sheets.App_Activities.cells[21]; assert.ok(row[2].v instanceof Date); assert.ok(row[5].v instanceof Date);
});
test('re-sending the same add does not duplicate', () => {
  call({ action: 'batch', token, ops: [{ opId: '9', type: 'saveActivity', activity: { id: 'new-1', name: 'Stretch', time: '21:15', type: 'regular', group: 'wellness', days: 'all', order: 100, activeFrom: '2026-12-15' } }] });
  assert.strictEqual(sheets.App_Activities.getLastRow(), 22);
});
test('edit activity keeps ID/ActiveFrom', () => {
  const r = call({ action: 'batch', token, ops: [{ opId: '10', type: 'saveActivity', activity: { id: 'walk', name: 'Daily walk', time: '17:15', type: 'regular', details: '1 hour', group: 'wellness', days: 'all', order: 10 } }] });
  const w = r.activities.find((x) => x.id === 'walk'); assert.strictEqual(w.time, '17:15'); assert.strictEqual(w.details, '1 hour'); assert.strictEqual(w.activeFrom, '');
});
test('archive and restore', () => {
  let r = call({ action: 'batch', token, ops: [{ opId: '11', type: 'archiveActivity', id: 'new-1', date: '2026-12-16' }] });
  assert.strictEqual(r.activities.find((x) => x.id === 'new-1').archivedFrom, '2026-12-16');
  r = call({ action: 'batch', token, ops: [{ opId: '12', type: 'restoreActivity', id: 'new-1' }] });
  assert.strictEqual(r.activities.find((x) => x.id === 'new-1').archivedFrom, '');
  assert.strictEqual(sheets.App_Activities.getLastRow(), 22, 'no rows removed');
});
test('bad ops are rejected individually; good ops in same batch still apply', () => {
  const r = call({ action: 'batch', token, ops: [
    { opId: 'a', type: 'setLog', date: 'not-a-date', activityId: 'x', value: 1 },
    { opId: 'b', type: 'archiveActivity', id: 'missing', date: '2026-12-15' },
    { opId: 'c', type: 'setLog', date: '2026-12-15', activityId: 'dhuhr', value: 1 }] });
  assert.deepStrictEqual(r.results.map((x) => x.ok), [false, false, true]);
  assert.strictEqual(r.logs['2026-12-15'].dhuhr, 1);
});
test('columns found by header name (reordered sheet still works)', () => {
  const sh = sheets.App_Logs; sh.cells.forEach((row) => row.reverse());
  const r = call({ action: 'load', token }); assert.strictEqual(r.logs['2026-11-03'].reading, 1);
  sh.cells.forEach((row) => row.reverse());
});
test('original rows untouched except intended edits', () => {
  const a = snapshot('App_Activities');
  for (let i = 0; i < 21; i++) if (i !== 10) assert.deepStrictEqual(a[i], before.a[i], 'row ' + i);
  const l = snapshot('App_Logs'); assert.deepStrictEqual(l.slice(0, 3), before.l.slice(0, 3));
});
test('skip work adds SkipWork column once and toggles', () => {
  let r = call({ action: 'batch', token, ops: [{ opId: 's1', type: 'setSkipWork', date: '2026-12-16', skip: true }] });
  assert.strictEqual(r.skipWork['2026-12-16'], true);
  assert.strictEqual(display(sheets.App_Pauses.cells[0][3]), 'SkipWork');
  const n = sheets.App_Pauses.getLastRow();
  r = call({ action: 'batch', token, ops: [{ opId: 's2', type: 'setSkipWork', date: '2026-12-16', skip: false }] });
  assert.strictEqual(r.skipWork['2026-12-16'], undefined); assert.strictEqual(sheets.App_Pauses.getLastRow(), n);
  r = call({ action: 'batch', token, ops: [{ opId: 's3', type: 'setSkipWork', date: '2026-11-02', skip: true }] });
  assert.strictEqual(r.pauses['2026-11-02'], true, 'existing pause kept'); assert.strictEqual(r.skipWork['2026-11-02'], true);
  assert.strictEqual(sheets.App_Pauses.cells[0].filter((c) => c.v === 'SkipWork').length, 1);
});
console.log(pass + ' passed');
