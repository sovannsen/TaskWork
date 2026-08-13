/**
 * Store.gs — all Sheet reading and writing lives here.
 *
 * Performance rule followed throughout: never call a SpreadsheetApp method
 * inside a loop. Each function reads its whole range in one getValues() call,
 * does the work in plain JavaScript, and writes back in one setValues() call.
 * Apps Script charges roughly a round-trip per Sheet call, so a loop over 200
 * tasks with a call inside it takes tens of seconds; this approach takes one.
 */

function ss_() {
  var ss = SpreadsheetApp.getActive();
  if (!ss) {
    throw new Error('No spreadsheet found. This script must be bound to a Google Sheet (Extensions > Apps Script from inside the Sheet).');
  }
  return ss;
}

/**
 * Returns a tab, creating it with headers the first time. Also sets the
 * columns that hold dates/timestamps to plain-text format, so a string like
 * "2026-08-14" stays a string instead of being coerced into a Date by Sheets.
 */
function getSheet_(name, headers, textColumns) {
  var ss = ss_();
  var sh = ss.getSheetByName(name);
  if (sh) return sh;

  sh = ss.insertSheet(name);
  sh.getRange(1, 1, 1, headers.length).setValues([headers]).setFontWeight('bold');
  sh.setFrozenRows(1);

  (textColumns || []).forEach(function (col) {
    sh.getRange(2, col, sh.getMaxRows() - 1, 1).setNumberFormat('@');
  });

  return sh;
}

function tasksSheet_() {
  // Columns 3 (deadline), 7 (created), 8 (updated) hold date strings.
  return getSheet_(SHEET.TASKS, TASK_HEADERS, [3, 7, 8]);
}
function updatesSheet_() {
  return getSheet_(SHEET.UPDATES, UPDATE_HEADERS, [3]);
}
function configSheet_() {
  return getSheet_(SHEET.CONFIG, CONFIG_HEADERS, [2]);
}
function logSheet_() {
  return getSheet_(SHEET.LOG, LOG_HEADERS, [1]);
}

// ---------------------------------------------------------------------------
// Config
// ---------------------------------------------------------------------------

/**
 * Reads the whole Config tab in one call and fills in any missing keys with
 * defaults. Missing keys are written back so the sheet stays self-documenting.
 */
function getConfig_() {
  var sh = configSheet_();
  var last = sh.getLastRow();
  var cfg = {};
  var seen = {};

  if (last >= 2) {
    var values = sh.getRange(2, 1, last - 1, 2).getValues();
    for (var i = 0; i < values.length; i++) {
      var key = String(values[i][0]).trim();
      if (!key) continue;
      cfg[key] = values[i][1];
      seen[key] = true;
    }
  }

  // Backfill anything absent so a hand-edited sheet can never break the script.
  var missing = [];
  Object.keys(DEFAULT_CONFIG).forEach(function (key) {
    if (!seen[key]) {
      cfg[key] = DEFAULT_CONFIG[key];
      missing.push([key, DEFAULT_CONFIG[key]]);
    }
  });
  if (missing.length) {
    sh.getRange(sh.getLastRow() + 1, 1, missing.length, 2).setValues(missing);
  }

  // Normalise the values the rest of the code depends on being strings.
  cfg.heading = String(cfg.heading == null ? DEFAULT_CONFIG.heading : cfg.heading);
  cfg.timezone = String(cfg.timezone || DEFAULT_CONFIG.timezone).trim();
  cfg.sendTime = normalizeSendTime_(cfg.sendTime);
  cfg.chatId = String(cfg.chatId == null ? '' : cfg.chatId).trim();
  cfg.lastSent = String(cfg.lastSent == null ? '' : cfg.lastSent).trim();
  cfg.missedDays = String(cfg.missedDays == null ? '' : cfg.missedDays).trim();
  cfg.subItemMode = String(cfg.subItemMode || 'all').trim().toLowerCase() === 'open' ? 'open' : 'all';
  return cfg;
}

/**
 * A time cell can come back as a string ("18:00") or, if Sheets decided it was
 * a time value, as a Date. Accept both and always return "HH:mm".
 */
function normalizeSendTime_(value) {
  if (Object.prototype.toString.call(value) === '[object Date]' && !isNaN(value.getTime())) {
    return Utilities.formatDate(value, ss_().getSpreadsheetTimeZone(), 'HH:mm');
  }
  var s = String(value == null ? '' : value).trim();
  var m = s.match(/^(\d{1,2}):(\d{2})/);
  if (!m) return DEFAULT_CONFIG.sendTime;
  return pad2_(Number(m[1])) + ':' + m[2];
}

/**
 * Writes one or more config keys. Reads the tab once, merges, writes once.
 */
function setConfig_(patch) {
  var sh = configSheet_();
  var last = sh.getLastRow();
  var rows = last >= 2 ? sh.getRange(2, 1, last - 1, 2).getValues() : [];

  var index = {};
  for (var i = 0; i < rows.length; i++) {
    index[String(rows[i][0]).trim()] = i;
  }

  Object.keys(patch).forEach(function (key) {
    var value = patch[key] === null || patch[key] === undefined ? '' : patch[key];
    if (index[key] !== undefined) {
      rows[index[key]][1] = value;
    } else {
      rows.push([key, value]);
      index[key] = rows.length - 1;
    }
  });

  if (rows.length) {
    sh.getRange(2, 1, rows.length, 2).setValues(rows);
  }
  return getConfig_();
}

// ---------------------------------------------------------------------------
// Tasks
// ---------------------------------------------------------------------------

/** Reads every task in one call. Returns plain objects, newest schema applied. */
function readTasks_(tz) {
  var sh = tasksSheet_();
  var last = sh.getLastRow();
  if (last < 2) return [];

  tz = tz || DEFAULT_CONFIG.timezone;
  var values = sh.getRange(2, 1, last - 1, TASK_HEADERS.length).getValues();
  var tasks = [];

  for (var i = 0; i < values.length; i++) {
    var row = values[i];
    var id = String(row[0]).trim();
    if (!id) continue; // skip blank rows left behind by hand-editing

    tasks.push({
      id: id,
      title: String(row[1] == null ? '' : row[1]),
      deadline: normalizeDateCell_(row[2], tz),
      status: normalizeStatus_(row[3]),
      note: String(row[4] == null ? '' : row[4]),
      subs: normalizeSubs_(row[5]),
      created: String(row[6] == null ? '' : row[6]),
      updated: String(row[7] == null ? '' : row[7]),
      sortOrder: Number(row[8]) || 0,
      archived: truthy_(row[9])
    });
  }
  return tasks;
}

/**
 * Replaces the whole Tasks data range in one write. Rewriting everything keeps
 * the sheet consistent with what the app believes and costs the same as a
 * single-row update, because it is still one setValues() call.
 */
function writeTasks_(tasks) {
  var sh = tasksSheet_();
  var last = sh.getLastRow();

  if (last >= 2) {
    sh.getRange(2, 1, last - 1, TASK_HEADERS.length).clearContent();
  }
  if (!tasks.length) return;

  var rows = tasks.map(function (t) {
    return [
      t.id,
      t.title,
      t.deadline || '',
      t.status,
      t.note || '',
      JSON.stringify(t.subs || []),
      t.created || '',
      t.updated || '',
      Number(t.sortOrder) || 0,
      t.archived ? 'TRUE' : 'FALSE'
    ];
  });

  sh.getRange(2, 1, rows.length, TASK_HEADERS.length).setValues(rows);
}

/**
 * Recognised status labels, including the ones a human might type straight into
 * the sheet. Returns '' when the value means nothing to us — callers decide
 * whether that is an error or something to default.
 */
function strictStatus_(value) {
  var s = String(value == null ? '' : value).trim().toLowerCase();
  if (STATUSES.indexOf(s) !== -1) return s;

  var aliases = {
    'in progress': 'progress', 'inprogress': 'progress', 'doing': 'progress', 'wip': 'progress',
    'on hold': 'hold', 'hold on': 'hold', 'waiting': 'hold', 'blocked': 'hold',
    'on pending': 'pending', 'todo': 'pending', 'to do': 'pending', 'not started': 'pending',
    'complete': 'done', 'completed': 'done', 'finished': 'done', 'closed': 'done'
  };
  return aliases[s] || '';
}

/**
 * Tolerant version, used when READING the sheet: a value nobody recognises
 * becomes 'pending' rather than breaking the whole read. Input arriving from
 * the UI or Telegram goes through strictStatus_ instead, so a typo there is
 * reported rather than silently turned into something else.
 */
function normalizeStatus_(value) {
  return strictStatus_(value) || 'pending';
}

/** Sub-items are stored as a JSON string. Accept a few shapes defensively. */
function normalizeSubs_(value) {
  if (!value) return [];
  var raw = value;
  if (typeof raw === 'string') raw = safeJsonParse_(raw, []);
  if (!Array.isArray(raw)) return [];

  var out = [];
  for (var i = 0; i < raw.length && out.length < LIMITS.subCount; i++) {
    var item = raw[i];
    if (item == null) continue;
    if (typeof item === 'string') {
      if (!item.trim()) continue;
      out.push({ id: uid_('s'), text: clean_(item, LIMITS.subText), done: false });
    } else if (typeof item === 'object') {
      var text = clean_(item.text != null ? item.text : item.title, LIMITS.subText);
      if (!text) continue;
      out.push({
        id: String(item.id || uid_('s')),
        text: text,
        done: truthy_(item.done !== undefined ? item.done : item.completed)
      });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Updates (status-note history)
// ---------------------------------------------------------------------------

/** Appends history rows in one write. Pass an array so bulk edits cost one call. */
function appendUpdates_(entries) {
  if (!entries || !entries.length) return;
  var sh = updatesSheet_();
  var rows = entries.map(function (e) {
    return [e.id || uid_('u'), e.taskId, e.date, e.oldNote || '', e.newNote || ''];
  });
  sh.getRange(sh.getLastRow() + 1, 1, rows.length, UPDATE_HEADERS.length).setValues(rows);
}

/** Reads history for one task, newest first. */
function readUpdatesForTask_(taskId) {
  var sh = updatesSheet_();
  var last = sh.getLastRow();
  if (last < 2) return [];

  var values = sh.getRange(2, 1, last - 1, UPDATE_HEADERS.length).getValues();
  var out = [];
  for (var i = 0; i < values.length; i++) {
    if (String(values[i][1]).trim() !== String(taskId)) continue;
    out.push({
      id: String(values[i][0]),
      taskId: String(values[i][1]),
      date: values[i][2] instanceof Date ? isoStamp_(values[i][2]) : String(values[i][2]),
      oldNote: String(values[i][3] == null ? '' : values[i][3]),
      newNote: String(values[i][4] == null ? '' : values[i][4])
    });
  }
  return out.reverse();
}

// ---------------------------------------------------------------------------
// Log
// ---------------------------------------------------------------------------

/**
 * Records a send attempt. Never put a bot token or any secret in `detail`.
 * The tab is trimmed to LOG_MAX_ROWS so it cannot grow without bound.
 */
function logEvent_(outcome, detail, messageCount) {
  try {
    var sh = logSheet_();
    var tz = DEFAULT_CONFIG.timezone;
    try { tz = getConfigCached_().timezone || tz; } catch (e) { /* config unreadable — use default */ }

    sh.appendRow([
      isoStamp_(new Date(), tz),
      String(outcome),
      scrubSecrets_(String(detail == null ? '' : detail)).slice(0, 800),
      Number(messageCount) || 0
    ]);

    var last = sh.getLastRow();
    if (last > LOG_MAX_ROWS + 1) {
      sh.deleteRows(2, last - LOG_MAX_ROWS - 1);
    }
  } catch (err) {
    // Logging must never be the thing that breaks a send.
    console.error('logEvent_ failed: ' + err);
  }
}

/** Most recent log lines, newest first. */
function readLog_(limit) {
  var sh = logSheet_();
  var last = sh.getLastRow();
  if (last < 2) return [];

  var count = Math.min(Number(limit) || 10, last - 1);
  var values = sh.getRange(last - count + 1, 1, count, LOG_HEADERS.length).getValues();

  return values.map(function (r) {
    return {
      timestamp: r[0] instanceof Date ? isoStamp_(r[0]) : String(r[0]),
      outcome: String(r[1]),
      detail: String(r[2]),
      messageCount: Number(r[3]) || 0
    };
  }).reverse();
}

// ---------------------------------------------------------------------------
// Misc
// ---------------------------------------------------------------------------

/**
 * A per-execution config cache. A single trigger run reads config several
 * times; this keeps it to one Sheet read without risking stale data across runs
 * (Apps Script starts a fresh global scope for every execution).
 */
var _configCache = null;
function getConfigCached_() {
  if (!_configCache) _configCache = getConfig_();
  return _configCache;
}
function clearConfigCache_() {
  _configCache = null;
}

/**
 * Removes anything secret-looking from a string before it is logged or shown.
 * Telegram tokens look like 123456789:AAG... — belt and braces, since we also
 * never pass the token into a message.
 */
function scrubSecrets_(text) {
  var s = String(text == null ? '' : text);
  s = s.replace(/\d{6,12}:[A-Za-z0-9_\-]{30,}/g, '<token hidden>');
  s = s.replace(/\/bot[A-Za-z0-9_:\-]+\//g, '/bot<token hidden>/');
  return s;
}

/**
 * Creates the four tabs and their headers if they do not exist yet, and writes
 * the default config. Safe to run repeatedly.
 */
function initSheets() {
  tasksSheet_();
  updatesSheet_();
  configSheet_();
  logSheet_();
  getConfig_(); // backfills defaults
  ss_().setSpreadsheetTimeZone(getConfig_().timezone || DEFAULT_CONFIG.timezone);
  return 'Sheets ready: Tasks, Updates, Config, Log.';
}
