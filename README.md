# Daily Work Tracker

A personal work tracker that sends a formatted report to Telegram every weekday
at 18:00 Asia/Phnom_Penh — **whether or not any of your devices are switched on**.

There are two complete builds in this repository. They share the same user
interface and produce byte-for-byte the same report.

| | **Vercel** (`api/`, `lib/`, `public/`) | **Google Apps Script** (`src/`) |
|---|---|---|
| Setup guide | [SETUP-VERCEL.md](SETUP-VERCEL.md) | [SETUP.md](SETUP.md) |
| Cost | Free tier | Free |
| Accounts needed | Vercel, Upstash, GitHub | Google |
| Scheduled send | Vercel cron, once a day | Time-driven trigger |
| Retry if it fails | Opportunistic, when you next open it | Hourly, guaranteed |
| Change the send time | Edit `vercel.json`, redeploy | Change it in Settings |
| Data lives in | Upstash Redis | A Google Sheet you can read and edit |
| Commercial use | Hobby plan is non-commercial | No restriction |

**Currently deployed: the Vercel build.** The Apps Script build is kept intact
and working — it is the more robust of the two for this particular job, and the
better fallback if a free tier changes.

---

## The report format

```
Task on Hold | 8 August 2026:

1. Wooden A Stand — Google Review (Deadline: 14 Aug 2026)
Status: PO is processing and now starting to work with supplier to make sure the QR on the wooden stand is working.

2. GIA Directory Unit (Deadline: 8 Aug 2026)
- G1109 — 88 Pawnshop Co., Ltd.
- GIA 36F — SASC Study Abroad Service Centre
Status: Tomorrow will go to put the mock on each unit, ensure all the mock and design is correct.

3. Check the Sabay logo removal on pylon (Deadline: 14 Aug 2026)
Status: On Pending.
```

Rules: the heading comes from settings; tasks are numbered continuously and
ordered by status group (In Progress → On Hold → Pending), then by deadline
ascending within each group; sub-items sit on `-` lines above the Status line;
completed tasks are excluded unless *include done* is on; a task with no note
falls back to its status label; with no tasks at all it sends
`Nothing to report.`

This exact output is asserted character-by-character in **both** test suites, so
neither the hosting move nor a future change can quietly reformat it.

---

## How the schedule stays honest

Both builds share the same guarantees:

- **`lastSent`** holds the date of the last *confirmed* send. Anything that
  finds today's date there returns immediately, before contacting Telegram.
- **`lastSent` is written only after Telegram confirms every part.** A failure
  leaves it untouched, so the next attempt retries rather than skipping the day.
- **A lock** means two sends can never overlap.
- **Failed days are remembered** and named in a plain notice on the next
  successful run, so a silent miss cannot go unnoticed.
- **Long reports are split on task boundaries**, never mid-task, and sent in
  order.

Where they differ is what happens when the scheduled run itself fails. Apps
Script has an hourly trigger that retries within a bounded window. Vercel's free
plan permits one cron run a day, so instead every request to the app — opening
the page, messaging the bot — checks whether today's report is due and still
unsent. Good enough in practice; not the same guarantee. [SETUP-VERCEL.md]
(SETUP-VERCEL.md#honest-limitations-of-this-build) explains how to restore it
with a free external pinger.

---

## Layout

```
api/          Vercel serverless functions: app, cron, telegram
lib/          The logic: report builder, storage, tasks, scheduler, commands
public/       The web page (generated — edit src/Index.html instead)
src/          The complete Google Apps Script build
test/         Tests for the Vercel build
tools/        Build scripts, the dev server, tests for the Apps Script build
demo/         An offline preview that needs no accounts at all
```

`public/index.html` is **generated** from `src/Index.html` by
`tools/build-vercel-ui.js`, which swaps out only the transport, the login and
the health panel. One user interface, two hosts. Editing `public/index.html`
directly will be overwritten on the next build.

---

## Security

- Secrets live in environment variables (Vercel) or Script Properties (Apps
  Script): never in the database, the source, or the browser. Both test suites
  assert that no secret appears in the payload sent to the page.
- Anything written to the log is scrubbed of token-shaped strings first.
- **Vercel:** every route is closed until the caller proves itself, and the app
  refuses to serve at all until `APP_PASSWORD` and `CRON_SECRET` are set — a
  public URL failing open would be worse than failing loudly.
- The Telegram webhook checks a shared secret **and** that the message came from
  your chat ID. Anyone else gets silence, not an error.
- Messages are sent as **plain text**, with no `parse_mode`. Titles containing
  `—`, `&` and `_` break Markdown and HTML modes and get rejected by Telegram.

---

## Working on it

```bash
npm run dev          # http://localhost:3000, password "dev"
npm test             # 99 checks on the Vercel build
npm run test:appsscript   # 209 checks on the Apps Script build
npm run build        # regenerate public/index.html and demo/index.html
```

`npm run dev` runs the real route handlers against an in-memory database, and
prints what Telegram would have received instead of sending it. No accounts
needed.

The tests fake only `fetch`, standing in for both Upstash and Telegram, so the
storage code, the locking, validation, the scheduler and the routes are all
genuinely exercised.

| Suite | Covers |
|---|---|
| `test/report.test.js` | The exact report format, ordering, splitting, dates |
| `test/scheduler.test.js` | The send decision table, and the UTC cron arithmetic |
| `test/api.test.js` | Access control, CRUD, history, settings, sending, retries, idempotency, the bot, import |
| `tools/verify-*.cjs` | The same ground for the Apps Script build |

---

## Day to day

- **Add a task**: type a title, press Enter. Or `/add Fix the pylon sign | 20 Aug 2026` from Telegram.
- **Update a status note**: tap the task, edit the note, Save. This is the line your manager reads.
- **Check yesterday went out**: Settings → Send log.
- **Stop it temporarily**: Settings → untick *Send the report automatically*.

Keyboard: `n` adds a task, `/` searches, `Esc` closes the editor.
