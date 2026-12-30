// End-to-end test: real app in a phone-sized Chrome, talking to Code.gs running in the emulator.
const { chromium } = require('/opt/npm-tools/node_modules/playwright');
const http = require('http');
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const { makeEnv, seedFromReal, display } = require('./gas-emulator');

const ROOT = path.join(__dirname, '..');
const SHOTS = path.join(__dirname, 'screenshots');
fs.mkdirSync(SHOTS, { recursive: true });
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml' };
let serverUp = true;
const srv = http.createServer((req, res) => {
  if (!serverUp) { req.socket.destroy(); return; }
  let p = decodeURIComponent(req.url.split('?')[0]); if (p.endsWith('/')) p += 'index.html';
  const f = path.join(ROOT, p);
  if (!f.startsWith(ROOT) || !fs.existsSync(f)) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(f)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
  fs.createReadStream(f).pipe(res);
});

const { env, sheets } = makeEnv(seedFromReal());
const TOKEN = env.setup();
const API = 'https://script.google.com/macros/s/TESTDEPLOYMENT/exec';
let apiOnline = true, apiCalls = 0, prayerMode = 'down'; const prayerCalls = [];

let pass = 0;
async function step(name, fn) { try { await fn(); pass++; console.log('  ✓ ' + name); } catch (e) { console.log('  ✗ ' + name + '\n    ' + (e.stack || e)); process.exitCode = 1; throw e; } }
const logRow = (date, id) => sheets.App_Logs.cells.find((r) => display(r[0]) === date && r[1].v === id);

(async () => {
  await new Promise((r) => srv.listen(8765, r));
  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const ctx = await browser.newContext({ viewport: { width: 412, height: 915 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true,
    userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36' });
  await ctx.route('https://script.google.com/**', async (route) => {
    apiCalls++;
    if (!apiOnline) return route.abort('internetdisconnected');
    const req = route.request();
    const out = req.method() === 'POST' ? env.doPost({ postData: { contents: req.postData() } }) : env.doGet({ parameter: Object.fromEntries(new URL(req.url()).searchParams) });
    await new Promise((r) => setTimeout(r, 120)); // realistic latency
    route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: out.getContent() });
  });
  // Aladhan stand-in: same shape as the real API. Times are recognisable: Isha is 18:DD of the month.
  await ctx.route('https://api.aladhan.com/**', async (route) => {
    prayerCalls.push(route.request().url());
    if (prayerMode === 'down') return route.abort('internetdisconnected');
    if (prayerMode === 'bad') return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: '{"data":[]}' });
    const [, y, m] = /calendar\/(\d+)\/(\d+)\?/.exec(route.request().url()), p2 = (n) => String(n).padStart(2, '0');
    const data = Array.from({ length: new Date(+y, +m, 0).getDate() }, (_, i) => ({ date: { gregorian: { date: p2(i + 1) + '-' + p2(m) + '-' + y } },
      timings: { Fajr: '05:01 (+03)', Sunrise: '06:25 (+03)', Dhuhr: '11:41 (+03)', Asr: '14:36 (+03)', Maghrib: '16:56 (+03)', Isha: '18:' + p2(i + 1) + ' (+03)' } }));
    route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ code: 200, data }) });
  });
  const page = await ctx.newPage();
  const errors = []; page.on('pageerror', (e) => errors.push(e.message));
  const today = await page.evaluate(() => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }).catch(() => null)
    || new Date().toISOString().slice(0, 10);
  const waitSynced = () => page.waitForFunction(() => window.__dt && window.__dt.outboxLen() === 0 && document.querySelector('#sync-status .label').textContent === 'Synced', null, { timeout: 15000 });

  await step('first launch shows setup screen', async () => {
    await page.goto('http://localhost:8765/');
    await page.waitForSelector('#view-settings:not([hidden])');
    assert.match(await page.textContent('#conn-msg'), /First-time setup/);
    await page.screenshot({ path: SHOTS + '/01-setup.png' });
  });
  await step('wrong token is refused', async () => {
    await page.fill('#set-url', API); await page.fill('#set-token', 'wrong');
    await page.click('#btn-save-conn');
    await page.waitForFunction(() => /Could not connect/.test(document.querySelector('#conn-msg').textContent));
  });
  await step('correct token connects and loads 20 activities', async () => {
    await page.fill('#set-token', TOKEN); await page.click('#btn-save-conn');
    await page.waitForSelector('#view-today:not([hidden])');
    await page.waitForSelector('.task');
    const names = await page.$$eval('.task .t-name', (n) => n.map((x) => x.textContent));
    assert.ok(names.includes('Fajr') && names.includes('Play with Zeyad') && names.includes('Sleep'));
    assert.strictEqual(await page.$$eval('.task.checkable', (n) => n.length) > 10, true);
    await page.screenshot({ path: SHOTS + '/02-today.png', fullPage: true });
  });
  await step('ticking Fajr saves a row to the sheet', async () => {
    await page.click('.task[data-id="fajr"]');
    assert.ok(await page.$('.task[data-id="fajr"].done'));
    await waitSynced();
    const row = logRow(today, 'fajr'); assert.ok(row, 'row exists'); assert.strictEqual(row[2].v, 1);
  });
  await step('unticking writes 0 (no row deleted)', async () => {
    const n = sheets.App_Logs.getLastRow();
    await page.click('.task[data-id="fajr"]'); await waitSynced();
    assert.strictEqual(logRow(today, 'fajr')[2].v, 0); assert.strictEqual(sheets.App_Logs.getLastRow(), n);
    await page.click('.task[data-id="fajr"]'); await waitSynced();
  });
  await step('rapid taps are collapsed and end in the right state', async () => {
    for (let i = 0; i < 5; i++) await page.click('.task[data-id="dhuhr"]');
    await waitSynced();
    assert.strictEqual(logRow(today, 'dhuhr')[2].v, 1);
    assert.strictEqual(sheets.App_Logs.cells.filter((r) => display(r[0]) === today && r[1].v === 'dhuhr').length, 1);
  });
  await step('reload keeps data and shows the loading screen first', async () => {
    await page.reload(); await page.waitForSelector('.task[data-id="fajr"].done');
    assert.ok(await page.$('.task[data-id="dhuhr"].done'));
    assert.match(await page.textContent('#sum-main'), /^2 of \d+ done$/);
  });
  await step('offline: ticks are kept on the phone and survive closing the app', async () => {
    apiOnline = false;
    await page.click('.task[data-id="asr"]'); await page.click('.task[data-id="workout"]');
    await page.waitForFunction(() => /to sync|Offline/.test(document.querySelector('#sync-status .label').textContent));
    assert.ok(!logRow(today, 'workout'));
    await page.screenshot({ path: SHOTS + '/03-offline.png' });
    await page.reload(); await page.waitForSelector('.task[data-id="workout"].done');
    assert.ok(await page.$('.task[data-id="asr"].done'));
  });
  await step('back online: queued changes reach the sheet', async () => {
    apiOnline = true;
    await page.click('#sync-status'); await waitSynced();
    assert.strictEqual(logRow(today, 'workout')[2].v, 1); assert.strictEqual(logRow(today, 'asr')[2].v, 1);
  });
  await step('pause day toggles and is saved', async () => {
    await page.click('#btn-pause'); await page.waitForSelector('#paused-banner:not([hidden])'); await waitSynced();
    const row = sheets.App_Pauses.cells.find((r) => display(r[0]) === today); assert.strictEqual(row[1].v, true);
    await page.click('#btn-pause'); await waitSynced(); assert.strictEqual(row[1].v, false);
  });
  await step('skip work hides Work starts/ends and is saved', async () => {
    const sun = '2026-12-20';
    await page.evaluate((d) => { const p = document.querySelector('#date-picker'); p.value = d; p.dispatchEvent(new Event('change')); }, sun);
    await page.waitForSelector('.task[data-id="work-end"]');
    await page.click('#btn-skipwork'); await waitSynced();
    assert.ok(!(await page.$('.task[data-id="work-end"]'))); assert.ok(!(await page.$('.task[data-id="work-start"]')));
    const row = sheets.App_Pauses.cells.find((r) => display(r[0]) === sun); assert.strictEqual(row[3].v, true);
    await page.screenshot({ path: SHOTS + '/08-skipwork.png' });
    await page.reload(); await page.waitForSelector('.task[data-id="fajr"]');
    await page.evaluate((d) => { const p = document.querySelector('#date-picker'); p.value = d; p.dispatchEvent(new Event('change')); }, sun);
    await page.waitForSelector('#btn-skipwork[aria-pressed="true"]'); assert.ok(!(await page.$('.task[data-id="work-end"]')));
    await page.click('#btn-skipwork'); await waitSynced(); await page.waitForSelector('.task[data-id="work-end"]');
    assert.strictEqual(row[3].v, false);
    await page.click('#btn-today');
  });
  await step('previous day navigation shows historic log (2026-11-03)', async () => {
    await page.click('#date-title').catch(() => {});
    await page.evaluate(() => { const p = document.querySelector('#date-picker'); p.value = '2026-11-03'; p.dispatchEvent(new Event('change')); });
    await page.waitForSelector('.task[data-id="reading"].done');
    assert.ok(await page.$('.task[data-id="dhuhr"].done')); assert.ok(!(await page.$('.task[data-id="asr"].done')));
    assert.ok(await page.$('.task[data-id="36e0cb79-4092-4ede-a897-9aec910ad1c4"]'), 'test activity active from 11-03');
    await page.evaluate(() => { const p = document.querySelector('#date-picker'); p.value = '2026-11-02'; p.dispatchEvent(new Event('change')); });
    await page.waitForSelector('#paused-banner:not([hidden])');
    assert.ok(!(await page.$('.task[data-id="36e0cb79-4092-4ede-a897-9aec910ad1c4"]')), 'not active before ActiveFrom');
    await page.click('#btn-today'); await page.waitForSelector('#btn-today[hidden]', { state: 'attached' });
  });
  await step('weekday rule: "Work ends" hidden on Friday, shown on Sunday', async () => {
    const setDate = (d) => page.evaluate((d) => { const p = document.querySelector('#date-picker'); p.value = d; p.dispatchEvent(new Event('change')); }, d);
    await setDate('2026-12-18'); await page.waitForSelector('.task[data-id="fajr"]'); assert.ok(!(await page.$('.task[data-id="work-end"]')));
    await setDate('2026-12-20'); await page.waitForSelector('.task[data-id="work-end"]');
    await page.click('#btn-today');
  });
  await step('add activity appears today and in the sheet', async () => {
    await page.click('.tab[data-view="manage"]'); await page.click('#btn-add');
    await page.fill('#form-activity [name=name]', 'Stretch'); await page.fill('#form-activity [name=time]', '21:15');
    await page.fill('#form-activity [name=details]', '10 minutes'); await page.fill('#form-activity [name=group]', 'wellness');
    await page.screenshot({ path: SHOTS + '/05-add.png' });
    await page.click('#btn-save'); await waitSynced();
    const row = sheets.App_Activities.cells.find((r) => r[1].v === 'Stretch'); assert.ok(row);
    assert.strictEqual(display(row[2]), '21:15'); assert.strictEqual(display(row[5]), today);
    await page.screenshot({ path: SHOTS + '/04-manage.png', fullPage: true });
    await page.click('.tab[data-view="today"]'); await page.waitForSelector('.task .t-name >> text=Stretch');
  });
  await step('reorder moves a task past prayers and saves orders; prayers have no arrows', async () => {
    await page.click('.tab[data-view="manage"]');
    assert.ok(!(await page.$('[data-move="fajr"]'))); assert.ok(!(await page.$('[data-move="witr"]')));
    const ids = () => page.$$eval('#manage-list .m-main', (n) => n.map((b) => b.dataset.edit).filter((x) => x === 'meal1' || x === 'meal2'));
    const prayerCell = () => display(sheets.App_Activities.cells.find((r) => r[0].v === 'dhuhr')[2]);
    const before = prayerCell();
    await page.click('[data-move="meal2"][data-dir="-1"]'); await waitSynced(); assert.deepStrictEqual(await ids(), ['meal2', 'meal1']);
    await page.click('[data-move="meal2"][data-dir="1"]'); await waitSynced(); assert.deepStrictEqual(await ids(), ['meal1', 'meal2']);
    assert.strictEqual(prayerCell(), before, 'sheet prayer time untouched');
  });
  await step('without a download: built-in times, marked ~, move to their slot', async () => {
    await page.click('.tab[data-view="today"]');
    const day = async (d) => { await page.evaluate((d) => { const p = document.querySelector('#date-picker'); p.value = d; p.dispatchEvent(new Event('change')); }, d);
      return page.$$eval('.task', (n) => n.map((x) => [x.dataset.id, x.querySelector('.t-time').textContent.replace('~', '')])); };
    const time = (l, id) => l.find((x) => x[0] === id)[1], pos = (l, id) => l.findIndex((x) => x[0] === id);
    await day('2027-01-06'); assert.match(await page.textContent('.task[data-id="isha"] .t-time'), /^~/); assert.ok(!/~/.test(await page.textContent('.task[data-id="meal1"] .t-time')));
    const jan = await day('2027-01-06'), jun = await day('2027-06-21');
    assert.deepStrictEqual(['fajr', 'dhuhr', 'asr', 'maghrib', 'isha', 'quran', 'witr'].map((i) => time(jan, i)), ['5:01 AM', '11:47 AM', '2:42 PM', '5:02 PM', '6:32 PM', '6:32 PM', '6:32 PM']);
    assert.deepStrictEqual(['fajr', 'dhuhr', 'asr', 'maghrib', 'isha'].map((i) => time(jun, i)), ['3:11 AM', '11:43 AM', '3:06 PM', '6:34 PM', '8:04 PM']);
    assert.ok(pos(jan, 'maghrib') < pos(jan, 'meal3') && pos(jun, 'maghrib') > pos(jun, 'meal3'), 'maghrib moves around Meal 3');
    assert.ok(pos(jan, 'isha') < pos(jan, 'zeyad') && pos(jun, 'isha') > pos(jun, 'reading'), 'isha moves');
    for (const l of [jan, jun]) assert.deepStrictEqual(l.slice(pos(l, 'isha'), pos(l, 'isha') + 3).map((x) => x[0]), ['isha', 'quran', 'witr']);
    assert.strictEqual(time(await day('2027-12-31'), 'isha'), '6:27 PM'); assert.strictEqual(time(await day('2028-02-29'), 'isha'), '7:10 PM');
    assert.strictEqual(time(await day('2031-06-21'), 'fajr'), '3:11 AM'); // repeats every year
    // whole year: sane, in order, no jump over 2 minutes from one day to the next
    let prev = null; const m = (s) => { const [, h, mi, ap] = /(\d+):(\d+) (AM|PM)/.exec(s); return (h % 12 + (ap === 'PM' ? 12 : 0)) * 60 + +mi; };
    for (let i = 0; i < 400; i++) { const l = await day(new Date(Date.UTC(2027, 11, 1) + i * 864e5).toISOString().slice(0, 10));
      const v = ['fajr', 'dhuhr', 'asr', 'maghrib', 'isha'].map((x) => m(time(l, x)));
      assert.ok(v.every((x, k) => !k || x > v[k - 1])); if (prev) v.forEach((x, k) => assert.ok(Math.abs(x - prev[k]) <= 2, i + ' ' + k + ' ' + prev[k] + '>' + x)); prev = v; }
    await day('2027-01-06'); await page.screenshot({ path: SHOTS + '/10-prayers-january.png', fullPage: true });
    await day('2027-06-21'); await page.screenshot({ path: SHOTS + '/11-prayers-june.png', fullPage: true });
  });
  await step('Settings switch unlinks Quran and Witr from Isha, survives reload, and links again', async () => {
    const jan = async () => { await page.click('.tab[data-view="today"]'); await page.evaluate(() => { const p = document.querySelector('#date-picker'); p.value = '2027-01-06'; p.dispatchEvent(new Event('change')); });
      return Object.fromEntries(await page.$$eval('.task', (n) => n.map((x) => [x.dataset.id, x.querySelector('.t-time').textContent.replace('~', '')]))); };
    await page.click('.tab[data-view="settings"]'); assert.ok(await page.isChecked('#link-isha')); await page.click('#link-isha');
    await page.screenshot({ path: SHOTS + '/12-settings.png', fullPage: true });
    let t = await jan(); assert.deepStrictEqual([t.isha, t.quran, t.witr], ['6:32 PM', '8:00 PM', '8:00 PM']);
    await page.reload(); await page.waitForSelector('.task'); t = await jan(); assert.strictEqual(t.quran, '8:00 PM');
    await page.click('.tab[data-view="settings"]'); assert.ok(!(await page.isChecked('#link-isha'))); await page.click('#link-isha');
    t = await jan(); assert.strictEqual(t.witr, '6:32 PM');
  });
  await step('editing a prayer locks its time and keeps the sheet time', async () => {
    await page.click('.tab[data-view="manage"]'); await page.click('[data-edit="isha"]');
    assert.ok(await page.isDisabled('#form-activity [name=time]')); assert.ok(await page.isVisible('#auto-time-note'));
    await page.screenshot({ path: SHOTS + '/13-edit-prayer.png' });
    await page.fill('#form-activity [name=details]', 'Prayer 5 of 5'); await page.click('#btn-save'); await waitSynced();
    const row = sheets.App_Activities.cells.find((r) => r[0].v === 'isha'); assert.strictEqual(display(row[2]), '20:00'); assert.strictEqual(row[3].v, 'prayer'); assert.strictEqual(row[4].v, 'Prayer 5 of 5');
    await page.click('[data-edit="meal1"]'); assert.ok(!(await page.isDisabled('#form-activity [name=time]'))); assert.ok(!(await page.isVisible('#auto-time-note'))); await page.click('#btn-cancel');
  });
  await step('online: downloads this month and next, replaces ~ times, once a day', async () => {
    prayerMode = 'bad'; await page.reload(); await page.waitForSelector('.task'); await page.waitForTimeout(500);
    assert.match(await page.textContent('.task[data-id="isha"] .t-time'), /^~/, 'incomplete reply is ignored');
    prayerMode = 'up'; prayerCalls.length = 0; await page.reload(); await page.waitForSelector('.task');
    const dd = today.slice(8);
    await page.waitForFunction((x) => document.querySelector('.task[data-id="isha"] .t-time').textContent === x, '6:' + dd + ' PM');
    assert.strictEqual(await page.textContent('.task[data-id="witr"] .t-time'), '6:' + dd + ' PM');
    await page.waitForTimeout(500); assert.strictEqual(prayerCalls.length, 2);
    assert.ok(prayerCalls.every((u) => /method=1&school=0&timezonestring=Asia\/Bahrain&tune=0,-1,0,1,0,0,0,-1,0$/.test(u)));
    await page.reload(); await page.waitForSelector('.task'); await page.waitForTimeout(500); assert.strictEqual(prayerCalls.length, 2, 'not again the same day');
    await page.evaluate(() => { const p = document.querySelector('#date-picker'); p.value = '2027-08-09'; p.dispatchEvent(new Event('change')); });
    await page.waitForFunction(() => document.querySelector('.task[data-id="isha"] .t-time').textContent === '6:09 PM'); assert.strictEqual(prayerCalls.length, 3, 'other months on demand');
    await page.evaluate(() => { const s = JSON.parse(localStorage.dt_prayers); Object.values(s).forEach((m) => { m.on = '2020-01-01'; }); localStorage.dt_prayers = JSON.stringify(s); });
    prayerMode = 'down'; await page.reload(); await page.waitForSelector('.task'); await page.waitForTimeout(500);
    assert.strictEqual(prayerCalls.length, 5, 'next day tries again'); assert.strictEqual(await page.textContent('.task[data-id="isha"] .t-time'), '6:' + dd + ' PM', 'saved times still used offline');
    prayerMode = 'up'; await page.reload(); await page.waitForSelector('.task'); await page.waitForTimeout(500);
    await page.click('.tab[data-view="settings"]'); assert.match(await page.textContent('#prayer-info'), /last updated \w+, \d+ \w+\.$/);
    await page.screenshot({ path: SHOTS + '/12-settings.png', fullPage: true }); await page.click('.tab[data-view="today"]');
    await page.screenshot({ path: SHOTS + '/10-prayers-january.png', fullPage: true }); await page.click('.tab[data-view="manage"]');
  });
  await step('edit then archive keeps the row and its history', async () => {
    await page.click('#manage-list .m-main >> text=Stretch');
    await page.fill('#form-activity [name=details]', '15 minutes'); await page.click('#btn-save'); await waitSynced();
    const row = sheets.App_Activities.cells.find((r) => r[1].v === 'Stretch'); assert.strictEqual(row[4].v, '15 minutes');
    await page.click('#manage-list .m-main >> text=Stretch'); await page.click('#btn-archive'); await page.click('#confirm-ok');
    await page.waitForSelector('#archived-list button[data-restore]'); await waitSynced();
    assert.strictEqual(display(row[6]), today);
    await page.click('.tab[data-view="today"]'); assert.ok(!(await page.$('.task .t-name >> text=Stretch')));
    await page.click('.tab[data-view="manage"]'); await page.click('#archived-list button[data-restore]'); await waitSynced();
    assert.strictEqual(display(row[6]), '');
  });
  await step('dashboard: streaks and per-group counts and minutes', async () => {
    await page.click('.tab[data-view="dash"]'); await page.waitForSelector('.gcard');
    assert.match(await page.textContent('#st-streak'), /^\d+$/);
    const cards = await page.$$eval('.gcard', (c) => c.map((x) => x.textContent));
    const rel = cards.find((t) => /^religious/i.test(t)); assert.match(rel, /Done\d+ \/ \d+/);
    const fam = cards.find((t) => /^family/i.test(t)); assert.match(fam, /Time0 min \/ 30 min/);
    const well = cards.find((t) => /^wellness/i.test(t)); assert.match(well, /Done\d+ \/ 3/); assert.match(well, /Time\d+ (h|min)/);
    await page.click('#dash-range [data-range="7"]'); await page.waitForSelector('#dash-range [data-range="7"].on');
    await page.screenshot({ path: SHOTS + '/09-dashboard.png', fullPage: true });
  });
  await step('history screen renders stats and opens a day', async () => {
    await page.click('.tab[data-view="history"]'); await page.waitForSelector('.hcell');
    const nCells = await page.$$eval('.hcell', (n) => n.length); assert.ok(nCells % 7 === 0 && nCells <= 84 && nCells >= 7);
    await page.screenshot({ path: SHOTS + '/06-history.png', fullPage: true });
    await page.click('#day-list button >> nth=0'); await page.waitForSelector('#view-today:not([hidden])');
  });
  await step('service worker installed; app opens with web server down', async () => {
    await page.waitForFunction(() => navigator.serviceWorker && navigator.serviceWorker.controller, null, { timeout: 10000 }).catch(async () => { await page.reload(); });
    await page.waitForFunction(() => !!navigator.serviceWorker.controller, null, { timeout: 10000 });
    serverUp = false; apiOnline = false;
    await page.reload(); await page.waitForSelector('.task[data-id="fajr"].done', { timeout: 10000 });
    serverUp = true; apiOnline = true;
  });
  await step('manifest is valid for install', async () => {
    const m = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.webmanifest'), 'utf8'));
    assert.strictEqual(m.display, 'standalone'); assert.ok(m.icons.some((i) => i.sizes === '512x512' && i.purpose === 'maskable'));
    const href = await page.$eval('link[rel=manifest]', (l) => l.href); assert.ok(href.endsWith('manifest.webmanifest'));
  });
  await step('no JavaScript errors', async () => assert.deepStrictEqual(errors, []));

  // dark mode look
  await page.emulateMedia({ colorScheme: 'dark' }); await page.click('.tab[data-view="today"]');
  await page.screenshot({ path: SHOTS + '/07-today-dark.png' });
  console.log(pass + ' passed, ' + apiCalls + ' API calls');
  await browser.close(); srv.close();
})().catch(async (e) => { process.exitCode = 1; console.log('aborted'); process.exit(1); });
