# Daily Tasks – standalone Android app (PWA)

This replaces your Apps Script shortcut. The app is a normal website that installs on Android as its own app. It reads and writes the same Google Sheet (**Daily Tasks**: `App_Activities`, `App_Logs`, `App_Pauses`).

```
Phone app (PWA, hosted on GitHub Pages)  ──►  Data API (new Apps Script, JSON only)  ──►  Your Google Sheet
```

The Google warning banner only appears on pages that Apps Script *displays*. The new Data API only returns data and never displays a page, so you will never see the banner.

Your existing Apps Script app is **not touched**. It keeps working as a backup.

---

## What's in the box

| Path | What it is |
|---|---|
| repository root | The app: `index.html`, `app.js`, `styles.css`, `manifest.webmanifest`, `sw.js` (offline support), `icons/` |
| `apps-script/Code.gs` | The Data API, which talks to your sheet |
| `apps-script/appsscript.json` | Optional Apps Script settings file |
| `tests/` | The automated tests I ran (an Apps Script emulator, API tests and phone-sized browser tests) |

---

## Step 1 – Create the Data API (about 5 minutes, on a computer)

1. Open the **Daily Tasks** sheet, then **Extensions → Apps Script** (the script lives inside the sheet, so no extra file appears in Drive). Name the project `Daily Tasks Backend`.
   - Already set up on 17 Dec 2026: the live API is the sheet's own script, deployed as a web app.
2. Delete what's in `Code.gs`, then paste in the whole of `apps-script/Code.gs`. Save (Ctrl+S).
   - The sheet ID is already filled in (`1YzAK0p2…`).
3. In the function dropdown at the top, choose **`setup`** and click **Run**.
   - Google asks for permission. Choose **Review permissions**, then your account. If you see "Google hasn't verified this app", choose **Advanced**, then **Go to Daily Tasks Backend**, then **Allow**. This is your own script, so this is safe.
4. Open **Execution log**. Copy the line **`YOUR APP TOKEN …`**. This is your private key, so keep it safe.
5. Click **Deploy**, then **New deployment**, then the gear icon, then **Web app**:
   - Execute as: **Me**
   - Who has access: **Anyone**
   - Click **Deploy** and copy the **Web app URL** (ends in `/exec`).

> "Anyone" is needed so the app can reach the API without a Google sign-in pop-up. Every request must still carry your token, and requests without it are refused.

## Step 2 – Turn on GitHub Pages (once, works from a phone)

1. Open the repository on github.com, then go to **Settings → Pages**.
2. Under **Build and deployment**, set **Source** to **Deploy from a branch**, **Branch** to **main**, and the folder to **/ (root)**. Tap **Save**.
3. After a minute or two, your app is live at **https://tariqzsalabbasi-cell.github.io/daily-tasks/**

Every change pushed to `main` goes live automatically.

## Step 3 – Install on your Android phone

1. Open the app address in **Chrome** on your phone.
2. The first time, the **Settings** screen opens. Paste the **Web app URL** (from Step 1.5) and the **token** (from Step 1.4), then tap **Save & connect**. Your activities load.
3. Tap Chrome's **⋮** menu, then **Install app** (or **Add to Home screen**), then **Install**.
4. Open **Daily Tasks** from your home screen. It runs full-screen, with no address bar and no warning.
5. Remove the old Apps Script shortcut from your home screen.

---

## How it works

- **Today:** your schedule in time order. Tap a task or prayer to tick or untick it. "Info" items (Wake up, Work starts…) have no tick. The current time slot is outlined. Use ‹ › to change day, or tap the date to pick one. Past days can be edited.
- **Prayer times:** the five prayers show the time for the date and move to their place in the list. The app downloads this month and next month from the Aladhan API once a day (method and minute adjustments matched to the official Islamiyat Bahrain times on 30 Dec 2026) and keeps them on the phone for offline use. Dates not downloaded yet use a built-in approximate table and show "~". The prayer times in the sheet are not used. Quran and Witr follow Isha unless you unlink them in Settings (saved per phone).
- **Skip work:** for annual leave and public holidays. Hides Work starts and Work ends for that day; stored in a `SkipWork` column of `App_Pauses` (added automatically the first time).
- **Pause day:** marks the day in `App_Pauses`. Paused days don't count toward stats or streaks.
- **History:** current and best streak (a day counts when every tick-off item is done), 7- and 30-day averages, a 12-week calendar (tap a day to open it), and each activity's completion over the last 30 days.
- **Activities:** add, edit, reorder (↑ ↓), archive and restore. Archiving sets `ArchivedFrom` and keeps the row and all its history.
- **Settings:** connection details, weekend days, Sync now, and Reload from sheet.

### Data safety
- The app **never deletes** rows. Unticking writes `0`, un-pausing writes `FALSE`, and archiving fills a date.
- Each tick updates its existing `(Date, ActivityID)` row, or adds one if there isn't one yet. Retries never create duplicates.
- New rows use the same cell types your current app uses: real dates (`yyyy-mm-dd`), times (`h:mm`), numbers, TRUE/FALSE and ISO timestamps. Your old app can still read them.
- Columns are found **by header name**, so reordering columns won't break anything. Don't rename the headers.
- All writes are serialised (LockService), so two quick changes can't collide.

### Offline and connection failures
- Changes are saved on the phone **instantly** and sent to the sheet in the background.
- With no signal, ticks are kept on the phone, even if you close the app, and are sent automatically when you're back online.
- The top bar shows the sync status: **Synced**, **N to sync**, **Offline** or **Sync error**. Tap it to retry.
- The app itself opens offline, because the service worker caches it.

### Weekday rule
`Days = weekday` hides an activity on your weekend days. The default weekend is **Fri + Sat**, and you can change it in Settings. `weekend` and lists such as `sun,mon` are also understood.

---

## Updating the app later
- **App:** edit the files and raise the version in `sw.js` (`CACHE`) and `app.js` (`APP_VERSION`), then push to `main`. The app loads the newest files each time it is opened, and checks again when you come back to it.
- **Data API:** after editing `Code.gs`, use **Deploy → Manage deployments → ✎ → Version: New version → Deploy**. This keeps the same URL.
- **New token:** in the Apps Script project, go to **Project Settings → Script properties** and delete `API_TOKEN`. Run `setup()` again, then paste the new token into the app's Settings.

## Running the tests (optional)
```bash
node tests/api.test.js     # Data API against an emulated copy of your sheet
node tests/e2e.test.js     # full app in a phone-sized Chrome (needs Playwright + Chrome)
```
