/* Daily Tasks PWA – vanilla JS, no build step. */
(function () {
  'use strict';

  var APP_VERSION = '1.2.1';
  var LS = { conf: 'dt_conf', state: 'dt_state', outbox: 'dt_outbox', prefs: 'dt_prefs', meta: 'dt_meta' };
  var DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  var GROUP_COLORS = ['religious', 'routine', 'wellness', 'family', 'growth', 'other'];
  var CHECKABLE = { prayer: true, regular: true };

  /* ---------------- storage ---------------- */
  function lsGet(k, d) { try { var v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } }
  function lsSet(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { toast('Storage full – could not save locally'); } }

  var conf = lsGet(LS.conf, { url: '', token: '' });
  // v1.2.1: the data API moved into the Daily Tasks sheet's own script. Same token, new address.
  var OLD_API_ID = 'AKfycbxmVRuNuO5ifDMbHjdnp2gmAX6RAbGwXmncJCl5d6Jcoqxf_LMyEt2Ozlnp7Wx9iPQs';
  var NEW_API_URL = 'https://script.google.com/macros/s/AKfycbzkv0eNvpIgLD6MaKMd9be1lrc_1M8GBcESoIN3mWmMUjYAe_Xc4xsfTupfV0MB_OWE/exec';
  if (conf.url && conf.url.indexOf(OLD_API_ID) !== -1) { conf.url = NEW_API_URL; lsSet(LS.conf, conf); }
  var prefs = lsGet(LS.prefs, { weekend: [5, 6] }); // Fri, Sat
  var server = lsGet(LS.state, null);               // last state confirmed by the sheet
  var outbox = lsGet(LS.outbox, []);                // changes not yet written to the sheet
  var meta = lsGet(LS.meta, { lastSync: null, lastError: null });

  /* ---------------- dates ---------------- */
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function iso(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  function parseIso(s) { var p = s.split('-'); return new Date(+p[0], +p[1] - 1, +p[2]); }
  function addDays(s, n) { var d = parseIso(s); d.setDate(d.getDate() + n); return iso(d); }
  function todayIso() { return iso(new Date()); }
  function prettyDate(s) { var d = parseIso(s); return DAY_NAMES[d.getDay()] + ', ' + d.getDate() + ' ' + MONTHS[d.getMonth()]; }
  function minutes(t) { var m = /^(\d{1,2}):(\d{2})/.exec(t || ''); return m ? (+m[1]) * 60 + (+m[2]) : 24 * 60; }
  function time12(t) {
    var m = /^(\d{1,2}):(\d{2})/.exec(t || ''); if (!m) return t || '';
    var h = +m[1], ap = h >= 12 ? 'PM' : 'AM'; h = h % 12 || 12; return h + ':' + m[2] + ' ' + ap;
  }
  function uuid() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (c) {
      var r = Math.random() * 16 | 0; return (c === 'x' ? r : (r & 3 | 8)).toString(16);
    });
  }

  /* ---------------- state = server + pending changes ---------------- */
  function clone(o) { return JSON.parse(JSON.stringify(o)); }
  function emptyState() { return { activities: [], logs: {}, pauses: {}, skipWork: {} }; }

  function applyOp(st, op) {
    if (op.type === 'setLog') {
      (st.logs[op.date] = st.logs[op.date] || {})[op.activityId] = op.value ? 1 : 0;
    } else if (op.type === 'setPause') {
      if (op.paused) st.pauses[op.date] = true; else delete st.pauses[op.date];
    } else if (op.type === 'setSkipWork') {
      if (op.skip) st.skipWork[op.date] = true; else delete st.skipWork[op.date];
    } else if (op.type === 'saveActivity') {
      var a = op.activity, found = false;
      st.activities.forEach(function (x, i) {
        if (x.id === a.id) { found = true; st.activities[i] = Object.assign({}, x, a, { activeFrom: x.activeFrom, archivedFrom: x.archivedFrom }); }
      });
      if (!found) st.activities.push(Object.assign({ archivedFrom: '' }, a));
    } else if (op.type === 'archiveActivity' || op.type === 'restoreActivity') {
      st.activities.forEach(function (x) { if (x.id === op.id) x.archivedFrom = op.type === 'archiveActivity' ? op.date : ''; });
    }
    return st;
  }
  function view() { var st = clone(server || emptyState()); st.skipWork = st.skipWork || {}; outbox.forEach(function (op) { applyOp(st, op); }); return st; }

  function queue(op) {
    op.opId = uuid(); op.at = new Date().toISOString();
    // Collapse repeated taps on the same thing into one write.
    outbox = outbox.filter(function (o) {
      if (o.inFlight) return true;
      if (op.type === 'setLog' && o.type === 'setLog') return !(o.date === op.date && o.activityId === op.activityId);
      if (op.type === 'setPause' && o.type === 'setPause') return o.date !== op.date;
      if (op.type === 'setSkipWork' && o.type === 'setSkipWork') return o.date !== op.date;
      return true;
    });
    outbox.push(op);
    lsSet(LS.outbox, outbox);
    render();
    scheduleSync(700);
  }

  /* ---------------- activity rules ---------------- */
  function dayMatches(days, dateStr) {
    var d = parseIso(dateStr).getDay();
    var isWeekend = prefs.weekend.indexOf(d) !== -1;
    var v = String(days || 'all').toLowerCase().trim();
    if (v === '' || v === 'all' || v === 'daily' || v === 'everyday') return true;
    if (v === 'weekday' || v === 'weekdays') return !isWeekend;
    if (v === 'weekend' || v === 'weekends') return isWeekend;
    var parts = v.split(/[\s,;]+/);
    return parts.some(function (p) { return p && DAY_NAMES[d].toLowerCase().indexOf(p.slice(0, 3)) === 0; });
  }
  function activeOn(a, dateStr) {
    if (a.activeFrom && dateStr < a.activeFrom) return false;
    if (a.archivedFrom && dateStr >= a.archivedFrom) return false;
    return dayMatches(a.days, dateStr);
  }
  // "Work starts" / "Work ends" are hidden on skip-work days (annual leave, public holidays)
  function isWork(a) { return /^work[-\s]?(start|end)/i.test(a.id) || /^work (starts|ends)$/i.test(String(a.name).trim()); }
  function sortActs(list) {
    return list.slice().sort(function (a, b) { return (a.order - b.order) || (minutes(a.time) - minutes(b.time)) || a.name.localeCompare(b.name); });
  }
  function dayStats(st, dateStr) {
    var acts = st.activities.filter(function (a) { return CHECKABLE[a.type] && activeOn(a, dateStr); });
    var log = st.logs[dateStr] || {};
    var done = acts.filter(function (a) { return log[a.id] === 1; }).length;
    var prayers = acts.filter(function (a) { return a.type === 'prayer'; });
    var pDone = prayers.filter(function (a) { return log[a.id] === 1; }).length;
    return { total: acts.length, done: done, pct: acts.length ? done / acts.length : 0, prayers: prayers.length, prayersDone: pDone, paused: !!st.pauses[dateStr] };
  }

  /* ---------------- network ---------------- */
  var syncTimer = null, syncing = false, retryDelay = 4000, status = 'ok';

  function api(body) {
    if (!conf.url || !conf.token) return Promise.reject(new Error('NOT_CONFIGURED'));
    body.token = conf.token;
    var ctrl = window.AbortController ? new AbortController() : null;
    var t = setTimeout(function () { if (ctrl) ctrl.abort(); }, 30000);
    return fetch(conf.url, {
      method: 'POST', redirect: 'follow', cache: 'no-store',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(body), signal: ctrl ? ctrl.signal : undefined
    }).then(function (r) {
      clearTimeout(t);
      return r.text().then(function (txt) {
        var data;
        try { data = JSON.parse(txt); } catch (e) {
          throw new Error('The API URL did not return data. Check the URL and that the deployment allows "Anyone".');
        }
        if (!data.ok) { var err = new Error(data.error || 'Server error'); err.code = data.code; err.fatal = true; throw err; }
        return data;
      });
    }, function (e) { clearTimeout(t); throw new Error(e && e.name === 'AbortError' ? 'Request timed out' : 'No connection'); });
  }

  function acceptServer(data) {
    server = { activities: data.activities, logs: data.logs, pauses: data.pauses, skipWork: data.skipWork || {} };
    lsSet(LS.state, server);
    meta.lastSync = new Date().toISOString(); meta.lastError = null; lsSet(LS.meta, meta);
  }

  function scheduleSync(ms) { clearTimeout(syncTimer); syncTimer = setTimeout(function () { sync().catch(function () {}); }, ms || 0); }

  function sync() {
    if (syncing) return Promise.resolve();
    if (!conf.url || !conf.token) { setStatus('error'); return Promise.resolve(); }
    if (navigator.onLine === false) { setStatus('offline'); return Promise.resolve(); }
    syncing = true; setStatus('busy');
    var batch = outbox.slice();
    batch.forEach(function (o) { o.inFlight = true; });
    var req = batch.length ? { action: 'batch', ops: batch.map(function (o) { var c = Object.assign({}, o); delete c.inFlight; return c; }) } : { action: 'load' };
    return api(req).then(function (data) {
      var sent = {}; batch.forEach(function (o) { sent[o.opId] = true; });
      var failed = (data.results || []).filter(function (r) { return !r.ok; });
      outbox = outbox.filter(function (o) { return !sent[o.opId]; });
      lsSet(LS.outbox, outbox);
      acceptServer(data);
      retryDelay = 4000;
      if (failed.length) toast('Some changes were rejected: ' + failed[0].error);
      syncing = false;
      setStatus(outbox.length ? 'pending' : 'ok');
      render();
      if (outbox.length) scheduleSync(300);
    }, function (err) {
      outbox.forEach(function (o) { delete o.inFlight; });
      syncing = false;
      meta.lastError = err.message; lsSet(LS.meta, meta);
      if (err.fatal || /did not return data/.test(err.message) || err.message === 'NOT_CONFIGURED') {
        setStatus('error');
        if (err.code === 'AUTH') toast('Token rejected – check Settings');
      } else {
        setStatus(navigator.onLine === false ? 'offline' : (outbox.length ? 'pending' : 'offline'));
        scheduleSync(retryDelay); retryDelay = Math.min(retryDelay * 2, 120000);
      }
      renderSettings();
      throw err;
    });
  }

  function setStatus(s) {
    status = s;
    var el = $('#sync-status'), lbl = el.querySelector('.label');
    el.className = 'sync ' + (s === 'busy' ? 'busy ' + (outbox.length ? 'pending' : '') : s);
    var n = outbox.length;
    lbl.textContent = s === 'busy' ? 'Syncing…' : s === 'offline' ? (n ? 'Offline · ' + n + ' to sync' : 'Offline') :
      s === 'pending' ? n + ' to sync' : s === 'error' ? (conf.url ? 'Sync error – tap' : 'Not connected') : 'Synced';
  }

  /* ---------------- UI helpers ---------------- */
  function $(s) { return document.querySelector(s); }
  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  var toastTimer;
  function toast(msg) { var t = $('#toast'); t.textContent = msg; t.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(function () { t.hidden = true; }, 3200); }
  function groupVar(g) { return 'var(--g-' + (GROUP_COLORS.indexOf(g) !== -1 ? g : 'other') + ')'; }
  function confirmBox(text, okLabel) {
    return new Promise(function (resolve) {
      var d = $('#dlg-confirm'); $('#confirm-text').textContent = text; $('#confirm-ok').textContent = okLabel || 'OK';
      d.returnValue = ''; d.showModal();
      d.addEventListener('close', function h() { d.removeEventListener('close', h); resolve(d.returnValue === 'ok'); });
    });
  }

  var current = { view: 'today', date: todayIso() };

  /* ---------------- render: today ---------------- */
  function renderToday() {
    var st = view(), date = current.date, isToday = date === todayIso();
    var s = dayStats(st, date);
    $('#ring-fg').style.strokeDasharray = (s.pct * 100).toFixed(1) + ' 100';
    $('#ring-pct').textContent = Math.round(s.pct * 100) + '%';
    $('#sum-main').textContent = s.done + ' of ' + s.total + ' done';
    $('#sum-sub').textContent = s.prayers ? 'Prayers ' + s.prayersDone + '/' + s.prayers : '';
    var pb = $('#btn-pause'); pb.setAttribute('aria-pressed', String(s.paused)); pb.textContent = s.paused ? 'Paused' : 'Pause day';
    $('#paused-banner').hidden = !s.paused;
    $('#view-today').classList.toggle('paused', s.paused);

    var skip = !!st.skipWork[date];
    var sw = $('#btn-skipwork'); sw.setAttribute('aria-pressed', String(skip)); sw.textContent = skip ? 'Work skipped' : 'Skip work';
    var acts = sortActs(st.activities.filter(function (a) { return activeOn(a, date) && !(skip && isWork(a)); }));
    var log = st.logs[date] || {};
    var list = $('#task-list'); list.textContent = '';
    var nowMin = new Date().getHours() * 60 + new Date().getMinutes(), nowId = null;
    if (isToday) acts.forEach(function (a) { if (minutes(a.time) <= nowMin) nowId = a.id; });
    acts.forEach(function (a) {
      var checkable = !!CHECKABLE[a.type], done = log[a.id] === 1;
      var li = el('li', 'task ' + (checkable ? 'checkable ' : 'info ') + (a.type === 'prayer' ? 'prayer ' : '') + (done ? 'done ' : '') + (a.id === nowId ? 'now' : ''));
      li.style.setProperty('--gc', groupVar(a.group));
      li.dataset.id = a.id;
      li.appendChild(el('div', 't-time', time12(a.time)));
      var body = el('div', 't-body');
      body.appendChild(el('div', 't-name', a.name));
      if (a.details) body.appendChild(el('div', 't-details', a.details));
      if (checkable) body.appendChild(el('div', 't-group', a.group));
      li.appendChild(body);
      if (checkable) {
        li.appendChild(el('div', 'check', '✓'));
        li.setAttribute('role', 'checkbox'); li.setAttribute('aria-checked', String(done)); li.tabIndex = 0;
      }
      list.appendChild(li);
    });
    $('#empty-today').hidden = acts.length > 0;
  }

  /* ---------------- render: history ---------------- */
  function firstTrackedDay(st) {
    var days = Object.keys(st.logs).concat(Object.keys(st.pauses)).sort();
    return days[0] || todayIso();
  }
  function countable(st, d) { var s = dayStats(st, d); return !s.paused && s.total > 0 ? s : null; }

  // Streaks: a day counts when every tick-off item is done; paused days are skipped; today only counts once complete.
  function streaks(st) {
    var today = todayIso(), start = firstTrackedDay(st), best = 0, run = 0, cur = 0, d = start, s;
    while (d <= today) { s = countable(st, d); if (s) { if (s.done === s.total) { run++; best = Math.max(best, run); } else if (d !== today) run = 0; } d = addDays(d, 1); }
    for (d = today; d >= start; d = addDays(d, -1)) { s = countable(st, d); if (s) { if (s.done === s.total) cur++; else if (d !== today) break; } }
    return { cur: cur, best: best };
  }

  // Minutes in an activity's details when it is time based: "30 minutes", "1 hour · 10,000 steps", "1.5 h". Else 0.
  function durationMins(details) {
    var m = /^\s*(\d+(?:\.\d+)?)\s*(minutes?|mins?|hours?|hrs?|hr|h|m)\b\s*(?:[·•,;(-]|$)/i.exec(details || '');
    if (!m) return 0;
    var n = parseFloat(m[1]); return Math.round(/^h/i.test(m[2]) ? n * 60 : n);
  }
  function fmtMins(n) { if (n < 60) return n + ' min'; var h = Math.floor(n / 60), r = n % 60; return h + ' h' + (r ? ' ' + r + ' min' : ''); }

  var dashRange = 1;
  function renderDash() {
    var st = view(), today = todayIso(), start = firstTrackedDay(st), k = streaks(st);
    $('#st-streak').textContent = k.cur; $('#st-best').textContent = k.best;
    document.querySelectorAll('#dash-range button').forEach(function (b) { b.classList.toggle('on', +b.dataset.range === dashRange); });
    var groups = {}, order = [];
    sortActs(st.activities).forEach(function (a) { if (CHECKABLE[a.type] && !groups[a.group]) { groups[a.group] = { due: 0, done: 0, plan: 0, mins: 0 }; order.push(a.group); } });
    for (var i = 0; i < dashRange; i++) {
      var d = addDays(today, -i); if (d < start && i > 0) break;
      if (st.pauses[d]) continue;
      var log = st.logs[d] || {};
      st.activities.forEach(function (a) {
        if (!CHECKABLE[a.type] || !activeOn(a, d) || !groups[a.group]) return;
        var g = groups[a.group], mins = durationMins(a.details), ok = log[a.id] === 1;
        if (mins) { g.plan += mins; if (ok) g.mins += mins; } else { g.due++; if (ok) g.done++; }
      });
    }
    var box = $('#group-cards'); box.textContent = '';
    order.forEach(function (name) {
      var g = groups[name]; if (!g.due && !g.plan) return;
      var card = el('section', 'card gcard'); card.style.setProperty('--gc', groupVar(name));
      card.appendChild(el('h3', '', name));
      function line(label, value, share) {
        var l = el('div', 'gline'); l.appendChild(el('span', '', label)); l.appendChild(el('span', 'v', value));
        var bar = el('div', 'bar'), f = el('i'); f.style.width = Math.round(share * 100) + '%'; bar.appendChild(f); l.appendChild(bar); card.appendChild(l);
      }
      if (g.due) line('Done', g.done + ' / ' + g.due, g.done / g.due);
      if (g.plan) line('Time', fmtMins(g.mins) + ' / ' + fmtMins(g.plan), g.mins / g.plan);
      box.appendChild(card);
    });
    if (!box.children.length) box.appendChild(el('p', 'empty', 'Nothing scheduled in this period.'));
  }

  function renderHistory() {
    var st = view(), today = todayIso(), start = firstTrackedDay(st);
    function avg(n) {
      var sum = 0, c = 0;
      for (var i = 0; i < n; i++) { var dd = addDays(today, -i); if (dd < start) break; var s = countable(st, dd); if (s) { sum += s.pct; c++; } }
      return c ? Math.round(sum / c * 100) + '%' : '–';
    }
    $('#st-7').textContent = avg(7); $('#st-30').textContent = avg(30);

    // heatmap: 12 weeks ending this Saturday
    var hm = $('#heatmap'); hm.textContent = '';
    var end = parseIso(today); end.setDate(end.getDate() + (6 - end.getDay()));
    var first = new Date(end); first.setDate(first.getDate() - 83);
    var startD = parseIso(start); startD.setDate(startD.getDate() - startD.getDay()); // skip empty weeks before tracking began
    if (startD > first) first = startD;
    var cells = Math.round((end - first) / 864e5) + 1;
    for (var i = 0; i < cells; i++) {
      var dt = new Date(first); dt.setDate(first.getDate() + i);
      var ds = iso(dt), cell = el('button', 'hcell', String(dt.getDate()));
      cell.dataset.date = ds;
      if (ds > today) cell.classList.add('future');
      else if (ds < start) cell.classList.add('before');
      else if (st.pauses[ds]) cell.classList.add('paused');
      else { var sx = dayStats(st, ds); cell.classList.add('l' + (sx.total ? Math.round(sx.pct * 4) : 0)); }
      if (ds === today) cell.classList.add('today');
      cell.title = prettyDate(ds);
      hm.appendChild(cell);
    }

    // per-activity rates (last 30 days)
    var ul = $('#act-stats'); ul.textContent = '';
    var acts = sortActs(st.activities.filter(function (a) { return CHECKABLE[a.type] && !a.archivedFrom; }));
    acts.forEach(function (a) {
      var due = 0, done = 0;
      for (var k = 0; k < 30; k++) {
        var dd = addDays(today, -k); if (dd < start) break;
        if (st.pauses[dd] || !activeOn(a, dd)) continue;
        due++; if ((st.logs[dd] || {})[a.id] === 1) done++;
      }
      var li = el('li'); li.appendChild(el('span', '', a.name));
      li.appendChild(el('span', 'day-pct', due ? done + '/' + due : '–'));
      var bar = el('div', 'bar'), fill = el('i'); fill.style.width = (due ? done / due * 100 : 0) + '%'; bar.appendChild(fill); li.appendChild(bar);
      ul.appendChild(li);
    });

    // recent days list
    var dl = $('#day-list'); dl.textContent = '';
    for (var j = 0; j < 14; j++) {
      var day = addDays(today, -j); if (day < start) break;
      var sd = dayStats(st, day), li2 = el('li'), b = el('button', '', j === 0 ? 'Today' : prettyDate(day));
      b.dataset.date = day;
      if (sd.paused) b.appendChild(el('span', 'tag', 'paused'));
      li2.appendChild(b);
      li2.appendChild(el('span', 'day-pct', sd.done + '/' + sd.total));
      dl.appendChild(li2);
    }
  }

  /* ---------------- render: manage ---------------- */
  function renderManage() {
    var st = view(), today = todayIso();
    var active = sortActs(st.activities.filter(function (a) { return !a.archivedFrom || a.archivedFrom > today; }));
    var archived = sortActs(st.activities.filter(function (a) { return a.archivedFrom && a.archivedFrom <= today; }));
    var ul = $('#manage-list'); ul.textContent = '';
    active.forEach(function (a, i) {
      var li = el('li'), main = el('button', 'm-main');
      main.dataset.edit = a.id;
      main.appendChild(el('div', 'm-name', a.name));
      main.appendChild(el('div', 'm-meta', time12(a.time) + ' · ' + a.type + ' · ' + a.group + ' · ' + daysLabel(a.days)));
      li.appendChild(main);
      var up = el('button', 'm-move', '↑'), dn = el('button', 'm-move', '↓');
      up.dataset.move = a.id; up.dataset.dir = '-1'; up.disabled = i === 0; up.setAttribute('aria-label', 'Move up');
      dn.dataset.move = a.id; dn.dataset.dir = '1'; dn.disabled = i === active.length - 1; dn.setAttribute('aria-label', 'Move down');
      li.appendChild(up); li.appendChild(dn);
      ul.appendChild(li);
    });
    var al = $('#archived-list'); al.textContent = '';
    archived.forEach(function (a) {
      var li = el('li'), main = el('div', 'm-main');
      main.appendChild(el('div', 'm-name', a.name));
      main.appendChild(el('div', 'm-meta', 'Archived from ' + prettyDate(a.archivedFrom)));
      li.appendChild(main);
      var r = el('button', 'ghost-btn', 'Restore'); r.dataset.restore = a.id; li.appendChild(r);
      al.appendChild(li);
    });
    $('#archived-empty').hidden = archived.length > 0;
  }
  function daysLabel(d) { return d === 'all' ? 'every day' : d === 'weekday' ? 'weekdays' : d === 'weekend' ? 'weekend' : d; }

  /* ---------------- render: settings ---------------- */
  function renderSettings() {
    $('#app-version').textContent = APP_VERSION;
    var info = [];
    info.push(meta.lastSync ? 'Last synced: ' + new Date(meta.lastSync).toLocaleString() : 'Not synced yet.');
    info.push(outbox.length ? outbox.length + ' change(s) waiting to be saved to the sheet.' : 'All changes are saved to the sheet.');
    if (meta.lastError) info.push('Last problem: ' + meta.lastError);
    $('#sync-info').textContent = info.join(' ');
  }
  function renderWeekend() {
    var box = $('#weekend-days'); box.textContent = '';
    DAY_NAMES.forEach(function (n, i) {
      var l = el('label'), c = el('input'); c.type = 'checkbox'; c.value = i; c.checked = prefs.weekend.indexOf(i) !== -1;
      l.appendChild(c); l.appendChild(document.createTextNode(n)); box.appendChild(l);
    });
  }

  /* ---------------- render: shell ---------------- */
  var TITLES = { dash: 'Dashboard', history: 'History', manage: 'Activities', settings: 'Settings' };
  function render() {
    var isToday = current.view === 'today';
    $('#btn-prev').disabled = !isToday; $('#btn-next').disabled = !isToday;
    $('#date-title').textContent = isToday ? (current.date === todayIso() ? 'Today · ' : '') + prettyDate(current.date) : TITLES[current.view];
    $('#btn-today').hidden = !isToday || current.date === todayIso();
    ['today', 'dash', 'history', 'manage', 'settings'].forEach(function (v) { $('#view-' + v).hidden = v !== current.view; });
    document.querySelectorAll('.tab').forEach(function (t) { t.classList.toggle('active', t.dataset.view === current.view); });
    if (current.view === 'today') renderToday();
    if (current.view === 'dash') renderDash();
    if (current.view === 'history') renderHistory();
    if (current.view === 'manage') renderManage();
    if (current.view === 'settings') renderSettings();
    if (!syncing) setStatus(status === 'error' || status === 'offline' ? status : (outbox.length ? 'pending' : 'ok'));
  }
  function go(viewName, date) { current.view = viewName; if (date) current.date = date; render(); window.scrollTo(0, 0); }

  /* ---------------- activity form ---------------- */
  var editing = null;
  function openForm(act) {
    editing = act || null;
    var f = $('#form-activity');
    $('#dlg-title').textContent = act ? 'Edit activity' : 'Add activity';
    f.name.value = act ? act.name : '';
    f.time.value = act && act.time ? (act.time.length === 4 ? '0' + act.time : act.time) : '';
    f.type.value = act ? act.type : 'regular';
    f.details.value = act ? act.details : '';
    f.group.value = act ? act.group : 'other';
    var daysSel = f.days;
    if (act && ['all', 'weekday', 'weekend'].indexOf(act.days) === -1) {
      var o = el('option', '', act.days); o.value = act.days; o.dataset.custom = '1'; daysSel.appendChild(o);
    }
    daysSel.value = act ? act.days : 'all';
    var groups = {}; view().activities.forEach(function (a) { groups[a.group] = 1; });
    var dl = $('#group-options'); dl.textContent = '';
    Object.keys(groups).sort().forEach(function (g) { var o = el('option'); o.value = g; dl.appendChild(o); });
    $('#btn-archive').hidden = !act;
    $('#dlg-activity').showModal();
  }
  function closeForm() {
    var d = $('#dlg-activity'); d.close();
    d.querySelectorAll('option[data-custom]').forEach(function (o) { o.remove(); });
    editing = null;
  }
  function saveForm(ev) {
    ev.preventDefault();
    var f = $('#form-activity');
    var name = f.name.value.trim(); if (!name) { f.name.focus(); return; }
    var t = f.time.value; if (!t) { f.time.focus(); return; }
    var hhmm = String(+t.split(':')[0]) + ':' + t.split(':')[1];
    var st = view();
    var maxOrder = st.activities.reduce(function (m, a) { return Math.max(m, a.order || 0); }, 0);
    var a = {
      id: editing ? editing.id : uuid(), name: name, time: hhmm, type: f.type.value,
      details: f.details.value.trim(), group: (f.group.value.trim() || 'other').toLowerCase(), days: f.days.value,
      order: editing ? editing.order : maxOrder + 1
    };
    if (!editing) a.activeFrom = todayIso();
    queue({ type: 'saveActivity', activity: a });
    toast(editing ? 'Saved' : 'Added');
    closeForm();
  }

  /* ---------------- events ---------------- */
  function bind() {
    $('#btn-prev').onclick = function () { go('today', addDays(current.date, -1)); };
    $('#btn-next').onclick = function () { go('today', addDays(current.date, 1)); };
    $('#btn-today').onclick = function () { go('today', todayIso()); };
    $('#date-title').onclick = function () {
      if (current.view !== 'today') return;
      var p = $('#date-picker'); p.value = current.date;
      if (p.showPicker) { try { p.showPicker(); return; } catch (e) { /* fall through */ } }
      p.click();
    };
    $('#date-picker').onchange = function (e) { if (e.target.value) go('today', e.target.value); };
    document.querySelectorAll('.tab').forEach(function (t) { t.onclick = function () { go(t.dataset.view); }; });

    function toggleTask(li) {
      var id = li.dataset.id, log = view().logs[current.date] || {};
      queue({ type: 'setLog', date: current.date, activityId: id, value: log[id] === 1 ? 0 : 1 });
      if (navigator.vibrate) navigator.vibrate(12);
    }
    $('#task-list').addEventListener('click', function (e) { var li = e.target.closest('.task.checkable'); if (li) toggleTask(li); });
    $('#task-list').addEventListener('keydown', function (e) {
      if (e.key !== ' ' && e.key !== 'Enter') return; var li = e.target.closest('.task.checkable'); if (li) { e.preventDefault(); toggleTask(li); }
    });
    $('#btn-pause').onclick = function () {
      var paused = !!view().pauses[current.date];
      queue({ type: 'setPause', date: current.date, paused: !paused });
    };
    $('#btn-skipwork').onclick = function () {
      var on = !view().skipWork[current.date];
      queue({ type: 'setSkipWork', date: current.date, skip: on });
      toast(on ? 'Work hidden for this day' : 'Work shown again');
    };
    $('#sync-status').onclick = function () {
      if (!conf.url || !conf.token) { go('settings'); return; }
      sync().then(function () { toast('Synced'); }, function (e) { toast(e.message); });
    };

    $('#dash-range').addEventListener('click', function (e) { var b = e.target.closest('button[data-range]'); if (b) { dashRange = +b.dataset.range; renderDash(); } });
    $('#heatmap').addEventListener('click', function (e) { var c = e.target.closest('.hcell'); if (c && c.dataset.date) go('today', c.dataset.date); });
    $('#day-list').addEventListener('click', function (e) { var b = e.target.closest('button[data-date]'); if (b) go('today', b.dataset.date); });

    $('#btn-add').onclick = function () { openForm(null); };
    $('#manage-list').addEventListener('click', function (e) {
      var b = e.target.closest('button'); if (!b) return;
      var st = view();
      if (b.dataset.edit) { openForm(st.activities.filter(function (a) { return a.id === b.dataset.edit; })[0]); return; }
      if (b.dataset.move) {
        var today = todayIso();
        var list = sortActs(st.activities.filter(function (a) { return !a.archivedFrom || a.archivedFrom > today; }));
        var i = list.findIndex(function (a) { return a.id === b.dataset.move; }), j = i + (+b.dataset.dir);
        if (j < 0 || j >= list.length) return;
        var tmp = list[i]; list[i] = list[j]; list[j] = tmp;
        // renumber the active list 1..n so orders are unique and stable
        list.forEach(function (a, k) { if (a.order !== k + 1) { var c = clone(a); c.order = k + 1; queue({ type: 'saveActivity', activity: stripAct(c) }); } });
      }
    });
    $('#archived-list').addEventListener('click', function (e) {
      var b = e.target.closest('button[data-restore]'); if (!b) return;
      queue({ type: 'restoreActivity', id: b.dataset.restore }); toast('Restored');
    });
    $('#form-activity').addEventListener('submit', saveForm);
    $('#btn-cancel').onclick = closeForm;
    $('#btn-archive').onclick = function () {
      var act = editing; if (!act) return;
      confirmBox('Archive “' + act.name + '”? It disappears from today onward. Its history stays in the sheet and you can restore it later.', 'Archive').then(function (ok) {
        if (!ok) return;
        queue({ type: 'archiveActivity', id: act.id, date: todayIso() });
        closeForm(); toast('Archived');
      });
    };

    $('#btn-show-token').onclick = function () { var t = $('#set-token'); t.type = t.type === 'password' ? 'text' : 'password'; this.textContent = t.type === 'password' ? 'Show' : 'Hide'; };
    $('#btn-save-conn').onclick = function () {
      var url = $('#set-url').value.trim(), token = $('#set-token').value.trim(), msg = $('#conn-msg');
      if (!/^https:\/\/script\.google(usercontent)?\.com\//.test(url)) { msg.textContent = 'Paste the Web app URL from Apps Script (starts with https://script.google.com/macros/s/…).'; return; }
      if (!token) { msg.textContent = 'Paste the token shown by setup().'; return; }
      var prev = conf; conf = { url: url, token: token };
      msg.textContent = 'Connecting…';
      api({ action: 'load' }).then(function (data) {
        lsSet(LS.conf, conf); acceptServer(data);
        msg.textContent = 'Connected. Loaded ' + data.activities.length + ' activities.';
        setStatus('ok'); scheduleSync(0); go('today', todayIso());
        toast('Connected');
      }, function (e) { conf = prev; msg.textContent = 'Could not connect: ' + (e.message === 'NOT_CONFIGURED' ? 'missing details' : e.message); });
    };
    $('#weekend-days').addEventListener('change', function () {
      prefs.weekend = Array.prototype.map.call(document.querySelectorAll('#weekend-days input:checked'), function (c) { return +c.value; });
      lsSet(LS.prefs, prefs); toast('Saved');
    });
    $('#btn-sync').onclick = function () { sync().then(function () { toast('Synced'); renderSettings(); }, function (e) { toast(e.message); }); };
    $('#btn-reset-cache').onclick = function () {
      var warn = outbox.length ? ' ' + outbox.length + ' unsaved change(s) on this phone will be sent first.' : '';
      confirmBox('Reload everything from the Google Sheet?' + warn, 'Reload').then(function (ok) {
        if (!ok) return;
        sync().then(function () { toast('Reloaded from sheet'); }, function (e) { toast(e.message); });
      });
    };

    window.addEventListener('online', function () { scheduleSync(0); });
    window.addEventListener('offline', function () { setStatus('offline'); });
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible') {
        if (current.view === 'today' && current.date < todayIso() && current.wasToday) current.date = todayIso();
        render(); scheduleSync(0);
      } else {
        current.wasToday = current.date === todayIso();
      }
    });
    // keep the "now" highlight fresh
    setInterval(function () { if (current.view === 'today' && document.visibilityState === 'visible') renderToday(); }, 60000);
  }
  function stripAct(a) { return { id: a.id, name: a.name, time: a.time, type: a.type, details: a.details, group: a.group, days: a.days, order: a.order }; }

  /* ---------------- boot ---------------- */
  function hideSplash() { $('#splash').hidden = true; $('#app').hidden = false; }

  function boot() {
    outbox.forEach(function (o) { delete o.inFlight; });
    bind(); renderWeekend();
    $('#set-url').value = conf.url || ''; $('#set-token').value = conf.token || '';
    if (!conf.url || !conf.token) {
      hideSplash(); go('settings');
      $('#conn-msg').textContent = 'First-time setup: paste your Data API URL and token, then tap Save & connect.';
      setStatus('error');
      return;
    }
    if (server) { hideSplash(); render(); sync().catch(function () {}); return; }
    // first launch on this phone: wait for data
    $('#splash-msg').textContent = 'Loading your tasks from Google Sheets…';
    sync().then(hideSplash, function (e) {
      $('#splash-msg').textContent = 'Could not load data: ' + e.message + '. Retrying…';
      setTimeout(function () { if (!server) { hideSplash(); go('settings'); $('#conn-msg').textContent = 'Could not load: ' + e.message; } }, 6000);
    });
  }

  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    window.addEventListener('load', function () { navigator.serviceWorker.register('sw.js').catch(function () {}); });
  }
  window.__dt = { view: view, outboxLen: function () { return outbox.length; }, sync: sync }; // for diagnostics/tests
  boot();
})();
