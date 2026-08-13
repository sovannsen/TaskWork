/**
 * The scheduled send, and the logic that keeps it honest.
 *
 * HOW THE SCHEDULE WORKS HERE
 * ---------------------------
 * Vercel runs cron jobs from `vercel.json`, in UTC, and calls /api/cron. On the
 * free Hobby plan a cron job may only fire ONCE PER DAY. That is the one real
 * downgrade from the Apps Script build, which could also run an hourly retry.
 *
 * Two things make up for it:
 *
 *   1. The schedule is defined by Vercel, so /api/cron does not second-guess
 *      the hour. When Vercel calls it, that IS the send moment. (This is why
 *      changing the send time means editing vercel.json and redeploying —
 *      cronExpressionFor() below works out what to put there.)
 *
 *   2. Opportunistic catch-up. Any request to the app — opening the page,
 *      messaging the bot — checks whether today's report is due and still
 *      unsent, and sends it if so. It costs nothing when there is nothing to
 *      do, and it means a failed cron is usually repaired the next time you
 *      touch your phone rather than being lost for the day.
 *
 * WHY DUPLICATES CANNOT HAPPEN
 * ----------------------------
 *   - `lastSent` holds the yyyy-MM-dd of the last CONFIRMED send. Anything that
 *     finds today's date there returns immediately, before contacting Telegram.
 *   - `lastSent` is written ONLY after Telegram confirms every part. A failure
 *     leaves it untouched, so the next attempt retries instead of skipping.
 *   - A send lock, separate from the write lock, means two sends can never
 *     overlap even if the cron and a catch-up fire at the same instant.
 */

import { KEY_SEND_LOCK } from './constants.js';
import { buildReport, splitForTelegram } from './report.js';
import { archiveOldDone } from './tasks.js';
import { sendTelegramParts } from './telegram.js';
import { formatLongDate, hourInZone, isIsoDate, isoDate, isWeekendIso, parseHour, truthy } from './util.js';

/**
 * Decides whether this run should send. Pure apart from reading the clock,
 * so the decision table can be tested directly.
 * Returns { send, reason }.
 */
export function shouldSendNow(config, now, source) {
  if (source === 'manual') return { send: true, reason: 'manual' };

  if (!truthy(config.enabled)) return { send: false, reason: 'disabled' };

  const tz = config.timezone;
  const todayIso = isoDate(now, tz);

  if (truthy(config.weekdaysOnly) && isWeekendIso(todayIso)) {
    return { send: false, reason: 'weekend' };
  }

  // The idempotency guard, checked before anything is sent.
  if (config.lastSent === todayIso) return { send: false, reason: 'already-sent' };

  // Vercel's cron decides the moment; we do not re-check the hour, or a
  // mismatch between vercel.json and the sendTime setting would mean no report
  // at all rather than one at a slightly different time.
  if (source === 'cron') return { send: true, reason: 'due' };

  // The opportunistic catch-up is bounded, so a report cannot turn up at 3am.
  const hour = hourInZone(now, tz);
  const sendHour = parseHour(config.sendTime);
  if (hour < sendHour) return { send: false, reason: 'too-early' };

  const windowHours = Number(config.catchUpHours) > 0 ? Number(config.catchUpHours) : 4;
  if (hour >= sendHour + windowHours) return { send: false, reason: 'catch-up-window-closed' };

  return { send: true, reason: 'due' };
}

/**
 * Builds and sends the report, then records the outcome.
 *
 * Order matters: send first, and only write lastSent once Telegram has
 * confirmed every part.
 */
export async function runSend(store, { source = 'cron', overrides = {}, env = process.env } = {}) {
  try {
    return await store.lock(KEY_SEND_LOCK, async () => {
      const doc = await store.read();
      const tz = doc.config.timezone;
      const now = new Date();
      const todayIso = isoDate(now, tz);

      const decision = shouldSendNow(doc.config, now, source);
      if (!decision.send) {
        // Quiet outcomes (weekend, already sent, too early) are not logged:
        // the catch-up runs on every request, and logging them would bury the
        // entries that matter.
        return { sent: false, reason: decision.reason };
      }

      if (!doc.config.chatId) {
        await store.log('failed', 'No chat ID is set, so there was nowhere to send the report.', 0);
        return { sent: false, reason: 'no-chat-id', error: 'No chat ID is set.' };
      }

      const opts = {
        heading: overrides.heading !== undefined ? overrides.heading : doc.config.heading,
        todayIso: overrides.todayIso || todayIso,
        includeDone: overrides.includeDone !== undefined ? truthy(overrides.includeDone) : truthy(doc.config.includeDone),
        subItemMode: overrides.subItemMode || doc.config.subItemMode
      };

      const report = buildReport(doc.tasks, opts);
      const parts = splitForTelegram(report.heading, report.blocks);

      // Tell me about days that failed earlier, on this successful run.
      const missed = (doc.config.missedDays || []).filter(d => d !== todayIso && isIsoDate(d));
      if (missed.length && source !== 'manual') {
        parts.push(
          `Heads up: the daily report did not go out on ${missed.map(formatLongDate).join(', ')}. ` +
          'Those days were missed because Telegram could not be reached. Nothing was lost — the tasks are all still in the tracker.'
        );
      }

      try {
        const count = await sendTelegramParts(doc.config.chatId, parts, env);

        // Confirmed delivered. Only now is it safe to mark the day done.
        // Re-reads the document so a task you edited during the send is kept.
        await store.mutate(fresh => {
          if (source !== 'manual' || truthy(overrides.markAsSent)) {
            fresh.config.lastSent = todayIso;
          }
          fresh.config.missedDays = [];
          fresh.config.lastListIds = report.ids;

          if (source !== 'manual') {
            const archived = archiveOldDone(fresh, todayIso);
            if (archived) {
              store.addLog(fresh, 'archive', `Archived ${archived} finished task(s) older than ${fresh.config.archiveAfterDays} days.`, 0);
            }
          }
          store.addLog(fresh, source === 'manual' ? 'manual' : 'success',
            `Sent ${report.taskCount} task(s) in ${count} message(s) [${source}].`, count);
        });

        return { sent: true, reason: 'sent', messages: count, taskCount: report.taskCount, text: report.text };
      } catch (err) {
        const message = err?.message || String(err);

        // Record the miss so the next successful run can report it. Scheduled
        // runs only — a failed manual send is visible on screen straight away.
        await store.mutate(fresh => {
          if (source !== 'manual') {
            const days = new Set(fresh.config.missedDays || []);
            days.add(todayIso);
            fresh.config.missedDays = [...days].slice(-10);
          }
          store.addLog(fresh, source === 'manual' ? 'manual-failed' : 'failed', `${message} [${source}]`, 0);
        });

        const failure = new Error(message);
        failure.reported = true;
        throw failure;
      }
    }, { seconds: 90, waitMs: source === 'manual' ? 3000 : 500, busyMessage: 'A send is already running. Try again in a few seconds.' });
  } catch (err) {
    // A busy lock during an automatic run is not an error: it means another
    // request is already doing exactly this work.
    if (err.busy && source !== 'manual') return { sent: false, reason: 'busy' };
    throw err;
  }
}

/**
 * Called from ordinary requests. Never throws and never delays the response
 * meaningfully when there is nothing to do — the first check is one read.
 */
export async function maybeCatchUp(store, env = process.env) {
  try {
    return await runSend(store, { source: 'catchup', env });
  } catch (err) {
    return { sent: false, reason: 'error', error: err?.message || String(err) };
  }
}

/**
 * Works out the UTC cron expression for a local send time, which is what
 * `vercel.json` needs. Vercel cron schedules are always UTC, and getting this
 * wrong by a whole timezone is the easiest mistake to make in this whole build,
 * so the app computes it rather than asking anyone to do the arithmetic.
 *
 *   cronExpressionFor('18:00', 'Asia/Phnom_Penh') -> '0 11 * * *'
 */
export function cronExpressionFor(sendTime, timeZone, referenceDate = new Date()) {
  const [hours, minutes] = String(sendTime).split(':').map(Number);
  const offset = timeZoneOffsetMinutes(timeZone, referenceDate);

  let total = hours * 60 + minutes - offset;
  total = ((total % 1440) + 1440) % 1440;

  const utcHour = Math.floor(total / 60);
  const utcMinute = total % 60;
  return { hour: utcHour, minute: utcMinute, expression: `${utcMinute} ${utcHour} * * *` };
}

/** Minutes a timezone is ahead of UTC at a given instant. +07:00 -> 420. */
export function timeZoneOffsetMinutes(timeZone, date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
  }).formatToParts(date);

  const g = t => Number(parts.find(p => p.type === t).value);
  const asIfUtc = Date.UTC(g('year'), g('month') - 1, g('day'), g('hour'), g('minute'), g('second'));
  return Math.round((asIfUtc - date.getTime()) / 60000);
}
