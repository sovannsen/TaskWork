/**
 * The commands you can send the bot from your phone.
 *
 * Separated from the webhook route so the whole command surface can be tested
 * without pretending to be Telegram.
 */

import { STATUS_LABEL } from './constants.js';
import { selectReportTasks } from './report.js';
import { runSend } from './scheduler.js';
import { createTask, updateTask } from './tasks.js';
import { daysBetweenIso, formatShortDate, isoDate, parseDateInput } from './util.js';

export function helpText() {
  return [
    'Daily Work Tracker commands:',
    '',
    '/report — send today\'s report now',
    '/list — numbered list of open tasks',
    '/done 3 — mark task 3 finished',
    '/note 3 Waiting on supplier — replace the status note on task 3',
    '/add Fix pylon sign | 20 Aug 2026 — add a task (the deadline after | is optional)',
    '/status — check the schedule is healthy',
    '/help — this list',
    '',
    'The numbers are the ones from the most recent /list or daily report.'
  ].join('\n');
}

/**
 * Turns the number you typed into a task.
 *
 * Resolved against the list stored when the last report or /list was sent, so
 * the numbers keep meaning what they meant on screen even after a task is
 * completed. Falls back to the current order if no list has been sent yet.
 */
export function resolveTaskByNumber(doc, n) {
  const byId = new Map(doc.tasks.map(t => [t.id, t]));
  const ids = doc.config.lastListIds || [];

  if (ids.length >= n && byId.has(ids[n - 1])) return byId.get(ids[n - 1]);
  return selectReportTasks(doc.tasks, false)[n - 1] || null;
}

/** Parses "/done@MyBot 3" and dispatches. Always returns reply text. */
export async function routeCommand(store, rawText, env = process.env) {
  const text = String(rawText || '').trim();
  if (!text) return '';
  if (!text.startsWith('/')) return 'Send /help to see what I can do.';

  const spaceAt = text.indexOf(' ');
  let command = (spaceAt === -1 ? text : text.slice(0, spaceAt)).slice(1).toLowerCase();
  const rest = spaceAt === -1 ? '' : text.slice(spaceAt + 1).trim();

  const atAt = command.indexOf('@');
  if (atAt !== -1) command = command.slice(0, atAt);

  switch (command) {
    case 'start':
    case 'help':
      return helpText();
    case 'report':
      return cmdReport(store, env);
    case 'list':
      return cmdList(store);
    case 'done':
      return cmdDone(store, rest);
    case 'note':
      return cmdNote(store, rest);
    case 'add':
      return cmdAdd(store, rest);
    case 'status':
      return cmdStatus(store, env);
    default:
      return `I do not know /${command}. Send /help for the list.`;
  }
}

async function cmdReport(store, env) {
  try {
    await runSend(store, { source: 'manual', env });
    // runSend has already delivered the report, so there is nothing more to
    // say — returning '' avoids sending a redundant second message.
    return '';
  } catch (err) {
    return `Could not send the report: ${err?.message || err}`;
  }
}

/**
 * A short list of open tasks, in the same order as the report, storing the ids
 * so /done 3 and /note 3 mean the same "3" you are looking at.
 */
async function cmdList(store) {
  return store.mutate(doc => {
    const picked = selectReportTasks(doc.tasks, false);
    if (!picked.length) return 'No open tasks.';

    const todayIso = isoDate(new Date(), doc.config.timezone);
    const lines = picked.map((t, i) => {
      const bits = [`${i + 1}. ${t.title}`];
      if (t.deadline) {
        const left = daysBetweenIso(todayIso, t.deadline);
        const when = left === 0 ? 'today' : (left < 0 ? `${Math.abs(left)}d late` : `in ${left}d`);
        bits.push(`(${formatShortDate(t.deadline)}, ${when})`);
      }
      bits.push(`[${STATUS_LABEL[t.status]}]`);
      return bits.join(' ');
    });

    doc.config.lastListIds = picked.map(t => t.id);
    return lines.join('\n');
  });
}

async function cmdDone(store, rest) {
  const n = parseInt(String(rest).trim(), 10);
  if (!n || n < 1) return 'Which one? Send /done 3, using a number from /list.';

  return store.mutate(doc => {
    const task = resolveTaskByNumber(doc, n);
    if (!task) return `There is no task number ${n}. Send /list to see the current numbers.`;
    updateTask(doc, { id: task.id, status: 'done' });
    return `Marked done: ${task.title}`;
  });
}

async function cmdNote(store, rest) {
  const match = String(rest || '').trim().match(/^(\d+)\s+([\s\S]+)$/);
  if (!match) return 'Send /note 3 followed by the new status text.';

  const n = parseInt(match[1], 10);
  const note = match[2].trim();

  return store.mutate(doc => {
    const task = resolveTaskByNumber(doc, n);
    if (!task) return `There is no task number ${n}. Send /list to see the current numbers.`;
    try {
      updateTask(doc, { id: task.id, note });
      return `Updated ${task.title}\nStatus: ${note}`;
    } catch (err) {
      return `Could not update: ${err?.message || err}`;
    }
  });
}

/** "/add Wooden A Stand | 20 Aug 2026" — the part after the last | is the deadline. */
async function cmdAdd(store, rest) {
  const text = String(rest || '').trim();
  if (!text) return 'Send /add followed by a title, for example:\n/add Check pylon lighting | 20 Aug 2026';

  return store.mutate(doc => {
    let title = text;
    let deadline = '';

    const pipe = text.lastIndexOf('|');
    if (pipe !== -1) {
      const parsed = parseDateInput(text.slice(pipe + 1).trim(), doc.config.timezone);
      if (parsed) {
        deadline = parsed;
        title = text.slice(0, pipe).trim();
      }
      // If what follows the pipe is not a date it stays part of the title,
      // rather than silently throwing away something that was typed.
    }

    try {
      const task = createTask(doc, { title, deadline, status: 'pending' });
      return `Added: ${task.title}` +
        (task.deadline ? `\nDeadline: ${formatShortDate(task.deadline)}` : '\nNo deadline set.');
    } catch (err) {
      return `Could not add that: ${err?.message || err}`;
    }
  });
}

async function cmdStatus(store, env) {
  const doc = await store.read();
  const now = new Date();

  return [
    `Local time:    ${isoDate(now, doc.config.timezone)} (${doc.config.timezone})`,
    `Send time:     ${doc.config.sendTime}`,
    `Enabled:       ${doc.config.enabled ? 'yes' : 'NO'}`,
    `Weekdays only: ${doc.config.weekdaysOnly ? 'yes' : 'no'}`,
    `Last sent:     ${doc.config.lastSent || 'never'}`,
    `Missed days:   ${(doc.config.missedDays || []).join(', ') || 'none'}`,
    `Bot token:     ${env.TG_BOT_TOKEN ? 'set' : 'MISSING'}`,
    `Cron secret:   ${env.CRON_SECRET ? 'set' : 'MISSING — the scheduled send will refuse to run'}`
  ].join('\n');
}
