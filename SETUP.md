# Setup — from nothing to a report in Telegram

Follow these in order. Steps 1–8 get the scheduled 18:00 report working, which is
the whole point of the build. Steps 9–10 are optional extras.

You do not need to understand the code. Where you need to type something, it is
shown in `this style` — copy it exactly.

Total time: about 20 minutes.

---

## Step 1 — Create the Google Sheet

1. Go to <https://sheets.google.com> and click **Blank spreadsheet**.
2. Give it a name: click **Untitled spreadsheet** at the top left and type
   `Daily Work Tracker`.

That is your database. You can look at it and edit it by hand at any time.

---

## Step 2 — Open the script editor attached to that Sheet

1. In the Sheet, click **Extensions** in the top menu.
2. Click **Apps Script**.

A new tab opens showing a code editor with a file called `Code.gs` containing an
empty `myFunction`. This script is *bound* to your Sheet, which is what lets it
read and write the tabs without any extra permissions.

Rename the project: click **Untitled project** at the top left, type
`Daily Work Tracker`, click **Rename**.

---

## Step 3 — Paste in the code

There are 12 files to create. It is repetitive but only takes a few minutes.

**First, the file that already exists:**

1. Click on `Code.gs` in the left-hand file list.
2. Select everything in the editor (click in the code, then `Ctrl+A` / `Cmd+A`)
   and delete it.
3. Open `src/Code.gs` from this project, copy all of it, and paste it in.

**Then, for each of these files** — `Constants`, `Util`, `Store`, `Tasks`,
`Report`, `Telegram`, `Scheduler`, `Webhook`, `Import`, `Tests`:

1. Click the **+** next to *Files* at the top of the left panel.
2. Choose **Script**.
3. Type the name **without the `.gs`** — for example `Constants`, not
   `Constants.gs`. Apps Script adds the extension itself.
4. Delete the empty `myFunction` stub it creates.
5. Paste in the contents of the matching `src/<name>.gs` file.

**Then the web page:**

1. Click **+** > **HTML**.
2. Name it `Index` (again, no extension — it becomes `Index.html`).
3. Delete everything in it and paste in the contents of `src/Index.html`.

**Finally, the project settings file:**

1. Click the **gear icon** (Project Settings) in the far-left sidebar.
2. Tick **Show "appsscript.json" manifest file in editor**.
3. Go back to the **Editor** (the `< >` icon), click `appsscript.json` in the
   file list, delete what is there, and paste in `src/appsscript.json`.

   This is the file that sets the timezone to `Asia/Phnom_Penh`. Do not skip it —
   without it the trigger uses whatever timezone Google guessed for your account.

Click the **save icon** (or `Ctrl+S` / `Cmd+S`).

> **Prefer the command line?** If you use `clasp`, copy your script ID from
> Project Settings into `.clasp.json`, then run `clasp push`. Everything also
> works fine pasted by hand, which is why the files are laid out this way.

---

## Step 4 — Create your Telegram bot and get a token

1. Open Telegram on your phone and search for **@BotFather** (it has a blue
   verified tick).
2. Send it `/newbot`.
3. It asks for a name — type anything, e.g. `My Work Tracker`.
4. It asks for a username — this must be unique and end in `bot`, e.g.
   `gia_work_tracker_bot`. Try a few until one is accepted.
5. BotFather replies with a message containing a line like:

   ```
   123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw
   ```

   That whole line, including the colon, is your **bot token**.

**Treat it like a password.** Anyone with it can post as your bot. Do not paste
it into the Sheet, into the code, or into a chat message.

Now send your new bot a message so it knows you exist:

6. In Telegram, search for the username you just chose and open the chat.
7. Press **Start**, or just send it the word `hello`.

Step 6 will not work if you skip this — a bot cannot message you until you have
messaged it first.

---

## Step 5 — Put the token into Script Properties

This is where the token lives. It is stored by Google, separate from your code
and separate from the Sheet, and the web page never sees it.

1. Back in the Apps Script tab, click the **gear icon** (Project Settings).
2. Scroll to the bottom, to **Script Properties**.
3. Click **Add script property**.
4. **Property**: `TG_BOT_TOKEN`
5. **Value**: paste the token from step 4.
6. Click **Save script properties**.

---

## Step 6 — Find your chat ID and save it

Your chat ID tells the bot which conversation to send to.

1. Click the **Editor** icon (`< >`) in the left sidebar.
2. At the top of the editor there is a dropdown listing function names. Select
   **`findMyChatId`**.
3. Click **Run**.

**The first time you run anything, Google asks for permission:**

- A window appears saying *Authorization required*. Click **Review permissions**.
- Choose your Google account.
- You will see **"Google hasn't verified this app"**. This is expected — it means
  *you* wrote the app and have not paid Google to review it. Click
  **Advanced**, then **Go to Daily Work Tracker (unsafe)**.
- Read what it is asking for, then click **Allow**.

  It asks to see and manage your spreadsheets (to use the Sheet), connect to an
  external service (to reach Telegram), and run when you are not present (the
  18:00 trigger). Nothing else.

4. After it runs, look at the **Execution log** at the bottom. It prints
   something like:

   ```
   Your chat ID:
   chat ID 123456789  (Sovann)
   ```

5. Copy that number.
6. Open the **Config** tab in your Google Sheet — it now exists, created
   automatically. Find the row where column A says `chatId` and paste the number
   into column B.

   (You can also set this later in the web app's Settings tab. Either works.)

---

## Step 7 — Send a test message

1. In the function dropdown, select **`sendTestMessage`**.
2. Click **Run**.
3. Check Telegram.

A message should arrive within a couple of seconds. **If it does, your token and
chat ID are both correct** — the hard part is done.

If it does not, jump to *Troubleshooting* below.

---

## Step 8 — Install the schedule

This is the step that makes the report send itself whether or not any of your
devices are switched on.

1. Select **`setupTriggers`** in the function dropdown.
2. Click **Run**.
3. The Execution log confirms:

   ```
   Triggers installed: a daily send at about 18:00 Asia/Phnom_Penh,
   plus an hourly retry for the 4 hours after it. Removed 0 old trigger(s).
   ```

To see them, click the **clock icon** (Triggers) in the left sidebar. You should
see exactly two:

| Function | Type | When |
|---|---|---|
| `runScheduledSend` | Time-driven, Day timer | 6pm to 7pm |
| `runCatchUpSend` | Time-driven, Hour timer | Every hour |

**Why two?** The first is the real 18:00 send. The second is a safety net: if
Telegram is unreachable at 18:00, the hourly one retries during the following
four hours so you still get the report that day. They cannot produce two reports
— the code records the date of each confirmed send and refuses to send twice on
the same date.

**Re-running `setupTriggers` is safe.** It deletes the old triggers before making
new ones, so you never end up with duplicates.

> Google fires "daily at 6pm" triggers at a random minute inside that hour, so
> the report arrives somewhere between 18:00 and 18:59. That is normal Apps
> Script behaviour and cannot be made exact.

---

## Step 9 — Deploy the web app (the page you actually use)

1. Click **Deploy** (top right) > **New deployment**.
2. Click the **gear icon** next to *Select type* and choose **Web app**.
3. Fill in:
   - **Description**: `v1`
   - **Execute as**: **Me** (your address)
   - **Who has access**: see the box below
4. Click **Deploy**, then **Authorize access** if prompted.
5. Copy the **Web app URL**. It ends in `/exec`.
6. Open it on your phone and add it to your home screen.

### Which access setting?

| If you want | Choose | Note |
|---|---|---|
| Only the tracker page, no Telegram commands | **Only myself** | Most private. You must be signed into the same Google account. |
| The two-way Telegram commands as well (step 10) | **Anyone** | Required — Telegram's servers are anonymous and cannot sign in. |

**If you choose "Anyone", add a key to the link**, so a guessed URL shows nothing:

1. Project Settings > Script Properties > **Add script property**.
2. **Property**: `UI_ACCESS_KEY`
3. **Value**: any long random phrase, e.g. `gia-signage-7fj3kd92`
4. Save.

Your tracker is now at `<web app URL>?k=gia-signage-7fj3kd92`. Bookmark *that*.
Without the `?k=` part the page refuses to open. This does not affect the
Telegram commands, which use their own separate secret.

> **Every time you change the code**, you must click **Deploy > Manage
> deployments > pencil icon > Version: New version > Deploy**, otherwise the web
> page keeps serving the old code. The 18:00 trigger always runs the newest
> code, so this only affects the page.

---

## Step 10 — (Optional) Two-way commands from your phone

This lets you message the bot `/report`, `/done 3`, `/add …` from anywhere.

**Requires "Who has access: Anyone" in step 9.**

1. **Tell the script its own address.** Project Settings (gear icon) > Script
   Properties > **Add script property**:
   - **Property**: `WEB_APP_URL`
   - **Value**: the `/exec` URL from step 9, with **no** `?k=` part on the end
   - Click **Save script properties**.
2. Back in the **Editor**, select **`setWebhook`** in the function dropdown and
   click **Run**. The log confirms `Webhook set.`
3. Message your bot `/help` from your phone. It should reply with the command
   list.

If step 2 reports that the URL looks wrong, check you copied the deployment URL
(ending in `/exec`) rather than the test URL (ending in `/dev`).

Commands: `/report`, `/list`, `/done 3`, `/note 3 <text>`,
`/add <title> | <deadline>`, `/status`, `/help`.

**Security**: the bot ignores any message that does not come from your configured
chat ID, and ignores any request that does not carry the secret that `setWebhook`
generated. A stranger who finds your bot gets silence.

To switch it off: run `deleteWebhook`, or untick the box in the web app's
Settings tab.

---

## Verifying that the first scheduled send really happened

Do this the morning after you set it up.

**Quickest check** — open the tracker, go to **Settings**, and look at the
**Send log** at the bottom. A successful run looks like:

```
2026-08-14 18:23:41   success — Sent 5 task(s) in 1 message(s) [daily-trigger].
```

`[daily-trigger]` means the 18:00 trigger did it. `[hourly-catchup]` means the
first attempt failed and the safety net covered for it — still fine, but worth
noticing if it keeps happening.

**Other ways to check:**

- **In the Sheet**: the `Log` tab holds the same information, and the `Config`
  tab has a `lastSent` row showing the date of the last confirmed send.
- **In Apps Script**: click **Executions** (the list icon) in the left sidebar to
  see every trigger run, including any that failed.
- **Right now, without waiting**: run `checkScheduleNow` from the editor. It
  prints a health summary — whether the token and chat ID are set, whether both
  triggers exist, and what the next run would decide to do.

**A useful trick to test the whole thing today rather than waiting until 18:00:**
open the Config tab in the Sheet, set `sendTime` to a few minutes ahead (say
`14:00` if it is currently 13:50), run `setupTriggers` again, and wait. Google
fires it at a random minute within that hour, so allow up to an hour. Set it back
to `18:00` and run `setupTriggers` once more afterwards.

---

## Troubleshooting

### The report did not arrive

Work through these in order:

1. **Check the Send log** (tracker > Settings, or the `Log` tab in the Sheet).
   The reason is almost always written there in plain English.
2. **No log entry at all?** The trigger did not run. Click the clock icon in
   Apps Script and confirm both triggers exist. If not, run `setupTriggers`.
3. **Check Executions** in Apps Script for failed runs and their error messages.
4. **Run `checkScheduleNow`** — it lists every reason the send might be skipped.

Common causes:

| Log says | What it means | Fix |
|---|---|---|
| `chat not found` | The chat ID is wrong | Re-run `findMyChatId` |
| `bot was blocked by the user` | You blocked the bot | Unblock it in Telegram |
| `Unauthorized` | The token is wrong or was revoked | Re-check `TG_BOT_TOKEN` in Script Properties |
| `The bot token is missing` | No Script Property set | Redo step 5 |
| `No chat ID is configured` | Empty `chatId` in Config | Redo step 6 |
| Nothing at all, on a Saturday | Working as intended | `weekdaysOnly` is on |

### It arrived, but at the wrong time

- Apps Script fires hourly triggers **at a random minute within the hour**. 18:37
  is normal for an 18:00 setting. This cannot be made exact.
- **Off by whole hours?** The timezone is wrong. Check the `timezone` row in the
  Config tab says `Asia/Phnom_Penh`, check `appsscript.json` has
  `"timeZone": "Asia/Phnom_Penh"`, then run `setupTriggers` again.
- **Changed the send time and nothing happened?** The trigger has the hour baked
  in when it is created. Changing the time in the web app's Settings rebuilds it
  automatically; changing it directly in the Sheet does not — run `setupTriggers`
  yourself after editing the Config tab by hand.

### I got the same report twice

1. **Check for duplicate triggers**: click the clock icon. There should be
   exactly one `runScheduledSend` and one `runCatchUpSend`. If there are more —
   which happens if an older version of `setupTriggers` was run repeatedly —
   run `setupTriggers` once. It clears them all out and rebuilds the correct two.
2. **Did you press "Send now"?** By design, a manual send does *not* cancel the
   18:00 one, so you can test freely without losing the real report. If you want
   a manual send to replace today's, tick *"Count this as today's scheduled
   send"* before sending.
3. **A long report is split into several messages.** Telegram refuses anything
   over 4096 characters, so the report is broken at task boundaries and sent in
   order. That is several messages, not several reports — the numbering runs
   continuously across them.

### "Authorization required" or "Script function not found"

- **Authorization required**: run any function manually once from the editor and
  complete the permission prompts (step 6). Triggers cannot ask for permission on
  your behalf.
- **After adding a new file or function**: save the project (`Ctrl+S`), then
  reload the Apps Script tab.
- **"You do not have permission to call …"**: the web app deployment is stale.
  Deploy > Manage deployments > pencil > Version: **New version** > Deploy.
- **The page loads but every action fails**: you are signed into a different
  Google account in that browser than the one that owns the script. Check the
  account avatar at the top right.

### The page says "This link is not complete"

You set `UI_ACCESS_KEY` but opened the URL without it. Add `?k=<your key>` to the
end. If you have lost the key, look it up in Project Settings > Script
Properties, or delete the property to switch the lock off.

### Rotating the bot token

If the token is ever exposed:

1. Message **@BotFather**, send `/revoke`, and pick your bot. The old token dies
   immediately.
2. Send `/token` to the same chat to get a fresh one.
3. In Apps Script: Project Settings > Script Properties > edit `TG_BOT_TOKEN`,
   paste the new value, save.
4. Run `sendTestMessage` to confirm.
5. If you use the webhook, run `setWebhook` again — the old registration points
   at the dead token.

Nothing else needs changing. The token is not stored anywhere else.

---

## Importing your old data

1. Open the tracker, go to **Settings**, scroll to **Import / export**.
2. Paste the whole contents of your JSON backup into the box.
3. Leave the mode as **Merge** (safest — it keeps anything already there and
   skips tasks whose id it has already seen, so importing twice does no harm).
4. Click **Import**.

It reports how many tasks came in, how many were skipped and why. Tasks keep
their original ids, and any `updates` history in the file is carried across so
the "Show history" panel still works.

The importer is deliberately forgiving: `subs` may be plain strings or objects,
`status` may be written as `hold` or `On Hold`, and deadlines may be
`2026-08-14`, `14/08/2026` or `14 Aug 2026`. Anything it genuinely cannot read is
listed in the result rather than silently dropped.

**Before a "Replace" import**, click **Export everything as JSON** first and keep
a copy somewhere safe.

You can also run `importSampleData` from the editor to load the three example
tasks from the brief and see the report format end to end.

---

## Everything you can run from the editor

Select the name in the function dropdown and click **Run**.

| Function | What it does |
|---|---|
| `setupTriggers` | Installs the schedule. Safe to re-run. |
| `sendTestMessage` | Sends a short test to check token + chat ID. |
| `findMyChatId` | Prints your Telegram chat ID. |
| `checkScheduleNow` | Health summary; explains what the next run would do. |
| `runAllTests` | Checks the report format and scheduling logic. Touches nothing. |
| `runLiveSheetTest` | Adds, edits and deletes one test task in the Sheet. |
| `importSampleData` | Loads the three example tasks. |
| `exportAsJson` | Prints a full backup to the log. |
| `removeTriggers` | Stops the automatic send entirely. |
| `setWebhook` / `deleteWebhook` / `getWebhookInfo` | Two-way command control. |
| `initSheets` | Recreates any tab you deleted by accident. |

There is also a **Daily Tracker** menu inside the Sheet itself (reload the Sheet
once after pasting the code) with the common ones.
