/**
 * Tests.gs — checks you can run yourself from the Apps Script editor.
 *
 * Pick `runAllTests` from the function dropdown and press Run, then open the
 * execution log. Nothing here touches your Sheet or sends anything to Telegram,
 * so it is always safe to run.
 */

function runAllTests() {
  var results = [];
  var failures = 0;

  function check(name, actual, expected) {
    var pass = String(actual) === String(expected);
    if (!pass) failures++;
    results.push((pass ? 'PASS  ' : 'FAIL  ') + name +
      (pass ? '' : '\n        expected: ' + JSON.stringify(String(expected)) +
                    '\n        actual:   ' + JSON.stringify(String(actual))));
  }

  // --- The exact report from the brief -------------------------------------
  var sample = [
    {
      id: 'a', title: 'Wooden A Stand — Google Review', deadline: '2026-08-14', status: 'progress',
      note: 'PO is processing and now starting to work with supplier to make sure the QR on the wooden stand is working.',
      subs: [], created: '2026-08-01 09:00:00', sortOrder: 1, archived: false
    },
    {
      id: 'b', title: 'GIA Directory Unit', deadline: '2026-08-08', status: 'hold',
      note: 'Tomorrow will go to put the mock on each unit, ensure all the mock and design is correct.',
      subs: [
        { id: 's1', text: 'G1109 — 88 Pawnshop Co., Ltd.', done: false },
        { id: 's2', text: 'GIA 36F — SASC Study Abroad Service Centre', done: false }
      ],
      created: '2026-08-01 09:01:00', sortOrder: 2, archived: false
    },
    {
      id: 'c', title: 'Check the Sabay logo removal on pylon', deadline: '2026-08-14', status: 'pending',
      note: 'On Pending.', subs: [], created: '2026-08-01 09:02:00', sortOrder: 3, archived: false
    }
  ];

  var expected = [
    'Task on Hold | 8 August 2026:',
    '',
    '1. Wooden A Stand — Google Review (Deadline: 14 Aug 2026)',
    'Status: PO is processing and now starting to work with supplier to make sure the QR on the wooden stand is working.',
    '',
    '2. GIA Directory Unit (Deadline: 8 Aug 2026)',
    '- G1109 — 88 Pawnshop Co., Ltd.',
    '- GIA 36F — SASC Study Abroad Service Centre',
    'Status: Tomorrow will go to put the mock on each unit, ensure all the mock and design is correct.',
    '',
    '3. Check the Sabay logo removal on pylon (Deadline: 14 Aug 2026)',
    'Status: On Pending.'
  ].join('\n');

  var report = buildReport_(sample, { heading: 'Task on Hold', todayIso: '2026-08-08', includeDone: false, subItemMode: 'all' });
  check('report matches the required format exactly', report.text, expected);

  // --- Ordering ------------------------------------------------------------
  var mixed = [
    { id: '1', title: 'Pending later', deadline: '2026-08-20', status: 'pending', subs: [] },
    { id: '2', title: 'Hold early', deadline: '2026-08-09', status: 'hold', subs: [] },
    { id: '3', title: 'Progress late', deadline: '2026-08-30', status: 'progress', subs: [] },
    { id: '4', title: 'Progress early', deadline: '2026-08-10', status: 'progress', subs: [] },
    { id: '5', title: 'Hold undated', deadline: '', status: 'hold', subs: [] },
    { id: '6', title: 'Done one', deadline: '2026-08-01', status: 'done', subs: [] }
  ];
  check('status group beats deadline; undated sorts last',
    selectReportTasks_(mixed, false).map(function (t) { return t.title; }).join(' | '),
    'Progress early | Progress late | Hold early | Hold undated | Pending later');
  check('includeDone puts finished tasks at the end',
    selectReportTasks_(mixed, true).length, 6);

  // --- Fallbacks and edges -------------------------------------------------
  check('a task with no note shows its status label',
    renderTaskBlock_({ id: 'x', title: 'No note', deadline: '', status: 'pending', subs: [] }, 4, {}),
    '4. No note\nStatus: On Pending.');
  check('an empty report says Nothing to report',
    buildReport_([], { heading: 'Task on Hold', todayIso: '2026-08-08' }).text,
    'Task on Hold | 8 August 2026:\n\nNothing to report.');
  check('archived tasks are excluded',
    selectReportTasks_([{ id: 'z', title: 'Old', status: 'hold', archived: true, subs: [] }], true).length, 0);

  // --- Splitting -----------------------------------------------------------
  var many = [];
  for (var i = 1; i <= 60; i++) {
    many.push(i + '. A task with a fairly long title for splitting\nStatus: ' + repeat_('x', 120));
  }
  var parts = splitForTelegram_('Task on Hold | 8 August 2026:', many, SAFE_LIMIT);
  var allWithinLimit = true;
  for (var p = 0; p < parts.length; p++) if (parts[p].length > SAFE_LIMIT) allWithinLimit = false;
  check('every message is inside the Telegram limit', allWithinLimit, true);
  check('splitting produced more than one message', parts.length > 1, true);
  check('nothing is lost when the parts are rejoined',
    parts.join('\n\n'), 'Task on Hold | 8 August 2026:\n\n' + many.join('\n\n'));

  // --- Dates ---------------------------------------------------------------
  check('heading date format', formatLongDate_('2026-08-08'), '8 August 2026');
  check('deadline date format', formatShortDate_('2026-08-14'), '14 Aug 2026');
  check('Saturday is a weekend', isWeekendIso_('2026-08-08'), true);
  check('Sunday is a weekend', isWeekendIso_('2026-08-09'), true);
  check('Monday is not', isWeekendIso_('2026-08-10'), false);
  check('29 Feb 2027 is rejected', isIsoDate_('2027-02-29'), false);
  check('29 Feb 2028 is accepted', isIsoDate_('2028-02-29'), true);
  check('reads 14/08/2026 as day first', parseDateInput_('14/08/2026'), '2026-08-14');
  check('reads "14 Aug 2026"', parseDateInput_('14 Aug 2026'), '2026-08-14');
  check('rejects unparseable dates', parseDateInput_('sometime soon'), '');
  check('18:00 gives hour 18', parseHour_('18:00'), 18);

  // --- The scheduling decision table ---------------------------------------
  var base = {
    enabled: 'TRUE', weekdaysOnly: 'TRUE', timezone: 'Asia/Phnom_Penh',
    sendTime: '18:00', lastSent: '', catchUpHours: '4'
  };
  // Friday 14 Aug 2026, 18:30 Phnom Penh = 11:30 UTC.
  var friday1830 = new Date('2026-08-14T11:30:00Z');
  var friday1000 = new Date('2026-08-14T03:00:00Z');
  var saturday1830 = new Date('2026-08-15T11:30:00Z');

  check('sends on a weekday at the send time',
    shouldSendNow_(copy_(base), friday1830, 'daily-trigger').reason, 'due');
  check('does not send before the send time',
    shouldSendNow_(copy_(base), friday1000, 'daily-trigger').reason, 'too-early');
  check('does not send at the weekend',
    shouldSendNow_(copy_(base), saturday1830, 'daily-trigger').reason, 'weekend');
  check('weekend send is allowed when weekdaysOnly is FALSE',
    shouldSendNow_(copy_(base, { weekdaysOnly: 'FALSE' }), saturday1830, 'daily-trigger').reason, 'due');
  check('never sends twice on the same day (idempotency)',
    shouldSendNow_(copy_(base, { lastSent: '2026-08-14' }), friday1830, 'daily-trigger').reason, 'already-sent');
  check('does nothing when sending is switched off',
    shouldSendNow_(copy_(base, { enabled: 'FALSE' }), friday1830, 'daily-trigger').reason, 'disabled');
  check('the hourly retry still acts inside its window',
    shouldSendNow_(copy_(base), friday1830, 'hourly-catchup').reason, 'due');
  check('the hourly retry stops once the window closes',
    // 23:30 Phnom Penh, well past 18:00 + 4 hours
    shouldSendNow_(copy_(base), new Date('2026-08-14T16:30:00Z'), 'hourly-catchup').reason, 'catch-up-window-closed');

  // --- Command parsing -----------------------------------------------------
  check('unknown command is handled politely',
    routeCommand_('/wibble', base).indexOf('I do not know') === 0, true);
  check('/help lists the commands',
    routeCommand_('/help', base).indexOf('Daily Work Tracker commands') === 0, true);
  check('/done with no number asks for one',
    routeCommand_('/done', base).indexOf('Which one?') === 0, true);
  check('plain text points at /help',
    routeCommand_('hello there', base), 'Send /help to see what I can do.');

  // --- Validation ----------------------------------------------------------
  check('a task with no title is rejected',
    expectError_(function () { validateTaskPayload_({ title: '   ' }, 'Asia/Phnom_Penh'); }),
    'A task needs a title.');
  check('a nonsense deadline is rejected',
    expectError_(function () { validateTaskPayload_({ title: 'x', deadline: 'whenever' }, 'Asia/Phnom_Penh'); }).indexOf('is not a date I understand') > 0, true);
  check('a good payload passes',
    validateTaskPayload_({ title: '  Fix pylon  ', deadline: '14/08/2026', status: 'hold' }, 'Asia/Phnom_Penh').deadline,
    '2026-08-14');

  // --- Secret scrubbing ----------------------------------------------------
  check('a bot token is never written to the log',
    scrubSecrets_('failed for 123456789:AAHqwertyuiopasdfghjklzxcvbnm1234567'),
    'failed for <token hidden>');

  var summary = results.join('\n') + '\n\n' +
    (failures === 0 ? 'ALL ' + results.length + ' CHECKS PASSED' : failures + ' OF ' + results.length + ' CHECKS FAILED');
  console.log(summary);
  return summary;
}

function repeat_(ch, n) {
  var s = '';
  for (var i = 0; i < n; i++) s += ch;
  return s;
}

function copy_(obj, overrides) {
  var out = {};
  Object.keys(obj).forEach(function (k) { out[k] = obj[k]; });
  if (overrides) Object.keys(overrides).forEach(function (k) { out[k] = overrides[k]; });
  return out;
}

function expectError_(fn) {
  try {
    fn();
    return '(no error was thrown)';
  } catch (err) {
    return String(err && err.message ? err.message : err);
  }
}

/**
 * A live end-to-end check that DOES touch your Sheet: it adds a task, edits it,
 * reads the history back, then deletes it. Use it if you suspect the Sheet
 * itself is misbehaving. It sends nothing to Telegram.
 */
function runLiveSheetTest() {
  var lines = [];
  var created = createTask_({ title: 'TEST — safe to delete', deadline: 'tomorrow', status: 'hold', note: 'First note.' });
  lines.push('Created ' + created.id + ' with deadline ' + created.deadline);

  updateTask_({ id: created.id, note: 'Second note.', subs: [{ text: 'A sub-item', done: false }] });
  var history = readUpdatesForTask_(created.id);
  lines.push('History rows: ' + history.length + ' (expected 2)');

  var reread = null;
  var all = readTasks_();
  for (var i = 0; i < all.length; i++) if (all[i].id === created.id) reread = all[i];
  lines.push('Re-read note: "' + (reread ? reread.note : '(missing)') + '" (expected "Second note.")');
  lines.push('Re-read sub-items: ' + (reread ? reread.subs.length : 0) + ' (expected 1)');

  deleteTask_(created.id);
  lines.push('Deleted. Sheet is back as it was.');

  var out = lines.join('\n');
  console.log(out);
  return out;
}
