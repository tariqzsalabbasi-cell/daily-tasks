/**
 * Daily Tasks – data API for the standalone PWA.
 *
 * This is a SEPARATE Apps Script project (not the one bound to your sheet),
 * so your existing app keeps working untouched as a fallback.
 * It only returns JSON (ContentService), so Google never shows the
 * "created by a Google Apps Script user" banner.
 *
 * Safety rules built in:
 *  - Never deletes rows or sheets.
 *  - Logs/pauses are upserted by (Date, ActivityID) / Date.
 *  - Activities are "archived" by setting ArchivedFrom, never removed.
 *  - Every write is serialised with LockService.
 *  - Columns are found by header name, so column order doesn't matter.
 */

var SPREADSHEET_ID = '1YzAK0p24tLeOEK858PYcu2SHqki2IqJae3Np22F6yfE';
var SHEETS = { activities: 'App_Activities', logs: 'App_Logs', pauses: 'App_Pauses' };
var ACTIVITY_FIELDS = ['ID', 'Name', 'Time', 'Type', 'Details', 'ActiveFrom', 'ArchivedFrom', 'Order', 'Group', 'Days'];
var API_VERSION = 1;

/* ---------- one-time setup: run this once from the editor ---------- */
function setup() {
  var props = PropertiesService.getScriptProperties();
  var token = props.getProperty('API_TOKEN');
  if (!token) {
    token = Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '').slice(0, 8);
    props.setProperty('API_TOKEN', token);
  }
  // Touch the spreadsheet so Google asks for permission now.
  var ss = SpreadsheetApp.openById(SPREADSHEET_ID);
  Logger.log('Connected to: ' + ss.getName());
  Logger.log('YOUR APP TOKEN (copy this into the app): ' + token);
  return token;
}

/* ---------- HTTP entry points ---------- */
function doGet(e) {
  return handle_(e && e.parameter ? e.parameter : {});
}

function doPost(e) {
  var body = {};
  try {
    body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
  } catch (err) {
    return json_({ ok: false, error: 'Bad JSON' });
  }
  return handle_(body);
}

function handle_(req) {
  try {
    var expected = PropertiesService.getScriptProperties().getProperty('API_TOKEN');
    if (!expected) return json_({ ok: false, error: 'Server not set up. Run setup() in Apps Script.' });
    if (!req.token || String(req.token) !== expected) return json_({ ok: false, error: 'Invalid token', code: 'AUTH' });

    var action = req.action || 'load';
    if (action === 'ping') return json_({ ok: true, version: API_VERSION });
    if (action === 'load') return json_(load_());
    if (action === 'batch') {
      var ops = req.ops || [];
      var lock = LockService.getScriptLock();
      lock.waitLock(20000);
      var results = [];
      try {
        var ctx = context_();
        for (var i = 0; i < ops.length; i++) {
          try {
            applyOp_(ctx, ops[i]);
            results.push({ id: ops[i].opId, ok: true });
          } catch (err) {
            results.push({ id: ops[i].opId, ok: false, error: String(err && err.message || err) });
          }
        }
        SpreadsheetApp.flush();
      } finally {
        lock.releaseLock();
      }
      var state = load_();
      state.results = results;
      return json_(state);
    }
    return json_({ ok: false, error: 'Unknown action: ' + action });
  } catch (err) {
    return json_({ ok: false, error: String(err && err.message || err) });
  }
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

/* ---------- reading ---------- */
function context_() {
  var ss = SpreadsheetApp.openById(SPREADSHEET_ID);
  return { ss: ss, tz: ss.getSpreadsheetTimeZone() };
}

function sheet_(ctx, name) {
  var sh = ctx.ss.getSheetByName(name);
  if (!sh) throw new Error('Missing sheet tab: ' + name);
  return sh;
}

/** Returns {headers, idx, raw, disp} for a sheet. */
function table_(ctx, name) {
  var sh = sheet_(ctx, name);
  var lastRow = sh.getLastRow();
  var lastCol = sh.getLastColumn();
  if (lastRow < 1 || lastCol < 1) throw new Error('Sheet has no header row: ' + name);
  var range = sh.getRange(1, 1, lastRow, lastCol);
  var raw = range.getValues();
  var disp = range.getDisplayValues();
  var headers = raw[0].map(function (h) { return String(h).trim(); });
  var idx = {};
  headers.forEach(function (h, i) { if (h) idx[h] = i; });
  return { sheet: sh, headers: headers, idx: idx, raw: raw, disp: disp };
}

function col_(t, name) {
  if (!(name in t.idx)) throw new Error('Missing column "' + name + '" in ' + t.sheet.getName());
  return t.idx[name];
}

function normDate_(ctx, raw, disp) {
  if (raw === '' || raw === null || raw === undefined) return '';
  var d = String(disp).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(d)) return d;
  if (Object.prototype.toString.call(raw) === '[object Date]' && !isNaN(raw)) {
    return Utilities.formatDate(raw, ctx.tz, 'yyyy-MM-dd');
  }
  var m = String(raw).match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return m[1] + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[3]).slice(-2);
  return d;
}

/** Normalises a time cell to "H:mm" (24h) using the displayed text. */
function normTime_(disp) {
  var s = String(disp).trim();
  if (!s) return '';
  var m = s.match(/^(\d{1,2}):(\d{2})(?::\d{2})?\s*([AaPp][Mm])?$/);
  if (!m) return s;
  var h = parseInt(m[1], 10);
  var ap = m[3] ? m[3].toUpperCase() : '';
  if (ap === 'PM' && h < 12) h += 12;
  if (ap === 'AM' && h === 12) h = 0;
  return h + ':' + m[2];
}

function bool_(v) {
  if (v === true) return true;
  var s = String(v).trim().toUpperCase();
  return s === 'TRUE' || s === '1' || s === 'YES';
}

function load_() {
  var ctx = context_();
  var a = table_(ctx, SHEETS.activities);
  var activities = [];
  for (var r = 1; r < a.raw.length; r++) {
    var row = a.raw[r], drow = a.disp[r];
    var id = String(row[col_(a, 'ID')]).trim();
    if (!id) continue;
    activities.push({
      id: id,
      name: String(row[col_(a, 'Name')]),
      time: normTime_(drow[col_(a, 'Time')]),
      type: String(row[col_(a, 'Type')]).trim() || 'regular',
      details: String(row[col_(a, 'Details')]),
      activeFrom: normDate_(ctx, row[col_(a, 'ActiveFrom')], drow[col_(a, 'ActiveFrom')]),
      archivedFrom: normDate_(ctx, row[col_(a, 'ArchivedFrom')], drow[col_(a, 'ArchivedFrom')]),
      order: Number(row[col_(a, 'Order')]) || 0,
      group: String(row[col_(a, 'Group')]).trim() || 'other',
      days: String(row[col_(a, 'Days')]).trim() || 'all'
    });
  }

  var l = table_(ctx, SHEETS.logs);
  var logs = {};
  for (var i = 1; i < l.raw.length; i++) {
    var date = normDate_(ctx, l.raw[i][col_(l, 'Date')], l.disp[i][col_(l, 'Date')]);
    var aid = String(l.raw[i][col_(l, 'ActivityID')]).trim();
    if (!date || !aid) continue;
    var v = Number(l.raw[i][col_(l, 'Value')]) || 0;
    (logs[date] = logs[date] || {})[aid] = v;
  }

  var p = table_(ctx, SHEETS.pauses);
  var pauses = {}, skipWork = {};
  var hasSkip = ('SkipWork' in p.idx);
  for (var j = 1; j < p.raw.length; j++) {
    var pd = normDate_(ctx, p.raw[j][col_(p, 'Date')], p.disp[j][col_(p, 'Date')]);
    if (!pd) continue;
    if (bool_(p.raw[j][col_(p, 'Paused')])) pauses[pd] = true; else delete pauses[pd];
    if (hasSkip) { if (bool_(p.raw[j][p.idx.SkipWork])) skipWork[pd] = true; else delete skipWork[pd]; }
  }

  return { ok: true, version: API_VERSION, tz: ctx.tz, activities: activities, logs: logs, pauses: pauses, skipWork: skipWork, serverTime: new Date().toISOString() };
}

/* ---------- writing ---------- */
function isDate_(s) { return /^\d{4}-\d{2}-\d{2}$/.test(String(s || '')); }
function isTime_(s) { return /^\d{1,2}:\d{2}$/.test(String(s || '')); }

function applyOp_(ctx, op) {
  switch (op.type) {
    case 'setLog': return setLog_(ctx, op);
    case 'setPause': return setPause_(ctx, op);
    case 'setSkipWork': return setSkipWork_(ctx, op);
    case 'saveActivity': return saveActivity_(ctx, op.activity || {});
    case 'archiveActivity': return setArchived_(ctx, op.id, op.date);
    case 'restoreActivity': return setArchived_(ctx, op.id, '');
    default: throw new Error('Unknown op ' + op.type);
  }
}

/** Writes one row's cells; dates get a yyyy-mm-dd date format, UpdatedAt stays text. */
function writeCells_(t, rowNum, values) {
  Object.keys(values).forEach(function (name) {
    var cell = t.sheet.getRange(rowNum, col_(t, name) + 1);
    var v = values[name];
    if (name === 'UpdatedAt') cell.setNumberFormat('@');
    if ((name === 'Date' || name === 'ActiveFrom' || name === 'ArchivedFrom') && v !== '') cell.setNumberFormat('yyyy-mm-dd');
    if (name === 'Time' && v !== '') cell.setNumberFormat('h:mm');
    cell.setValue(v);
  });
}

function setLog_(ctx, op) {
  if (!isDate_(op.date)) throw new Error('Bad date');
  if (!op.activityId) throw new Error('Missing activityId');
  var value = Number(op.value) ? 1 : 0;
  var t = table_(ctx, SHEETS.logs);
  var cD = col_(t, 'Date'), cA = col_(t, 'ActivityID');
  var stamp = op.at || new Date().toISOString();
  for (var r = t.raw.length - 1; r >= 1; r--) {
    if (String(t.raw[r][cA]).trim() === op.activityId && normDate_(ctx, t.raw[r][cD], t.disp[r][cD]) === op.date) {
      writeCells_(t, r + 1, { Value: value, UpdatedAt: stamp });
      return;
    }
  }
  appendRow_(t, { Date: op.date, ActivityID: op.activityId, Value: value, UpdatedAt: stamp });
}

function setPause_(ctx, op) {
  if (!isDate_(op.date)) throw new Error('Bad date');
  var t = table_(ctx, SHEETS.pauses);
  var cD = col_(t, 'Date');
  var stamp = op.at || new Date().toISOString();
  for (var r = t.raw.length - 1; r >= 1; r--) {
    if (normDate_(ctx, t.raw[r][cD], t.disp[r][cD]) === op.date) {
      writeCells_(t, r + 1, { Paused: !!op.paused, UpdatedAt: stamp });
      return;
    }
  }
  if (!op.paused) return; // nothing to un-pause
  appendRow_(t, { Date: op.date, Paused: true, UpdatedAt: stamp });
}

/** "Skip work" (annual leave / public holiday): stored in an extra SkipWork column of App_Pauses. */
function setSkipWork_(ctx, op) {
  if (!isDate_(op.date)) throw new Error('Bad date');
  var t = table_(ctx, SHEETS.pauses);
  if (!('SkipWork' in t.idx)) {
    t.sheet.getRange(1, t.headers.length + 1).setValue('SkipWork');
    t = table_(ctx, SHEETS.pauses);
  }
  var cD = col_(t, 'Date');
  var stamp = op.at || new Date().toISOString();
  for (var r = t.raw.length - 1; r >= 1; r--) {
    if (normDate_(ctx, t.raw[r][cD], t.disp[r][cD]) === op.date) {
      writeCells_(t, r + 1, { SkipWork: !!op.skip, UpdatedAt: stamp });
      return;
    }
  }
  if (!op.skip) return;
  appendRow_(t, { Date: op.date, Paused: false, SkipWork: true, UpdatedAt: stamp });
}

function appendRow_(t, values) {
  var rowNum = t.sheet.getLastRow() + 1;
  writeCells_(t, rowNum, values);
}

function findActivityRow_(t, id) {
  var cI = col_(t, 'ID');
  for (var r = 1; r < t.raw.length; r++) {
    if (String(t.raw[r][cI]).trim() === String(id)) return r + 1;
  }
  return 0;
}

function saveActivity_(ctx, a) {
  if (!a.id) throw new Error('Missing activity id');
  if (!String(a.name || '').trim()) throw new Error('Name is required');
  if (a.time && !isTime_(a.time)) throw new Error('Time must be H:mm');
  var t = table_(ctx, SHEETS.activities);
  var values = {
    Name: String(a.name).trim(),
    Time: a.time || '',
    Type: a.type || 'regular',
    Details: a.details || '',
    Order: Number(a.order) || 0,
    Group: a.group || 'other',
    Days: a.days || 'all'
  };
  var row = findActivityRow_(t, a.id);
  if (row) {
    writeCells_(t, row, values);
  } else {
    values.ID = a.id;
    values.ActiveFrom = isDate_(a.activeFrom) ? a.activeFrom : '';
    values.ArchivedFrom = '';
    appendRow_(t, values);
  }
}

function setArchived_(ctx, id, date) {
  if (date && !isDate_(date)) throw new Error('Bad date');
  var t = table_(ctx, SHEETS.activities);
  var row = findActivityRow_(t, id);
  if (!row) throw new Error('Activity not found: ' + id);
  writeCells_(t, row, { ArchivedFrom: date || '' });
}
