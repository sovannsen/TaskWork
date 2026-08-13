/**
 * The report builder.
 *
 * Pure: task objects in, strings out. No storage, no network. That is what
 * lets the format be asserted character-by-character in the tests, and it is
 * why moving the app from Apps Script to Vercel could not change the output.
 *
 * Target format:
 *
 *   Task on Hold | 8 August 2026:
 *
 *   1. Wooden A Stand — Google Review (Deadline: 14 Aug 2026)
 *   Status: PO is processing and now starting to work with supplier...
 *
 *   2. GIA Directory Unit (Deadline: 8 Aug 2026)
 *   - G1109 — 88 Pawnshop Co., Ltd.
 *   - GIA 36F — SASC Study Abroad Service Centre
 *   Status: Tomorrow will go to put the mock on each unit...
 */

import { DEFAULT_CONFIG, SAFE_LIMIT, STATUS_LABEL, STATUS_RANK } from './constants.js';
import { formatLongDate, formatShortDate } from './util.js';

/**
 * Report order: status group first (In Progress -> On Hold -> Pending -> Done),
 * then earliest deadline within each group. Undated tasks sort after dated
 * ones. sortOrder, created and id break remaining ties so the order never
 * wobbles between two runs.
 */
export function compareForReport(a, b) {
  const ra = STATUS_RANK[a.status] ?? 99;
  const rb = STATUS_RANK[b.status] ?? 99;
  if (ra !== rb) return ra - rb;

  const da = a.deadline || '';
  const db = b.deadline || '';
  if (da && db) {
    if (da !== db) return da < db ? -1 : 1;
  } else if (da !== db) {
    return da ? -1 : 1; // a dated task outranks an undated one
  }

  const sa = Number(a.sortOrder) || 0;
  const sb = Number(b.sortOrder) || 0;
  if (sa !== sb) return sa - sb;

  const ca = a.created || '';
  const cb = b.created || '';
  if (ca !== cb) return ca < cb ? -1 : 1;
  return String(a.id) < String(b.id) ? -1 : 1;
}

/** The tasks that belong in a report, in report order. */
export function selectReportTasks(tasks, includeDone) {
  return tasks
    .filter(t => !t.archived && (t.status !== 'done' || includeDone))
    .sort(compareForReport);
}

/**
 * One numbered task block: title line, any sub-items on "- " lines, then the
 * Status line. No trailing newline — the caller joins blocks with a blank line.
 */
export function renderTaskBlock(task, number, opts = {}) {
  const lines = [];
  const deadline = task.deadline ? ` (Deadline: ${formatShortDate(task.deadline)})` : '';
  lines.push(`${number}. ${task.title}${deadline}`);

  for (const sub of task.subs || []) {
    if (!sub || !sub.text) continue;
    // 'open' hides finished sub-items; 'all' (the default) lists every one,
    // exactly as the sample report does.
    if (opts.subItemMode === 'open' && sub.done) continue;
    lines.push(`- ${sub.text}`);
  }

  // A task with no note falls back to its status label, e.g. "Status: On Pending."
  const note = String(task.note ?? '').trim();
  lines.push(`Status: ${note || `${STATUS_LABEL[task.status] || 'Open'}.`}`);

  return lines.join('\n');
}

/**
 * Builds the whole report.
 *
 * `blocks` is kept separate from `text` so splitForTelegram can break the
 * message on task boundaries rather than mid-sentence.
 */
export function buildReport(tasks, opts = {}) {
  const heading = `${String(opts.heading || DEFAULT_CONFIG.heading).trim()} | ${formatLongDate(opts.todayIso)}:`;
  const picked = selectReportTasks(tasks || [], !!opts.includeDone);

  if (!picked.length) {
    return {
      heading,
      blocks: ['Nothing to report.'],
      text: `${heading}\n\nNothing to report.`,
      ids: [],
      taskCount: 0
    };
  }

  const blocks = picked.map((t, i) => renderTaskBlock(t, i + 1, opts));
  return {
    heading,
    blocks,
    text: `${heading}\n\n${blocks.join('\n\n')}`,
    ids: picked.map(t => t.id),
    taskCount: picked.length
  };
}

/**
 * Splits a report into Telegram-sized messages.
 *
 * Telegram rejects anything over 4096 characters. Whole task blocks are packed
 * into each message and never broken in half, so a task cannot straddle two
 * messages. Only a single task larger than the limit on its own falls back to
 * splitting on line boundaries.
 */
export function splitForTelegram(heading, blocks, limit = SAFE_LIMIT) {
  const parts = [];
  let current = '';

  if (heading.length > limit) {
    const chunks = hardSplitText(heading, limit);
    parts.push(...chunks.slice(0, -1));
    current = chunks[chunks.length - 1];
  } else {
    current = heading;
  }

  for (const block of blocks) {
    const candidate = current ? `${current}\n\n${block}` : block;

    if (candidate.length <= limit) {
      current = candidate;
      continue;
    }

    // Does not fit alongside what we have — close this message off.
    if (current) { parts.push(current); current = ''; }

    if (block.length <= limit) {
      current = block;
      continue;
    }

    // One enormous task. Break it on line boundaries as a last resort.
    const chunks = hardSplitText(block, limit);
    parts.push(...chunks.slice(0, -1));
    current = chunks[chunks.length - 1];
  }

  if (current) parts.push(current);
  return parts;
}

/** Splits oversized text on newlines, then mid-line only if a line is too long. */
export function hardSplitText(text, limit) {
  const out = [];
  let buf = '';

  for (let line of String(text).split('\n')) {
    while (line.length > limit) {
      if (buf) { out.push(buf); buf = ''; }
      out.push(line.slice(0, limit));
      line = line.slice(limit);
    }

    const candidate = buf ? `${buf}\n${line}` : line;
    if (candidate.length <= limit) {
      buf = candidate;
    } else {
      if (buf) out.push(buf);
      buf = line;
    }
  }

  if (buf) out.push(buf);
  return out.length ? out : [''];
}
