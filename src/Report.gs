/**
 * Report.gs — builds the Telegram report text.
 *
 * Everything in this file is pure: it takes task objects in and returns strings
 * out, with no Sheet or network access. That is what lets Tests.gs check the
 * exact output character by character.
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

/**
 * Orders tasks for the report: status group first (In Progress -> On Hold ->
 * Pending -> Done), then earliest deadline first inside each group. Tasks with
 * no deadline sort after dated ones. sortOrder and created break remaining ties
 * so the order never wobbles between two runs.
 */
function compareForReport_(a, b) {
  var ra = STATUS_RANK[a.status], rb = STATUS_RANK[b.status];
  if (ra === undefined) ra = 99;
  if (rb === undefined) rb = 99;
  if (ra !== rb) return ra - rb;

  var da = a.deadline || '', db = b.deadline || '';
  if (da && db) { if (da !== db) return da < db ? -1 : 1; }
  else if (da !== db) return da ? -1 : 1; // a dated task outranks an undated one

  var sa = Number(a.sortOrder) || 0, sb = Number(b.sortOrder) || 0;
  if (sa !== sb) return sa - sb;

  var ca = a.created || '', cb = b.created || '';
  if (ca !== cb) return ca < cb ? -1 : 1;
  return String(a.id) < String(b.id) ? -1 : 1;
}

/** The tasks that belong in a report, in report order. */
function selectReportTasks_(tasks, includeDone) {
  var picked = [];
  for (var i = 0; i < tasks.length; i++) {
    var t = tasks[i];
    if (t.archived) continue;
    if (t.status === 'done' && !includeDone) continue;
    picked.push(t);
  }
  picked.sort(compareForReport_);
  return picked;
}

/**
 * Renders one numbered task block: the title line, then any sub-items on
 * "- " lines, then the Status line. No trailing newline — the caller joins
 * blocks with a blank line between them.
 */
function renderTaskBlock_(task, number, opts) {
  var lines = [];
  var deadline = task.deadline ? ' (Deadline: ' + formatShortDate_(task.deadline) + ')' : '';
  lines.push(number + '. ' + task.title + deadline);

  var subs = task.subs || [];
  for (var i = 0; i < subs.length; i++) {
    var sub = subs[i];
    if (!sub || !sub.text) continue;
    // subItemMode 'open' hides finished sub-items; 'all' (the default) lists
    // every one exactly as the sample report does.
    if (opts && opts.subItemMode === 'open' && sub.done) continue;
    lines.push('- ' + sub.text);
  }

  // A task with no note falls back to its status label, e.g. "Status: On Pending."
  var note = String(task.note == null ? '' : task.note).trim();
  if (!note) note = (STATUS_LABEL[task.status] || 'Open') + '.';
  lines.push('Status: ' + note);

  return lines.join('\n');
}

/**
 * Builds the whole report.
 *
 * opts: { heading, todayIso, includeDone, subItemMode }
 * returns { heading, blocks, text, ids, taskCount }
 *
 * `blocks` is kept separate from `text` so splitForTelegram_ can break the
 * message on task boundaries rather than mid-sentence.
 */
function buildReport_(tasks, opts) {
  opts = opts || {};
  var heading = String(opts.heading || DEFAULT_CONFIG.heading).trim() + ' | ' + formatLongDate_(opts.todayIso) + ':';
  var picked = selectReportTasks_(tasks || [], !!opts.includeDone);

  if (!picked.length) {
    return {
      heading: heading,
      blocks: ['Nothing to report.'],
      text: heading + '\n\n' + 'Nothing to report.',
      ids: [],
      taskCount: 0
    };
  }

  var blocks = [];
  var ids = [];
  for (var i = 0; i < picked.length; i++) {
    blocks.push(renderTaskBlock_(picked[i], i + 1, opts));
    ids.push(picked[i].id);
  }

  return {
    heading: heading,
    blocks: blocks,
    text: heading + '\n\n' + blocks.join('\n\n'),
    ids: ids,
    taskCount: picked.length
  };
}

/**
 * Splits a report into Telegram-sized messages.
 *
 * Telegram rejects anything over 4096 characters. We pack whole task blocks
 * into each message and never break one in half, so a task never straddles two
 * messages. Only if a single task is somehow larger than the limit on its own
 * do we fall back to splitting it on line boundaries.
 */
function splitForTelegram_(heading, blocks, limit) {
  limit = limit || SAFE_LIMIT;
  var parts = [];
  var current = '';

  // Pathological case: a heading longer than one message.
  if (heading.length > limit) {
    var headChunks = hardSplitText_(heading, limit);
    for (var h = 0; h < headChunks.length - 1; h++) parts.push(headChunks[h]);
    current = headChunks[headChunks.length - 1];
  } else {
    current = heading;
  }

  for (var i = 0; i < blocks.length; i++) {
    var block = blocks[i];
    var candidate = current ? current + '\n\n' + block : block;

    if (candidate.length <= limit) {
      current = candidate;
      continue;
    }

    // The block does not fit alongside what we have — close this message off.
    if (current) { parts.push(current); current = ''; }

    if (block.length <= limit) {
      current = block;
      continue;
    }

    // One enormous task. Break it on line boundaries as a last resort.
    var chunks = hardSplitText_(block, limit);
    for (var c = 0; c < chunks.length - 1; c++) parts.push(chunks[c]);
    current = chunks[chunks.length - 1];
  }

  if (current) parts.push(current);
  return parts;
}

/** Splits oversized text on newlines, then mid-line only if a line itself is too long. */
function hardSplitText_(text, limit) {
  var out = [];
  var lines = String(text).split('\n');
  var buf = '';

  for (var i = 0; i < lines.length; i++) {
    var line = lines[i];

    while (line.length > limit) {
      if (buf) { out.push(buf); buf = ''; }
      out.push(line.slice(0, limit));
      line = line.slice(limit);
    }

    var candidate = buf ? buf + '\n' + line : line;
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

/**
 * Convenience wrapper used by the scheduler, the UI preview and /report:
 * reads the sheet once, builds the report, returns the message parts too.
 */
function composeReport_(overrides) {
  overrides = overrides || {};
  var cfg = getConfig_();
  var tz = cfg.timezone || DEFAULT_CONFIG.timezone;
  var tasks = readTasks_();

  var opts = {
    heading: overrides.heading !== undefined ? overrides.heading : cfg.heading,
    todayIso: overrides.todayIso || isoDate_(new Date(), tz),
    includeDone: overrides.includeDone !== undefined ? truthy_(overrides.includeDone) : truthy_(cfg.includeDone),
    subItemMode: overrides.subItemMode || cfg.subItemMode || 'all'
  };

  var report = buildReport_(tasks, opts);
  report.parts = splitForTelegram_(report.heading, report.blocks, SAFE_LIMIT);
  report.opts = opts;
  return report;
}
