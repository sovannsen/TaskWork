/**
 * Tasks.gs — create / update / delete, with validation.
 *
 * Every function that writes validates its input first and throws an Error with
 * a message written for a human, because that message is what the web UI shows.
 * Each one reads the task list once and writes it back once.
 */

/**
 * Checks and cleans a task payload coming from the UI or the Telegram webhook.
 * Returns a normalised object; throws with a readable message on bad input.
 */
function validateTaskPayload_(payload, tz, opts) {
  opts = opts || {};
  if (!payload || typeof payload !== 'object') {
    throw new Error('No task data was received.');
  }

  var title = stripControl_(clean_(payload.title, LIMITS.title));
  if (!title && !opts.allowMissingTitle) {
    throw new Error('A task needs a title.');
  }

  // Strict here, deliberately: a status the app does not recognise is a mistake
  // worth reporting, not something to quietly turn into "pending".
  var status;
  if (payload.status !== undefined) {
    status = strictStatus_(payload.status);
    if (!status) {
      throw new Error('Status must be one of: ' + STATUSES.join(', ') + '. Got "' + payload.status + '".');
    }
  }

  var deadline = '';
  if (payload.deadline !== undefined && payload.deadline !== null && String(payload.deadline).trim() !== '') {
    deadline = parseDateInput_(payload.deadline, tz);
    if (!deadline) {
      throw new Error('"' + payload.deadline + '" is not a date I understand. Try 2026-08-14 or 14/08/2026.');
    }
  }

  var note = stripControl_(clean_(payload.note, LIMITS.note));

  var subs = [];
  if (payload.subs !== undefined && payload.subs !== null) {
    if (!Array.isArray(payload.subs)) {
      throw new Error('Sub-items must be a list.');
    }
    if (payload.subs.length > LIMITS.subCount) {
      throw new Error('A task can have at most ' + LIMITS.subCount + ' sub-items.');
    }
    subs = normalizeSubs_(payload.subs);
  }

  return {
    title: title,
    status: status,
    deadline: deadline,
    note: note,
    subs: subs
  };
}

/** Adds a task and returns the saved record. */
function createTask_(payload) {
  var cfg = getConfigCached_();
  var tz = cfg.timezone;
  var clean = validateTaskPayload_(payload, tz);
  var tasks = readTasks_(tz);

  var maxOrder = 0;
  for (var i = 0; i < tasks.length; i++) {
    if (tasks[i].sortOrder > maxOrder) maxOrder = tasks[i].sortOrder;
  }

  var stamp = isoStamp_(new Date(), tz);
  var task = {
    id: uid_('t'),
    title: clean.title,
    deadline: clean.deadline,
    status: clean.status || 'pending',
    note: clean.note,
    subs: clean.subs,
    created: stamp,
    updated: stamp,
    sortOrder: maxOrder + 1,
    archived: false
  };

  tasks.push(task);
  writeTasks_(tasks);

  if (task.note) {
    appendUpdates_([{ taskId: task.id, date: stamp, oldNote: '', newNote: task.note }]);
  }
  return task;
}

/**
 * Updates the fields present in the payload and leaves the rest alone.
 * When the status note changes, a row is appended to the Updates tab — that
 * history is what answers "how long has this been sitting with the supplier?".
 */
function updateTask_(payload) {
  if (!payload || !payload.id) throw new Error('No task id was supplied.');

  var cfg = getConfigCached_();
  var tz = cfg.timezone;
  var tasks = readTasks_(tz);

  var index = -1;
  for (var i = 0; i < tasks.length; i++) {
    if (tasks[i].id === String(payload.id)) { index = i; break; }
  }
  if (index === -1) throw new Error('That task no longer exists — it may have been deleted on another device.');

  var task = tasks[index];
  var clean = validateTaskPayload_(payload, tz, { allowMissingTitle: payload.title === undefined });
  var stamp = isoStamp_(new Date(), tz);
  var historyRows = [];

  if (payload.title !== undefined) task.title = clean.title;
  if (payload.status !== undefined) task.status = clean.status;
  if (payload.deadline !== undefined) task.deadline = clean.deadline;
  if (payload.subs !== undefined) task.subs = clean.subs;
  if (payload.archived !== undefined) task.archived = truthy_(payload.archived);

  if (payload.note !== undefined && clean.note !== task.note) {
    historyRows.push({ taskId: task.id, date: stamp, oldNote: task.note, newNote: clean.note });
    task.note = clean.note;
  }

  task.updated = stamp;
  tasks[index] = task;

  writeTasks_(tasks);
  appendUpdates_(historyRows);
  return task;
}

/** Deletes a task and returns a snapshot so the UI can offer Undo. */
function deleteTask_(id) {
  if (!id) throw new Error('No task id was supplied.');

  var tz = getConfigCached_().timezone;
  var tasks = readTasks_(tz);
  var removed = null;
  var kept = [];

  for (var i = 0; i < tasks.length; i++) {
    if (tasks[i].id === String(id)) removed = tasks[i];
    else kept.push(tasks[i]);
  }
  if (!removed) throw new Error('That task no longer exists.');

  writeTasks_(kept);
  return removed;
}

/**
 * Puts a deleted task back, keeping its original id so its history in the
 * Updates tab still points at it. Used by the 6-second Undo.
 */
function restoreTask_(snapshot) {
  if (!snapshot || !snapshot.id) throw new Error('Nothing to restore.');

  var tz = getConfigCached_().timezone;
  var tasks = readTasks_(tz);

  for (var i = 0; i < tasks.length; i++) {
    if (tasks[i].id === String(snapshot.id)) return tasks[i]; // already back
  }

  var clean = validateTaskPayload_(snapshot, tz);
  var task = {
    id: String(snapshot.id),
    title: clean.title,
    deadline: clean.deadline,
    status: clean.status || 'pending',
    note: clean.note,
    subs: clean.subs,
    created: snapshot.created || isoStamp_(new Date(), tz),
    updated: isoStamp_(new Date(), tz),
    sortOrder: Number(snapshot.sortOrder) || 0,
    archived: truthy_(snapshot.archived)
  };

  tasks.push(task);
  writeTasks_(tasks);
  return task;
}

/**
 * Archives finished tasks whose last update is older than archiveAfterDays.
 * They stay in the sheet — archived, never deleted — so nothing is lost.
 * Called from the daily run; works entirely in memory then writes once.
 */
function archiveOldDone_(todayIso) {
  var cfg = getConfigCached_();
  var days = Number(cfg.archiveAfterDays) || 30;
  var tz = cfg.timezone;
  var tasks = readTasks_(tz);
  var changed = 0;

  for (var i = 0; i < tasks.length; i++) {
    var t = tasks[i];
    if (t.status !== 'done' || t.archived) continue;

    var stampDate = String(t.updated || t.created || '').slice(0, 10);
    if (!isIsoDate_(stampDate)) continue;
    if (daysBetweenIso_(stampDate, todayIso) >= days) {
      t.archived = true;
      changed++;
    }
  }

  if (changed) writeTasks_(tasks);
  return changed;
}

/** Adds computed fields the UI needs, so the phone never has to guess a date. */
function decorateTasks_(tasks, todayIso) {
  return tasks.map(function (t) {
    var daysLeft = t.deadline && isIsoDate_(t.deadline) ? daysBetweenIso_(todayIso, t.deadline) : null;
    var subs = t.subs || [];
    var doneSubs = 0;
    for (var i = 0; i < subs.length; i++) if (subs[i].done) doneSubs++;

    return {
      id: t.id,
      title: t.title,
      deadline: t.deadline,
      deadlineLabel: t.deadline ? formatShortDate_(t.deadline) : '',
      status: t.status,
      note: t.note,
      subs: subs,
      subsTotal: subs.length,
      subsDone: doneSubs,
      created: t.created,
      updated: t.updated,
      sortOrder: t.sortOrder,
      archived: t.archived,
      daysLeft: daysLeft
    };
  });
}
