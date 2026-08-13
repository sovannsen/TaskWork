/**
 * Import.gs — brings your old data across.
 *
 * Expects the JSON backup from the old tool: an array of
 *   { id, title, deadline, status, note, subs, updates }
 *
 * It is deliberately forgiving about shapes, because exports from a hand-built
 * tool vary: `subs` may be strings or objects, `updates` may use `note` or
 * `newNote`, deadlines may be written any of several ways.
 *
 * Easiest route: open the web app, go to Settings, paste the JSON into the
 * Import box and press Import. Everything below powers that button, and can
 * also be called from the editor.
 */

/**
 * Imports tasks from a JSON string.
 *
 * mode 'merge'   — keeps existing tasks, skips any whose id is already present
 * mode 'replace' — clears the Tasks tab first (history in Updates is kept)
 *
 * Returns a summary object describing exactly what happened.
 */
function importFromJsonText(jsonText, mode) {
  var cfg = getConfig_();
  var tz = cfg.timezone;
  mode = String(mode || 'merge').toLowerCase() === 'replace' ? 'replace' : 'merge';

  var raw = safeJsonParse_(jsonText, null);
  if (raw === null) {
    throw new Error('That is not valid JSON. Copy the whole file contents, including the opening [ and closing ].');
  }

  // Accept a bare array, or an object wrapping one (e.g. { tasks: [...] }).
  var incoming = Array.isArray(raw) ? raw : (Array.isArray(raw.tasks) ? raw.tasks : null);
  if (!incoming) {
    throw new Error('Expected a list of tasks. The file should start with [ and contain objects with a "title".');
  }

  var existing = mode === 'replace' ? [] : readTasks_(tz);
  var seenIds = {};
  for (var i = 0; i < existing.length; i++) seenIds[existing[i].id] = true;

  var maxOrder = 0;
  for (var m = 0; m < existing.length; m++) {
    if (existing[m].sortOrder > maxOrder) maxOrder = existing[m].sortOrder;
  }

  var stamp = isoStamp_(new Date(), tz);
  var historyRows = [];
  var imported = 0;
  var skipped = 0;
  var problems = [];

  for (var n = 0; n < incoming.length; n++) {
    var item = incoming[n];
    if (!item || typeof item !== 'object') { skipped++; continue; }

    var title = stripControl_(clean_(item.title || item.name, LIMITS.title));
    if (!title) {
      skipped++;
      problems.push('Row ' + (n + 1) + ': no title, skipped.');
      continue;
    }

    // Keep the original id when it is usable, so the imported history lines up.
    var id = clean_(item.id, 64).replace(/[^A-Za-z0-9_\-]/g, '');
    if (!id || seenIds[id]) {
      if (id && seenIds[id]) { skipped++; continue; } // already imported — do not duplicate
      id = uid_('t');
    }
    seenIds[id] = true;

    var deadline = '';
    if (item.deadline) {
      deadline = parseDateInput_(item.deadline, tz);
      if (!deadline) problems.push('Row ' + (n + 1) + ' ("' + title.slice(0, 30) + '"): could not read the deadline "' + item.deadline + '", left blank.');
    }

    maxOrder++;
    var task = {
      id: id,
      title: title,
      deadline: deadline,
      status: normalizeStatus_(item.status),
      note: stripControl_(clean_(item.note || item.statusNote, LIMITS.note)),
      subs: normalizeSubs_(item.subs || item.subItems || item.children),
      created: normalizeStampInput_(item.created, tz) || stamp,
      updated: normalizeStampInput_(item.updated, tz) || stamp,
      sortOrder: Number(item.sortOrder) || maxOrder,
      archived: truthy_(item.archived)
    };

    existing.push(task);
    imported++;

    // Carry the note history across so "how long has this been sitting?" still
    // has an answer after the move.
    var updates = item.updates || item.history;
    if (Array.isArray(updates)) {
      for (var u = 0; u < updates.length; u++) {
        var entry = updates[u];
        if (!entry) continue;
        if (typeof entry === 'string') {
          historyRows.push({ taskId: id, date: stamp, oldNote: '', newNote: clean_(entry, LIMITS.note) });
          continue;
        }
        historyRows.push({
          taskId: id,
          date: normalizeStampInput_(entry.date || entry.at || entry.timestamp, tz) || stamp,
          oldNote: clean_(entry.oldNote || entry.from || '', LIMITS.note),
          newNote: clean_(entry.newNote !== undefined ? entry.newNote : (entry.note !== undefined ? entry.note : entry.to), LIMITS.note)
        });
      }
    }
  }

  // Two writes total, regardless of how many tasks came in.
  writeTasks_(existing);
  appendUpdates_(historyRows);

  var summary = {
    imported: imported,
    skipped: skipped,
    historyRows: historyRows.length,
    totalNow: existing.length,
    mode: mode,
    problems: problems.slice(0, 20)
  };

  logEvent_('import', 'Imported ' + imported + ' task(s), skipped ' + skipped + ', ' + historyRows.length + ' history row(s), mode=' + mode + '.', 0);
  return summary;
}

/**
 * Accepts whatever the old tool wrote for a timestamp and returns
 * 'yyyy-MM-dd HH:mm:ss', or '' when it cannot be read.
 */
function normalizeStampInput_(value, tz) {
  if (!value) return '';

  if (Object.prototype.toString.call(value) === '[object Date]') {
    return isNaN(value.getTime()) ? '' : isoStamp_(value, tz);
  }

  var s = String(value).trim();
  if (!s) return '';

  // Already in our format.
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(s)) return s;

  // A plain date — pin it to midnight.
  if (isIsoDate_(s)) return s + ' 00:00:00';

  // An ISO 8601 timestamp or anything Date can parse.
  var parsed = new Date(s);
  if (!isNaN(parsed.getTime())) return isoStamp_(parsed, tz);

  // One of the human date forms.
  var asDate = parseDateInput_(s, tz);
  return asDate ? asDate + ' 00:00:00' : '';
}

/**
 * A worked example you can run from the editor to see the import in action
 * without touching your real backup. Adds three tasks matching the sample
 * report, so you can immediately check the format end to end.
 */
function importSampleData() {
  var sample = [
    {
      id: 'sample1', title: 'Wooden A Stand — Google Review', deadline: '2026-08-14', status: 'progress',
      note: 'PO is processing and now starting to work with supplier to make sure the QR on the wooden stand is working.',
      subs: [], updates: []
    },
    {
      id: 'sample2', title: 'GIA Directory Unit', deadline: '2026-08-08', status: 'hold',
      note: 'Tomorrow will go to put the mock on each unit, ensure all the mock and design is correct.',
      subs: ['G1109 — 88 Pawnshop Co., Ltd.', 'GIA 36F — SASC Study Abroad Service Centre'],
      updates: [{ date: '2026-08-05', oldNote: '', newNote: 'Waiting for the supplier quotation.' }]
    },
    {
      id: 'sample3', title: 'Check the Sabay logo removal on pylon', deadline: '2026-08-14', status: 'pending',
      note: 'On Pending.', subs: [], updates: []
    }
  ];

  var result = importFromJsonText(JSON.stringify(sample), 'merge');
  console.log(JSON.stringify(result, null, 2));
  return result;
}

/**
 * Exports everything as a JSON backup string, in the same shape the importer
 * accepts. Use it before an import, or to move to another Sheet.
 */
function exportAsJson() {
  var cfg = getConfig_();
  var tasks = readTasks_(cfg.timezone);

  // One read of the whole Updates tab, then grouped in memory.
  var sh = updatesSheet_();
  var last = sh.getLastRow();
  var byTask = {};

  if (last >= 2) {
    var values = sh.getRange(2, 1, last - 1, UPDATE_HEADERS.length).getValues();
    for (var i = 0; i < values.length; i++) {
      var taskId = String(values[i][1]).trim();
      if (!taskId) continue;
      if (!byTask[taskId]) byTask[taskId] = [];
      byTask[taskId].push({
        date: values[i][2] instanceof Date ? isoStamp_(values[i][2], cfg.timezone) : String(values[i][2]),
        oldNote: String(values[i][3] == null ? '' : values[i][3]),
        newNote: String(values[i][4] == null ? '' : values[i][4])
      });
    }
  }

  var out = tasks.map(function (t) {
    return {
      id: t.id, title: t.title, deadline: t.deadline, status: t.status, note: t.note,
      subs: t.subs, created: t.created, updated: t.updated,
      sortOrder: t.sortOrder, archived: t.archived,
      updates: byTask[t.id] || []
    };
  });

  var json = JSON.stringify(out, null, 2);
  console.log(json);
  return json;
}
