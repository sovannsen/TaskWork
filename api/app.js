/**
 * /api/app — the single endpoint the web page talks to.
 *
 * Every request is POST { action, args } and every reply is
 * { ok: true, data } or { ok: false, error }, so the page can always show
 * something useful and can never claim a save succeeded when it did not.
 *
 * Keeping the UI on one function rather than a dozen means one cold start,
 * one place where the password is checked, and one list of everything the
 * browser is allowed to ask for — anything not in that list simply does not
 * exist as far as the internet is concerned.
 */

import { APP_VERSION, DEFAULT_CONFIG, LIMITS, USER_EDITABLE_CONFIG } from '../lib/constants.js';
import { checkAppAccess, ok, readBody, route } from '../lib/http.js';
import { exportFromDoc, importIntoDoc } from '../lib/import.js';
import { buildReport, splitForTelegram } from '../lib/report.js';
import { cronExpressionFor, maybeCatchUp, runSend } from '../lib/scheduler.js';
import { createStore } from '../lib/store.js';
import {
  createTask, decorateTasks, deleteTask, getHistory, restoreTask, updateTask
} from '../lib/tasks.js';
import { findChatIds, getWebhookInfo, hasTelegramToken, setWebhook } from '../lib/telegram.js';
import {
  clean, formatLongDate, isoDate, isValidTimeZone, normalizeSendTime,
  parseHour, stripControl, truthy
} from '../lib/util.js';

/** The public URL of this deployment, used when registering the webhook. */
function publicUrl(req, env = process.env) {
  if (env.PUBLIC_URL) return String(env.PUBLIC_URL).replace(/\/+$/, '');
  const host = req.headers['x-forwarded-host'] || req.headers.host;
  return `https://${host}`;
}

function publicConfig(config) {
  return {
    heading: config.heading,
    sendTime: config.sendTime,
    timezone: config.timezone,
    weekdaysOnly: config.weekdaysOnly,
    includeDone: config.includeDone,
    chatId: config.chatId,
    enabled: config.enabled,
    webhookEnabled: config.webhookEnabled,
    subItemMode: config.subItemMode,
    catchUpHours: config.catchUpHours,
    lastSent: config.lastSent
  };
}

const actions = {
  async apiBootstrap({ store, req }) {
    const doc = await store.read();
    const todayIso = isoDate(new Date(), doc.config.timezone);
    const cron = cronExpressionFor(doc.config.sendTime, doc.config.timezone);

    return {
      today: todayIso,
      todayLabel: formatLongDate(todayIso),
      timezone: doc.config.timezone,
      version: APP_VERSION,
      tasks: decorateTasks(doc.tasks.filter(t => !t.archived), todayIso),
      config: publicConfig(doc.config),
      log: doc.log.slice(-10).reverse(),
      health: {
        hasToken: hasTelegramToken(),
        hasChatId: !!doc.config.chatId,
        storage: store.backendName,
        // The schedule lives in vercel.json, not in the database, so the page
        // shows what it should say and whether it currently matches.
        cronExpression: cron.expression,
        cronHint: `vercel.json should contain "schedule": "${cron.expression}" for ${doc.config.sendTime} ${doc.config.timezone}`,
        publicUrl: publicUrl(req)
      }
    };
  },

  async apiListTasks({ store }) {
    const doc = await store.read();
    const todayIso = isoDate(new Date(), doc.config.timezone);
    return { today: todayIso, tasks: decorateTasks(doc.tasks.filter(t => !t.archived), todayIso) };
  },

  async apiCreateTask({ store, args: [payload] }) {
    return store.mutate(doc => {
      const task = createTask(doc, payload);
      return decorateTasks([task], isoDate(new Date(), doc.config.timezone))[0];
    });
  },

  async apiUpdateTask({ store, args: [payload] }) {
    return store.mutate(doc => {
      const task = updateTask(doc, payload);
      return decorateTasks([task], isoDate(new Date(), doc.config.timezone))[0];
    });
  },

  async apiDeleteTask({ store, args: [id] }) {
    return store.mutate(doc => deleteTask(doc, id)); // the raw snapshot, for Undo
  },

  async apiRestoreTask({ store, args: [snapshot] }) {
    return store.mutate(doc => {
      const task = restoreTask(doc, snapshot);
      return decorateTasks([task], isoDate(new Date(), doc.config.timezone))[0];
    });
  },

  async apiGetHistory({ store, args: [taskId] }) {
    if (!taskId) throw new Error('No task was selected.');
    const doc = await store.read();
    return getHistory(doc, taskId);
  },

  async apiSaveConfig({ store, args: [patch] }) {
    if (!patch || typeof patch !== 'object') throw new Error('No settings were received.');

    return store.mutate(doc => {
      for (const [key, value] of Object.entries(patch)) {
        if (!USER_EDITABLE_CONFIG.includes(key)) continue; // ignore internal keys

        switch (key) {
          case 'heading': {
            const heading = stripControl(clean(value, LIMITS.heading));
            if (!heading) throw new Error('The report heading cannot be empty.');
            doc.config.heading = heading;
            break;
          }
          case 'sendTime':
            parseHour(value); // throws with a readable message if malformed
            doc.config.sendTime = normalizeSendTime(value);
            break;
          case 'timezone': {
            const tz = clean(value, 64);
            if (!isValidTimeZone(tz)) {
              throw new Error(`"${tz}" is not a timezone I recognise. Try Asia/Phnom_Penh.`);
            }
            doc.config.timezone = tz;
            break;
          }
          case 'chatId': {
            const chatId = clean(value, LIMITS.chatId);
            if (chatId && !/^-?\d+$/.test(chatId)) {
              throw new Error('A Telegram chat ID is a number, like 123456789 or -1001234567890.');
            }
            doc.config.chatId = chatId;
            break;
          }
          case 'catchUpHours': {
            const hours = Number(value);
            if (!(hours >= 1 && hours <= 12)) throw new Error('The catch-up window must be between 1 and 12 hours.');
            doc.config.catchUpHours = Math.round(hours);
            break;
          }
          case 'subItemMode':
            doc.config.subItemMode = String(value).toLowerCase() === 'open' ? 'open' : 'all';
            break;
          default:
            doc.config[key] = truthy(value);
        }
      }

      const cron = cronExpressionFor(doc.config.sendTime, doc.config.timezone);
      return {
        config: publicConfig(doc.config),
        cronExpression: cron.expression,
        // Unlike the Apps Script build, changing the time here cannot rebuild
        // the schedule — Vercel reads it from vercel.json at deploy time. Say
        // so plainly instead of letting the setting look like it took effect.
        scheduleNote: `Vercel reads the schedule from vercel.json, so this change is not live yet. Set "schedule": "${cron.expression}" there and redeploy.`
      };
    });
  },

  async apiPreviewReport({ store, args: [overrides = {}] }) {
    const doc = await store.read();
    const todayIso = isoDate(new Date(), doc.config.timezone);

    const report = buildReport(doc.tasks, {
      heading: overrides.heading !== undefined ? overrides.heading : doc.config.heading,
      todayIso,
      includeDone: overrides.includeDone !== undefined ? truthy(overrides.includeDone) : doc.config.includeDone,
      subItemMode: doc.config.subItemMode
    });

    return {
      text: report.text,
      parts: splitForTelegram(report.heading, report.blocks).length,
      characters: report.text.length,
      taskCount: report.taskCount
    };
  },

  async apiSendNow({ store, args: [overrides = {}] }) {
    const result = await runSend(store, { source: 'manual', overrides });
    if (!result.sent) throw new Error(result.error || `The report was not sent (${result.reason}).`);
    return result;
  },

  async apiGetLog({ store, args: [limit = 10] }) {
    const doc = await store.read();
    return doc.log.slice(-Math.min(Number(limit) || 10, 50)).reverse();
  },

  async apiImportJson({ store, args: [text, mode] }) {
    return store.mutate(doc => importIntoDoc(doc, text, mode));
  },

  async apiExportJson({ store }) {
    const doc = await store.read();
    return exportFromDoc(doc);
  },

  /** Setup helpers, so none of this needs a terminal. */
  async apiFindChatId() {
    const chats = await findChatIds();
    if (!chats.length) {
      const info = await getWebhookInfo().catch(() => null);
      if (info?.url) {
        return { chats: [], note: 'No recent messages, because a webhook is active. Send the bot a message and try again — if it still finds nothing, turn the webhook off, retry, then turn it back on.' };
      }
      return { chats: [], note: 'No messages found. Open Telegram, send your bot any message, then try again.' };
    }
    return { chats, note: 'Pick the chat that is you, then Save settings.' };
  },

  async apiSetupWebhook({ store, req }) {
    const secret = process.env.TG_WEBHOOK_SECRET;
    if (!secret) {
      throw new Error('TG_WEBHOOK_SECRET is not set. Add it as an Environment Variable in Vercel (any long random text will do) and redeploy — see SETUP-VERCEL.md step 5.');
    }
    const url = publicUrl(req);
    await setWebhook(url, secret);
    await store.log('webhook', 'Webhook registered.', 0);
    return { url: `${url}/api/telegram`, note: 'Message your bot /help to try it.' };
  },

  async apiWebhookInfo() {
    const info = await getWebhookInfo();
    return {
      url: info?.url || '',
      pendingUpdates: info?.pending_update_count ?? 0,
      lastError: info?.last_error_message || ''
    };
  },

  /** Health summary, the equivalent of the Apps Script checkScheduleNow(). */
  async apiStatus({ store, req }) {
    const doc = await store.read();
    const now = new Date();
    const todayIso = isoDate(now, doc.config.timezone);
    const cron = cronExpressionFor(doc.config.sendTime, doc.config.timezone);

    return {
      localTime: isoDate(now, doc.config.timezone),
      today: todayIso,
      lastSent: doc.config.lastSent || 'never',
      missedDays: doc.config.missedDays,
      enabled: doc.config.enabled,
      weekdaysOnly: doc.config.weekdaysOnly,
      hasToken: hasTelegramToken(),
      hasChatId: !!doc.config.chatId,
      hasCronSecret: !!process.env.CRON_SECRET,
      hasWebhookSecret: !!process.env.TG_WEBHOOK_SECRET,
      storage: store.backendName,
      cronExpression: cron.expression,
      publicUrl: publicUrl(req)
    };
  }
};

export default route(async (req, res) => {
  checkAppAccess(req);

  const { action, args = [] } = readBody(req);
  const handler = actions[action];
  if (!handler) throw new Error(`Unknown action "${action}".`);

  const store = createStore();
  const data = await handler({ store, req, args: Array.isArray(args) ? args : [args] });

  // Opportunistic catch-up: every time the page is opened, check whether
  // today's report is due and still unsent. This is what compensates for
  // Vercel's free plan allowing only one cron run per day. It is skipped for
  // actions that are themselves about sending, to avoid doing it twice.
  if (action === 'apiBootstrap') {
    maybeCatchUp(store).catch(() => {});
  }

  return ok(res, data);
}, { methods: ['POST'] });
