/**
 * Task create / update / delete, with validation.
 *
 * Every function here takes the in-memory document and changes it. They are
 * called inside store.mutate(), which handles the lock, the read and the write,
 * so nothing in this file touches the network.
 *
 * Validation throws Errors written for a person to read, because that message
 * is what ends up on screen.
 */

import { LIMITS, STATUSES } from './constants.js';
import {
  clean, daysBetweenIso, formatShortDate, isIsoDate, isoStamp,
  normalizeSubs, parseDateInput, strictStatus, stripControl, truthy, uid
} from './util.js';

/** Checks and cleans a task payload from the browser or from Telegram. */
export function validateTaskPayload(payload, timeZone, opts = {}) {
  if (!payload || typeof payload !== 'object') {
    throw new Error('No task data was received.');
  }

  const title = stripControl(clean(payload.title, LIMITS.title));
  if (!title && !opts.allowMissingTitle) {
    throw new Error('A task needs a title.');
  }

  // Strict here, deliberately: a status the app does not recognise is a mistake
  // worth reporting, not something to quietly turn into "pending".
  let status;
  if (payload.status !== undefined) {
    status = strictStatus(payload.status);
    if (!status) {
      throw new Error(`Status must be one of: ${STATUSES.join(', ')}. Got "${payload.status}".`);
    }
  }

  let deadline = '';
  if (payload.deadline !== undefined && payload.deadline !== null && String(payload.deadline).trim() !== '') {
    deadline = parseDateInput(payload.deadline, timeZone);
    if (!deadline) {
      throw new Error(`"${payload.deadline}" is not a date I understand. Try 2026-08-14 or 14/08/2026.`);
    }
  }

  const note = stripControl(clean(payload.note, LIMITS.note));

  let subs = [];
  if (payload.subs !== undefined && payload.subs !== null) {
    if (!Array.isArray(payload.subs)) throw new Error('Sub-items must be a list.');
    if (payload.subs.length > LIMITS.subCount) {
      throw new Error(`A task can have at most ${LIMITS.subCount} sub-items.`);
    }
    subs = normalizeSubs(payload.subs);
  }

  return { title, status, deadline, note, subs };
}

/** Adds a task to the document and returns it. */
export function createTask(doc, payload) {
  const tz = doc.config.timezone;
  const c = validateTaskPayload(payload, tz);
  const stamp = isoStamp(new Date(), tz);
  const maxOrder = doc.tasks.reduce((max, t) => Math.max(max, t.sortOrder || 0), 0);

  const task = {
    id: uid('t'),
    title: c.title,
    deadline: c.deadline,
    status: c.status || 'pending',
    note: c.note,
    subs: c.subs,
    created: stamp,
    updated: stamp,
    sortOrder: maxOrder + 1,
    archived: false
  };

  doc.tasks.push(task);
  if (task.note) {
    doc.updates.push({ id: uid('u'), taskId: task.id, date: stamp, oldNote: '', newNote: task.note });
  }
  return task;
}

/**
 * Updates the fields present in the payload and leaves the rest alone.
 * When the status note changes, a history entry is recorded — that history is
 * what answers "how long has this been sitting with the supplier?".
 */
export function updateTask(doc, payload) {
  if (!payload || !payload.id) throw new Error('No task was specified.');

  const task = doc.tasks.find(t => t.id === String(payload.id));
  if (!task) {
    throw new Error('That task no longer exists — it may have been deleted on another device.');
  }

  const tz = doc.config.timezone;
  const c = validateTaskPayload(payload, tz, { allowMissingTitle: payload.title === undefined });
  const stamp = isoStamp(new Date(), tz);

  if (payload.title !== undefined) task.title = c.title;
  if (payload.status !== undefined) task.status = c.status;
  if (payload.deadline !== undefined) task.deadline = c.deadline;
  if (payload.subs !== undefined) task.subs = c.subs;
  if (payload.archived !== undefined) task.archived = truthy(payload.archived);

  if (payload.note !== undefined && c.note !== task.note) {
    doc.updates.push({ id: uid('u'), taskId: task.id, date: stamp, oldNote: task.note, newNote: c.note });
    task.note = c.note;
  }

  task.updated = stamp;
  return task;
}

/** Removes a task and returns a snapshot, so the UI can offer Undo. */
export function deleteTask(doc, id) {
  if (!id) throw new Error('No task was specified.');

  const index = doc.tasks.findIndex(t => t.id === String(id));
  if (index === -1) throw new Error('That task no longer exists.');

  const [removed] = doc.tasks.splice(index, 1);
  return removed;
}

/**
 * Puts a deleted task back, keeping its original id so its history still
 * points at it. Used by the six-second Undo.
 */
export function restoreTask(doc, snapshot) {
  if (!snapshot || !snapshot.id) throw new Error('There is nothing to restore.');

  const existing = doc.tasks.find(t => t.id === String(snapshot.id));
  if (existing) return existing; // already back

  const tz = doc.config.timezone;
  const c = validateTaskPayload(snapshot, tz);
  const stamp = isoStamp(new Date(), tz);

  const task = {
    id: String(snapshot.id),
    title: c.title,
    deadline: c.deadline,
    status: c.status || 'pending',
    note: c.note,
    subs: c.subs,
    created: snapshot.created || stamp,
    updated: stamp,
    sortOrder: Number(snapshot.sortOrder) || 0,
    archived: truthy(snapshot.archived)
  };

  doc.tasks.push(task);
  return task;
}

/**
 * Archives finished tasks whose last update is older than archiveAfterDays.
 * They stay in the document — archived, never deleted — so nothing is lost.
 */
export function archiveOldDone(doc, todayIso) {
  const days = Number(doc.config.archiveAfterDays) || 30;
  let changed = 0;

  for (const task of doc.tasks) {
    if (task.status !== 'done' || task.archived) continue;

    const stampDate = String(task.updated || task.created || '').slice(0, 10);
    if (!isIsoDate(stampDate)) continue;
    if (daysBetweenIso(stampDate, todayIso) >= days) {
      task.archived = true;
      changed++;
    }
  }
  return changed;
}

/** History for one task, newest first. */
export function getHistory(doc, taskId) {
  return doc.updates
    .filter(u => String(u.taskId) === String(taskId))
    .slice()
    .reverse();
}

/** Adds the computed fields the UI needs, so the phone never guesses a date. */
export function decorateTasks(tasks, todayIso) {
  return tasks.map(t => {
    const subs = t.subs || [];
    return {
      ...t,
      subs,
      deadlineLabel: t.deadline ? formatShortDate(t.deadline) : '',
      subsTotal: subs.length,
      subsDone: subs.filter(s => s.done).length,
      daysLeft: t.deadline && isIsoDate(t.deadline) ? daysBetweenIso(todayIso, t.deadline) : null
    };
  });
}
