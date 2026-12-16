// Minimal Google Apps Script emulator used to test apps-script/Code.gs.
// Behaves like Sheets for the pieces Code.gs uses: typed cells, number formats,
// "typed-input" parsing on setValue, and display values.
const fs = require('fs');
const vm = require('vm');
const path = require('path');

function isDate(v) { return Object.prototype.toString.call(v) === '[object Date]'; }
const pad = (n) => String(n).padStart(2, '0');

class Cell { constructor(v = '', fmt = '') { this.v = v; this.fmt = fmt; } }

class Sheet {
  constructor(name, rows) { this.name = name; this.cells = rows.map((r) => r.map((c) => (c instanceof Cell ? c : new Cell(c)))); }
  getName() { return this.name; }
  getLastRow() { for (let r = this.cells.length - 1; r >= 0; r--) if (this.cells[r].some((c) => c.v !== '')) return r + 1; return 0; }
  getLastColumn() { let m = 0; this.cells.forEach((r) => r.forEach((c, i) => { if (c.v !== '') m = Math.max(m, i + 1); })); return m; }
  cell(r, c) { while (this.cells.length < r) this.cells.push([]); const row = this.cells[r - 1]; while (row.length < c) row.push(new Cell()); return row[c - 1]; }
  getRange(r, c, nr = 1, nc = 1) { return new Range(this, r, c, nr, nc); }
}

function display(cell) {
  const v = cell.v;
  if (v === '' || v === null) return '';
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
  if (isDate(v)) {
    if (cell.fmt === 'h:mm') return v.getHours() + ':' + pad(v.getMinutes());
    if (cell.fmt === 'yyyy-mm-dd' || !cell.fmt) return v.getFullYear() + '-' + pad(v.getMonth() + 1) + '-' + pad(v.getDate());
    return (v.getMonth() + 1) + '/' + v.getDate() + '/' + v.getFullYear();
  }
  return String(v);
}

function parseTyped(v, fmt) {
  if (typeof v !== 'string' || fmt === '@') return v;
  let m;
  if ((m = v.match(/^(\d{4})-(\d{2})-(\d{2})$/))) return new Date(+m[1], +m[2] - 1, +m[3]);
  if ((m = v.match(/^(\d{1,2}):(\d{2})$/))) return new Date(1899, 11, 30, +m[1], +m[2]);
  if (/^-?\d+(\.\d+)?$/.test(v)) return Number(v);
  if (/^(TRUE|FALSE)$/i.test(v)) return v.toUpperCase() === 'TRUE';
  return v;
}

class Range {
  constructor(sh, r, c, nr, nc) { Object.assign(this, { sh, r, c, nr, nc }); }
  each(fn) { const out = []; for (let i = 0; i < this.nr; i++) { const row = []; for (let j = 0; j < this.nc; j++) row.push(fn(this.sh.cell(this.r + i, this.c + j))); out.push(row); } return out; }
  getValues() { return this.each((c) => (isDate(c.v) ? new Date(c.v) : c.v)); }
  getDisplayValues() { return this.each(display); }
  setNumberFormat(f) { this.each((c) => { c.fmt = f; }); return this; }
  setValue(v) { const c = this.sh.cell(this.r, this.c); if (c.fmt === 'h:mm' || c.fmt === 'yyyy-mm-dd' || c.fmt === '@' || !c.fmt) {} c.v = v === '' ? '' : parseTyped(v, c.fmt); if (isDate(c.v) && !c.fmt) c.fmt = c.v.getFullYear() === 1899 ? 'h:mm' : 'yyyy-mm-dd'; return this; }
  setValues(vals) { vals.forEach((row, i) => row.forEach((v, j) => this.sh.getRange(this.r + i, this.c + j).setValue(v))); return this; }
}

function makeEnv(sheets) {
  const props = {};
  const ss = {
    getName: () => 'Daily Tasks',
    getSpreadsheetTimeZone: () => 'Asia/Bahrain',
    getSheetByName: (n) => sheets[n] || null,
  };
  const env = {
    SpreadsheetApp: { openById: () => ss, flush: () => {} },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => (k in props ? props[k] : null), setProperty: (k, v) => { props[k] = v; } }) },
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    ContentService: { MimeType: { JSON: 'json' }, createTextOutput: (t) => ({ text: t, setMimeType() { return this; }, getContent() { return this.text; } }) },
    Utilities: {
      getUuid: () => require('crypto').randomUUID(),
      formatDate: (d, tz, f) => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()),
    },
    Logger: { log: () => {} },
    console,
  };
  vm.createContext(env);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../apps-script/Code.gs'), 'utf8'), env);
  return { env, sheets, props };
}

// Seed that mirrors the real sheet's cell TYPES (dates/times as real date values, booleans, numbers).
function seedFromReal() {
  const T = (h, m) => new Cell(new Date(1899, 11, 30, h, m), 'h:mm');
  const D = (s) => new Cell(new Date(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10)), 'yyyy-mm-dd');
  const acts = [
    ['fajr', 'Fajr', T(3, 30), 'prayer', 'Prayer 1/5', '', '', 1, 'religious', 'all'],
    ['wake', 'Wake up', T(6, 0), 'info', '', '', '', 2, 'routine', 'all'],
    ['work-start', 'Work starts', T(7, 30), 'info', '', '', '', 3, 'routine', 'all'],
    ['meal1', 'Meal 1', T(9, 0), 'regular', '10-minute walk after meal', '', '', 4, 'wellness', 'all'],
    ['dhuhr', 'Dhuhr', T(12, 0), 'prayer', 'Prayer 2/5', '', '', 5, 'religious', 'all'],
    ['meal2', 'Meal 2', T(12, 30), 'regular', '10-minute walk after meal', '', '', 6, 'wellness', 'all'],
    ['asr', 'Asr', T(15, 0), 'prayer', 'Prayer 3/5', '', '', 7, 'religious', 'all'],
    ['work-end', 'Work ends', T(15, 30), 'info', '', '', '', 8, 'routine', 'weekday'],
    ['workout', 'Workout', T(16, 30), 'regular', '30 minutes', '', '', 9, 'wellness', 'all'],
    ['walk', 'Daily walk', T(17, 0), 'regular', '1 hour · 10,000 steps', '', '', 10, 'wellness', 'all'],
    ['meal3', 'Meal 3', T(18, 0), 'regular', '', '', '', 11, 'wellness', 'all'],
    ['maghrib', 'Maghrib', T(18, 30), 'prayer', 'Prayer 4/5', '', '', 12, 'religious', 'all'],
    ['zeyad', 'Play with Zeyad', T(19, 0), 'regular', '30 minutes', '', '', 13, 'family', 'all'],
    ['reading', 'Read', T(19, 30), 'regular', '30 minutes', '', '', 14, 'growth', 'all'],
    ['isha', 'Isha', T(20, 0), 'prayer', 'Prayer 5/5', '', '', 15, 'religious', 'all'],
    ['quran', 'Quran', T(20, 0), 'regular', '', '', '', 16, 'religious', 'all'],
    ['witr', 'Witr', T(20, 0), 'regular', '', '', '', 17, 'religious', 'all'],
    ['family', 'Free / family time', T(20, 30), 'info', '', '', '', 18, 'family', 'all'],
    ['sleep', 'Sleep', T(22, 0), 'info', '', '', '', 19, 'routine', 'all'],
    ['36e0cb79-4092-4ede-a897-9aec910ad1c4', 'test', T(12, 0), 'regular', '', D('2026-11-03'), new Cell('', 'yyyy-mm-dd'), 99, 'other', 'all'],
  ];
  return {
    App_Activities: new Sheet('App_Activities', [['ID', 'Name', 'Time', 'Type', 'Details', 'ActiveFrom', 'ArchivedFrom', 'Order', 'Group', 'Days'], ...acts]),
    App_Logs: new Sheet('App_Logs', [['Date', 'ActivityID', 'Value', 'UpdatedAt'],
      [D('2026-11-03'), 'reading', 1, '2026-11-03T13:21:14.391Z'],
      [D('2026-11-03'), 'dhuhr', 1, '2026-11-03T13:20:06.869Z'],
      [D('2026-11-03'), 'asr', 0, '2026-11-03T13:16:39.263Z']]),
    App_Pauses: new Sheet('App_Pauses', [['Date', 'Paused', 'UpdatedAt'], [D('2026-11-02'), true, '2026-11-03T13:21:42.337Z']]),
  };
}

module.exports = { makeEnv, seedFromReal, Sheet, Cell, display };
