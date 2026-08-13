/**
 * Bringing old data across.
 *
 * Expects the JSON backup from the old tool: an array of
 *   { id, title, deadline, status, note, subs, updates }
 *
 * Deliberately forgiving about shape, because exports from a hand-built tool
 * vary: `subs` may be strings or objects, `updates` may use `note` or
 * `newNote`, deadlines may be written several ways. Anything genuinely
 * unreadable is reported back rather than silently dropped.
 */

import { LIMITS } from './constants.js';
import {
  clean, isIsoDate, isoStamp, normalizeStatus, normalizeSubs,
  parseDateInput, safeJsonParse, stripControl, truthy, uid
} from './util.js';

/** Accepts whatever the old tool wrote for a timestamp. */
export function normalizeStampInput(value, timeZone) {
  if (!value) return '';
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? '' : isoStamp(value, timeZone);

  const s = String(value).trim();
  if (!s) return '';
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(s)) return s;
  if (isIsoDate(s)) return `${s} 00:00:00`;

  const parsed = new Date(s);
  if (!Number.isNaN(parsed.getTime())) return isoStamp(parsed, timeZone);

  const asDate = parseDateInput(s, timeZone);
  return asDate ? `${asDate} 00:00:00` : '';
}

/**
 * Imports into the given document.
 *
 * mode 'merge'   keeps existing tasks and skips any id already present
 * mode 'replace' clears the task list first (history is kept)
 */
export function importIntoDoc(doc, jsonText, mode = 'merge') {
  const useReplace = String(mode).toLowerCase() === 'replace';
  const raw = typeof jsonText === 'string' ? safeJsonParse(jsonText, null) : jsonText;

  if (raw === null || raw === undefined) {
    throw new Error('That is not valid JSON. Copy the whole file contents, including the opening [ and the closing ].');
  }

  const incoming = Array.isArray(raw) ? raw : (Array.isArray(raw.tasks) ? raw.tasks : null);
  if (!incoming) {
    throw new Error('Expected a list of tasks. The file should start with [ and contain objects with a "title".');
  }

  const tz = doc.config.timezone;
  if (useReplace) doc.tasks = [];

  const seen = new Set(doc.tasks.map(t => t.id));
  let maxOrder = doc.tasks.reduce((max, t) => Math.max(max, t.sortOrder || 0), 0);
  const stamp = isoStamp(new Date(), tz);

  let imported = 0;
  let skipped = 0;
  const problems = [];

  incoming.forEach((item, index) => {
    if (!item || typeof item !== 'object') { skipped++; return; }

    const title = stripControl(clean(item.title ?? item.name, LIMITS.title));
    if (!title) {
      skipped++;
      problems.push(`Row ${index + 1}: no title, skipped.`);
      return;
    }

    // Keep the original id where possible, so imported history lines up.
    let id = clean(item.id, 64).replace(/[^A-Za-z0-9_-]/g, '');
    if (id && seen.has(id)) { skipped++; return; } // already imported
    if (!id) id = uid('t');
    seen.add(id);

    let deadline = '';
    if (item.deadline) {
      deadline = parseDateInput(item.deadline, tz);
      if (!deadline) {
        problems.push(`Row ${index + 1} ("${title.slice(0, 30)}"): could not read the deadline "${item.deadline}", left blank.`);
      }
    }

    maxOrder++;
    doc.tasks.push({
      id,
      title,
      deadline,
      status: normalizeStatus(item.status),
      note: stripControl(clean(item.note ?? item.statusNote, LIMITS.note)),
      subs: normalizeSubs(item.subs ?? item.subItems ?? item.children),
      created: normalizeStampInput(item.created, tz) || stamp,
      updated: normalizeStampInput(item.updated, tz) || stamp,
      sortOrder: Number(item.sortOrder) || maxOrder,
      archived: truthy(item.archived)
    });
    imported++;

    // Carry the note history across, so "how long has this been sitting?"
    // still has an answer after the move.
    const updates = item.updates ?? item.history;
    if (Array.isArray(updates)) {
      for (const entry of updates) {
        if (!entry) continue;
        if (typeof entry === 'string') {
          doc.updates.push({ id: uid('u'), taskId: id, date: stamp, oldNote: '', newNote: clean(entry, LIMITS.note) });
          continue;
        }
        doc.updates.push({
          id: uid('u'),
          taskId: id,
          date: normalizeStampInput(entry.date ?? entry.at ?? entry.timestamp, tz) || stamp,
          oldNote: clean(entry.oldNote ?? entry.from ?? '', LIMITS.note),
          newNote: clean(entry.newNote !== undefined ? entry.newNote : (entry.note !== undefined ? entry.note : entry.to), LIMITS.note)
        });
      }
    }
  });

  return {
    imported,
    skipped,
    historyRows: doc.updates.length,
    totalNow: doc.tasks.length,
    mode: useReplace ? 'replace' : 'merge',
    problems: problems.slice(0, 20)
  };
}

/** The whole document as a backup string, in the shape the importer accepts. */
export function exportFromDoc(doc) {
  const byTask = new Map();
  for (const u of doc.updates) {
    if (!byTask.has(u.taskId)) byTask.set(u.taskId, []);
    byTask.get(u.taskId).push({ date: u.date, oldNote: u.oldNote, newNote: u.newNote });
  }

  return JSON.stringify(doc.tasks.map(t => ({
    ...t,
    updates: byTask.get(t.id) || []
  })), null, 2);
}
