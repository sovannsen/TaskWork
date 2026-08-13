# Setup — Vercel

From nothing to a report landing in Telegram. About 25 minutes, all clicking.

You do not need to understand the code. Where you need to type something it is
shown in `this style` — copy it exactly.

> **Read this first.** Vercel's free Hobby plan is for **non-commercial use**.
> This is a personal work tracker, which is a grey area — if in doubt, either
> use the Google Apps Script build instead (see [SETUP.md](SETUP.md), no such
> restriction, also free) or put this on a Vercel Pro plan.

---

## What you are building

| Piece | What it does | Where it runs |
|---|---|---|
| The page | Add and edit your tasks | Your browser |
| `/api/app` | Saves and loads them | Vercel |
| Upstash Redis | Stores them permanently | Upstash (free) |
| `/api/cron` | Sends the 18:00 report | Vercel, on a schedule |
| `/api/telegram` | The bot commands | Vercel |

Nothing of yours needs to be switched on for the report to go out.

---

## Step 1 — Get the code into a GitHub repository

Vercel deploys from GitHub. If you already have the files:

1. Go to <https://github.com/new> and create a repository called `TaskWork`.
   Leave it **Private**.
2. On the next screen click **uploading an existing file**.
3. Drag in the whole project folder. Make sure these come across:
   `api/`, `lib/`, `public/`, `tools/`, `src/`, `package.json`, `vercel.json`.
4. Click **Commit changes**.

> **Already connected an empty repo to Vercel?** That is why your deploy showed
> a 404 — there was nothing to serve. Upload the files and Vercel will redeploy
> on its own.

---

## Step 2 — Import it into Vercel

1. Go to <https://vercel.com/new>.
2. Find your `TaskWork` repository and click **Import**.
3. Leave every setting alone — `vercel.json` already says what to do.
4. Click **Deploy**.

It will finish in about a minute. **The first visit will show an error message
about a missing password — that is expected**, and correct: the app refuses to
open until you have set one. Steps 3 to 6 fix it.

Copy your URL from the top of the page. It looks like
`https://task-work-xxxx.vercel.app`.

---

## Step 3 — Add the database

Vercel does not store anything by itself, so your tasks need somewhere to live.

1. In your project, click the **Storage** tab.
2. Click **Create Database**, choose **Upstash** (Redis), and follow the prompts.
   The free plan is ample — this app uses a handful of commands per action.
3. When asked, **connect it to this project**.

That automatically adds two environment variables (`KV_REST_API_URL` and
`KV_REST_API_TOKEN`). You do not need to copy anything by hand.

> Signed up at upstash.com directly instead? Add `UPSTASH_REDIS_REST_URL` and
> `UPSTASH_REDIS_REST_TOKEN` in step 5. The app accepts either pair.

---

## Step 4 — Create your Telegram bot

1. Open Telegram on your phone and search for **@BotFather** (blue tick).
2. Send it `/newbot`.
3. Give it a name — anything, e.g. `My Work Tracker`.
4. Give it a username ending in `bot`, e.g. `gia_work_tracker_bot`. Try a few
   until one is accepted.
5. BotFather replies with a line like:

   ```
   123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw
   ```

   That whole line is your **bot token**. Treat it like a password.

6. **Send your new bot a message.** Search for the username you chose, open the
   chat, press **Start**. A bot cannot message you until you have messaged it
   first — skip this and step 7 will not work.

---

## Step 5 — Add the environment variables

In your Vercel project: **Settings** → **Environment Variables**. Add each of
these, leaving all three environment checkboxes ticked:

| Name | Value |
|---|---|
| `APP_PASSWORD` | A password of your choosing, for opening the tracker. Make it long. |
| `TG_BOT_TOKEN` | The token from step 4. |
| `CRON_SECRET` | Any long random text, e.g. `k7Qp2xR9mVt4LwZ8nB3sD6fH` |
| `TG_WEBHOOK_SECRET` | Any other long random text. Only needed for bot commands. |

**Why the secrets?** Your Vercel URL is public — anyone who knows it can visit.
`APP_PASSWORD` stops a stranger reading your task list. `CRON_SECRET` stops a
stranger triggering your report. The app refuses to run without them rather than
quietly serving your work to the internet.

---

## Step 6 — Redeploy so the variables take effect

Environment variables only apply to **new** deployments.

1. Click the **Deployments** tab.
2. On the newest one, click the **⋯** menu → **Redeploy** → **Redeploy**.

Wait for it to go green.

---

## Step 7 — Open the tracker and connect Telegram

1. Visit your URL. You should see a password box.
2. Enter your `APP_PASSWORD`. The tracker opens.
   (It remembers, per device — you type it once on your phone, once on your laptop.)
3. Go to the **Settings** tab.
4. Under Telegram, click **Find my chat ID**. It reads the message you sent in
   step 4 and offers a button with your chat. Click it.
5. Click **Save settings**.

Under **Health** you should now see three green ticks: bot token, chat ID,
database connected.

---

## Step 8 — Send a test report

1. Go to the **Report** tab.
2. You will see `Nothing to report.` — you have no tasks yet. Go to **Tasks**,
   type something, press Enter, then come back.
3. Click **Send now**.

Check Telegram. **If the report arrives, the hard part is done.**

Leave *"Count this as today's scheduled send"* unticked — that way you can test
as much as you like and the real 18:00 report still goes out.

---

## Step 9 — Check the schedule

The 18:00 send is already configured in `vercel.json`:

```json
"crons": [{ "path": "/api/cron", "schedule": "0 11 * * *" }]
```

`0 11 * * *` is 11:00 UTC, which is **18:00 in Phnom Penh**. Vercel cron
schedules are always in UTC; the app works out the conversion for you and shows
the correct line under **Settings → Health**.

To confirm Vercel accepted it: project → **Settings** → **Cron Jobs**. You
should see one job pointing at `/api/cron`.

### If you want a different send time

1. Change **Send time** in Settings and press Save.
2. Under **Health** it now shows the line to use, e.g. `"schedule": "30 2 * * *"`.
3. Edit `vercel.json` in GitHub, paste that value in, commit.
4. Vercel redeploys automatically.

Both steps are needed. Changing it only in Settings will not move the schedule —
the app tells you so rather than pretending it worked.

---

## Step 10 — (Optional) Bot commands from your phone

1. Settings → **Set up bot commands**.
2. Message your bot `/help`. It should reply with the list.

Commands: `/report`, `/list`, `/done 3`, `/note 3 <text>`,
`/add <title> | <deadline>`, `/status`, `/help`.

The bot ignores any message that does not come from your chat ID, and any
request that does not carry the secret it registered with Telegram. A stranger
who finds your bot gets silence.

Requires `TG_WEBHOOK_SECRET` from step 5. Turn it off any time with the
*"Accept commands sent to the bot"* checkbox in Settings.

---

## Verifying the first scheduled send really happened

Do this the morning after.

**Quickest check** — open the tracker, **Settings**, look at the **Send log**:

```
2026-08-14 18:07:22   success — Sent 5 task(s) in 1 message(s) [cron].
```

- `[cron]` means Vercel's schedule did it. That is the one you want.
- `[catchup]` means the scheduled run did not happen or failed, and the app
  noticed when you next opened it. Still fine, but if it keeps happening check
  the Cron Jobs tab.
- `[manual]` was you pressing Send now.

**Other ways to check:**

- Vercel → **Logs** tab, filter to `/api/cron`, and you will see each run.
- Vercel → **Settings → Cron Jobs** shows the last run time.
- Send the bot `/status`.

**To test without waiting until 18:00**, temporarily change the schedule in
`vercel.json` to a few minutes ahead in UTC — remember Phnom Penh is UTC+7, so
subtract 7 hours — commit, and wait. Put it back afterwards.

---

## Honest limitations of this build

These are real, and they are the reason the Apps Script version exists in `src/`.

**1. One cron run per day on the free plan.**
Vercel Hobby allows a cron job to fire once a day. The Apps Script build also
ran an hourly retry, so a failed 18:00 send was repaired the same evening
automatically. Here the compensation is *opportunistic catch-up*: whenever you
open the tracker or message the bot, the app checks whether today's report is
due and still unsent, and sends it. In practice a failed send is usually
repaired the next time you touch your phone — but it is not guaranteed the way
an hourly trigger is.

*If you want the guarantee back for free:* sign up at
<https://cron-job.org>, create a job that hits
`https://your-app.vercel.app/api/cron` hourly, and add a header
`x-cron-key` with your `CRON_SECRET`. Sending twice is harmless — the app
refuses to send the same day's report twice.

**2. Changing the send time needs a redeploy**, as described in step 9. On Apps
Script the app rebuilt its own trigger.

**3. No spreadsheet to read by hand.** The Apps Script build stored everything
in a Google Sheet you could open and edit. Here the data is in Redis. Use
**Settings → Export everything as JSON** for a backup you can read.

**4. Free tiers can change.** Vercel and Upstash both set their own limits and
they are not obliged to keep them. Take an export occasionally.

---

## Troubleshooting

### "This tracker has no password set"

`APP_PASSWORD` is missing, or you added it but did not redeploy. Do step 5, then
step 6. Environment variables never apply to an existing deployment.

### "No database is connected yet"

Do step 3, then redeploy. If you created the Upstash store but did not connect
it to the project, open Storage and connect it.

### The report did not arrive

Work through these:

1. **Settings → Send log.** The reason is usually written there in plain English.
2. **No entry at all?** The cron did not run. Check **Settings → Cron Jobs** in
   Vercel, and the **Logs** tab for `/api/cron`.
3. **Send the bot `/status`** for a summary of what is configured.

Common causes:

| Log says | Meaning | Fix |
|---|---|---|
| `chat not found` | Wrong chat ID | Settings → Find my chat ID |
| `bot was blocked by the user` | You blocked it | Unblock in Telegram |
| `Unauthorized` | Token wrong or revoked | Re-check `TG_BOT_TOKEN`, redeploy |
| `The bot token is missing` | Variable not set | Step 5, then step 6 |
| `CRON_SECRET is not set` | Variable not set | Step 5, then step 6 |
| Nothing, on a Saturday | Working as intended | Weekdays-only is on |

### It arrived at the wrong time

- Vercel may start a cron job any time **within** the scheduled hour. 18:40 is
  normal for an 18:00 schedule.
- **Out by whole hours?** The `vercel.json` schedule is in UTC. Check Settings →
  Health for the line you should be using.

### I got the report twice

- Pressing **Send now** does not cancel the 18:00 one, by design, so you can
  test freely. Tick *"Count this as today's scheduled send"* if you want it to.
- A long report is split into several messages — that is one report in parts,
  with the numbering running continuously. Telegram refuses anything over 4096
  characters.
- Two *identical* reports would mean the idempotency check failed. Send `/status`
  and check `Last sent`.

### "Wrong password" when I know it is right

The password is compared exactly, including spaces. If you changed
`APP_PASSWORD`, every device must sign in again: click **Sign out of this
device** under Health, or clear the site's data.

### Rotating the bot token

1. Message **@BotFather**, send `/revoke`, pick your bot. The old token dies at once.
2. Send `/token` for a new one.
3. Vercel → Settings → Environment Variables → edit `TG_BOT_TOKEN` → save.
4. Redeploy.
5. If you use bot commands, click **Set up bot commands** again.

---

## Importing your old data

1. Settings → **Import / export**.
2. Paste your JSON backup into the box.
3. Leave the mode as **Merge** — it skips anything it has already imported, so
   running it twice does no harm.
4. Click **Import**.

It reports how many came in, how many were skipped and why. Tasks keep their
original ids and any `updates` history comes across, so **Show history** still
works.

The importer is forgiving: `subs` may be plain strings or objects, `status` may
be `hold` or `On Hold`, deadlines may be `2026-08-14`, `14/08/2026` or
`14 Aug 2026`. Anything it genuinely cannot read is listed rather than dropped.

**Before a Replace import**, click **Export everything as JSON** and keep a copy.

---

## Running it on your own machine

```bash
npm run dev
```

Then open <http://localhost:3000> with the password `dev`. It uses an in-memory
database and does not send to Telegram — messages are printed to your terminal
instead. Useful for trying things without touching the real data.

```bash
npm test        # 99 checks on the Vercel build
npm run build   # regenerate public/index.html and the offline preview
```
