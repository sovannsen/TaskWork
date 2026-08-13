/**
 * tools/verify-crud.js — runs the real server code against an in-memory stand-in
 * for Google Sheets, Script Properties, LockService and the Telegram API.
 *
 * This exercises the whole pipeline — create, edit, history, delete, restore,
 * config, report, send, retry, idempotency and import — without needing a real
 * Sheet or a real bot. It is a development aid, not part of the Apps Script
 * project.
 *
 *   node tools/verify-crud.js
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const SRC = path.join(__dirname, '..', 'src');

// ===========================================================================
// Fake Google Sheets
// ===========================================================================
function makeSheet(name) {
  const grid = [];               // grid[r][c], 0-indexed
  let frozen = 0;

  const cell = (r, c) => (grid[r] && grid[r][c] !== undefined ? grid[r][c] : '');
  const setCell = (r, c, v) => {
    while (grid.length <= r) grid.push([]);
    while (grid[r].length <= c) grid[r].push('');
    grid[r][c] = v;
  };

  const sheet = {
    getName: () => name,
    getLastRow() {
      let last = 0;
      for (let r = 0; r < grid.length; r++) {
        const row = grid[r] || [];
        if (row.some(v => v !== '' && v !== null && v !== undefined)) last = r + 1;
      }
      return last;
    },
    getMaxRows: () => Math.max(1000, grid.length),
    setFrozenRows(n) { frozen = n; return sheet; },
    getFrozenRows: () => frozen,

    appendRow(values) {
      const r = sheet.getLastRow();
      values.forEach((v, c) => setCell(r, c, v));
      return sheet;
    },

    deleteRows(startRow, howMany) {
      grid.splice(startRow - 1, howMany);
      return sheet;
    },

    getRange(row, col, numRows, numCols) {
      numRows = numRows === undefined ? 1 : numRows;
      numCols = numCols === undefined ? 1 : numCols;
      if (row < 1 || col < 1) throw new Error(`Bad range: row=${row} col=${col} on ${name}`);
      if (numRows < 1 || numCols < 1) throw new Error(`Bad range size: ${numRows}x${numCols} on ${name}`);

      const range = {
        getValues() {
          const out = [];
          for (let r = 0; r < numRows; r++) {
            const line = [];
            for (let c = 0; c < numCols; c++) line.push(cell(row - 1 + r, col - 1 + c));
            out.push(line);
          }
          return out;
        },
        setValues(values) {
          if (values.length !== numRows) throw new Error(`setValues row mismatch on ${name}: range ${numRows}, data ${values.length}`);
          values.forEach((line, r) => {
            if (line.length !== numCols) throw new Error(`setValues column mismatch on ${name}: range ${numCols}, data ${line.length}`);
            line.forEach((v, c) => setCell(row - 1 + r, col - 1 + c, v));
          });
          return range;
        },
        clearContent() {
          for (let r = 0; r < numRows; r++) for (let c = 0; c < numCols; c++) setCell(row - 1 + r, col - 1 + c, '');
          return range;
        },
        setNumberFormat: () => range,
        setFontWeight: () => range
      };
      return range;
    },
    _dump: () => grid
  };
  return sheet;
}

function makeSpreadsheet() {
  const sheets = {};
  let tz = 'Etc/GMT';
  return {
    getSheetByName: n => sheets[n] || null,
    insertSheet(n) { sheets[n] = makeSheet(n); return sheets[n]; },
    setSpreadsheetTimeZone(z) { tz = z; },
    getSpreadsheetTimeZone: () => tz,
    _sheets: sheets
  };
}

// ===========================================================================
// Fake Apps Script services
// ===========================================================================
function formatDate(date, tz, pattern) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
  }).formatToParts(new Date(date));
  const g = t => parts.find(p => p.type === t).value;
  return pattern
    .replace('yyyy', g('year')).replace('MM', g('month')).replace('dd', g('day'))
    .replace('HH', g('hour')).replace('mm', g('minute')).replace('ss', g('second'))
    .replace(/(^|[^H])H(?!H)/, (m, p) => p + String(Number(g('hour'))));
}

const scriptProps = { TG_BOT_TOKEN: '123456789:AAtest_token_value_that_is_secret_xx' };

// Records every Telegram call so tests can assert on them.
const telegram = { sent: [], failNext: 0, failAllWith: null, calls: 0 };

// Records trigger installation so setupTriggers() can be asserted on.
const triggers = { installed: [], deleted: 0 };

const spreadsheet = makeSpreadsheet();

const sandbox = {
  console,
  Utilities: {
    formatDate,
    sleep() {},                       // no real waiting in tests
    getUuid: () => 'uuid-' + Math.random().toString(36).slice(2, 10)
  },
  SpreadsheetApp: {
    getActive: () => spreadsheet,
    getUi() { throw new Error('no ui'); }
  },
  PropertiesService: {
    getScriptProperties: () => ({
      getProperty: k => (k in scriptProps ? scriptProps[k] : null),
      setProperty: (k, v) => { scriptProps[k] = v; }
    })
  },
  LockService: {
    getScriptLock: () => ({ tryLock: () => true, releaseLock() {} })
  },
  ScriptApp: {
    getProjectTriggers: () => triggers.installed.map(t => ({
      getHandlerFunction: () => t.handler,
      _t: t
    })),
    deleteTrigger(t) {
      triggers.deleted++;
      triggers.installed = triggers.installed.filter(x => x !== t._t);
    },
    newTrigger(handler) {
      const spec = { handler };
      const builder = {
        timeBased: () => builder,
        atHour(h) { spec.hour = h; return builder; },
        everyDays(n) { spec.everyDays = n; return builder; },
        everyHours(n) { spec.everyHours = n; return builder; },
        inTimezone(tz) { spec.tz = tz; return builder; },
        create() { triggers.installed.push(spec); return spec; }
      };
      return builder;
    },
    getService: () => ({ getUrl: () => '' })
  },
  ContentService: {
    MimeType: { TEXT: 'TEXT' },
    createTextOutput: () => ({ setMimeType: () => ({}) })
  },
  HtmlService: {
    createTemplateFromFile: () => ({ evaluate: () => ({ setTitle: () => ({ addMetaTag: () => ({}) }) }) }),
    createHtmlOutput: () => ({ setTitle: () => ({}) })
  },
  UrlFetchApp: {
    fetch(url, options) {
      telegram.calls++;
      const method = url.split('/').pop();
      const payload = JSON.parse(options.payload);

      if (telegram.failAllWith) {
        return { getResponseCode: () => telegram.failAllWith.code, getContentText: () => JSON.stringify(telegram.failAllWith.body) };
      }
      if (telegram.failNext > 0) {
        telegram.failNext--;
        return { getResponseCode: () => 502, getContentText: () => JSON.stringify({ ok: false, description: 'Bad Gateway' }) };
      }
      if (method === 'sendMessage') telegram.sent.push(payload.text);
      return { getResponseCode: () => 200, getContentText: () => JSON.stringify({ ok: true, result: { message_id: telegram.sent.length } }) };
    }
  }
};
vm.createContext(sandbox);

for (const f of ['Constants.gs', 'Util.gs', 'Store.gs', 'Tasks.gs', 'Report.gs', 'Telegram.gs', 'Scheduler.gs', 'Webhook.gs', 'Import.gs', 'Code.gs', 'Tests.gs']) {
  vm.runInContext(fs.readFileSync(path.join(SRC, f), 'utf8'), sandbox, { filename: f });
}

// ===========================================================================
let failures = 0;
function check(name, actual, expected) {
  if (String(actual) === String(expected)) console.log(`  PASS  ${name}`);
  else { failures++; console.log(`  FAIL  ${name}\n        expected: ${expected}\n        actual:   ${actual}`); }
}
function section(t) { console.log(`\n=== ${t} ===`); }

// ---------------------------------------------------------------------------
section('Sheet bootstrap');
sandbox.initSheets();
check('Tasks tab created', !!spreadsheet.getSheetByName('Tasks'), true);
check('Updates tab created', !!spreadsheet.getSheetByName('Updates'), true);
check('Config tab created', !!spreadsheet.getSheetByName('Config'), true);
check('Log tab created', !!spreadsheet.getSheetByName('Log'), true);
check('Tasks headers written',
  spreadsheet.getSheetByName('Tasks').getRange(1, 1, 1, 10).getValues()[0].join(','),
  'id,title,deadline,status,note,subs,created,updated,sortOrder,archived');
check('config defaults present', sandbox.getConfig_().heading, 'Task on Hold');
check('default timezone', sandbox.getConfig_().timezone, 'Asia/Phnom_Penh');
check('default send time', sandbox.getConfig_().sendTime, '18:00');

// ---------------------------------------------------------------------------
section('Create');
sandbox.clearConfigCache_();
const t1 = sandbox.createTask_({ title: 'Wooden A Stand — Google Review', deadline: '2026-08-14', status: 'progress', note: 'PO is processing.' });
check('task has an id', /^t[a-z0-9]+$/.test(t1.id), true);
check('deadline stored as ISO', t1.deadline, '2026-08-14');
check('status stored', t1.status, 'progress');
check('one task in the sheet', sandbox.readTasks_().length, 1);
check('first note recorded in history', sandbox.readUpdatesForTask_(t1.id).length, 1);

const t2 = sandbox.createTask_({
  title: 'GIA Directory Unit', deadline: '08/08/2026', status: 'hold',
  note: 'Tomorrow will go to put the mock on each unit.',
  subs: [{ text: 'G1109 — 88 Pawnshop Co., Ltd.' }, { text: 'GIA 36F — SASC Study Abroad Service Centre' }]
});
check('day-first date parsed on create', t2.deadline, '2026-08-08');
check('sub-items normalised to objects', t2.subs.length, 2);
check('sub-items get ids', !!t2.subs[0].id, true);
check('sub-items default to not done', t2.subs[0].done, false);

const t3 = sandbox.createTask_({ title: 'Check the Sabay logo removal on pylon', deadline: '2026-08-14', status: 'pending', note: 'On Pending.' });
check('three tasks now', sandbox.readTasks_().length, 3);
check('sortOrder increments', t3.sortOrder, 3);

section('Validation');
function err(fn) { try { fn(); return '(no error)'; } catch (e) { return e.message; } }
check('empty title rejected', err(() => sandbox.createTask_({ title: '   ' })), 'A task needs a title.');
check('bad date rejected',
  err(() => sandbox.createTask_({ title: 'x', deadline: 'whenever' })).indexOf('is not a date I understand') > 0, true);
check('bad status rejected',
  err(() => sandbox.createTask_({ title: 'x', status: 'banana' })).indexOf('Status must be one of'), 0);
check('a written status alias is still accepted',
  sandbox.validateTaskPayload_({ title: 'x', status: 'In Progress' }, 'Asia/Phnom_Penh').status, 'progress');
check('non-array subs rejected', err(() => sandbox.createTask_({ title: 'x', subs: 'nope' })), 'Sub-items must be a list.');
check('unknown id rejected on update',
  err(() => sandbox.updateTask_({ id: 'does-not-exist', title: 'x' })).indexOf('no longer exists') > 0, true);
check('nothing was written by the failed creates', sandbox.readTasks_().length, 3);

// ---------------------------------------------------------------------------
section('Update and history');
sandbox.updateTask_({ id: t1.id, note: 'Now working with supplier on the QR.' });
check('note updated', sandbox.readTasks_().find(t => t.id === t1.id).note, 'Now working with supplier on the QR.');
check('history grew', sandbox.readUpdatesForTask_(t1.id).length, 2);
check('history newest first', sandbox.readUpdatesForTask_(t1.id)[0].newNote, 'Now working with supplier on the QR.');
check('history keeps the old value', sandbox.readUpdatesForTask_(t1.id)[0].oldNote, 'PO is processing.');

sandbox.updateTask_({ id: t1.id, note: 'Now working with supplier on the QR.' });
check('an unchanged note adds no history row', sandbox.readUpdatesForTask_(t1.id).length, 2);

sandbox.updateTask_({ id: t2.id, subs: [{ id: t2.subs[0].id, text: 'G1109 — 88 Pawnshop Co., Ltd.', done: true }, { text: 'GIA 36F — SASC Study Abroad Service Centre', done: false }] });
check('sub-item completion persists', sandbox.readTasks_().find(t => t.id === t2.id).subs[0].done, true);
check('editing subs did not disturb the title', sandbox.readTasks_().find(t => t.id === t2.id).title, 'GIA Directory Unit');

sandbox.updateTask_({ id: t3.id, deadline: '' });
check('deadline can be cleared', sandbox.readTasks_().find(t => t.id === t3.id).deadline, '');
sandbox.updateTask_({ id: t3.id, deadline: '2026-08-14' });

// ---------------------------------------------------------------------------
section('Round-trip through the sheet');
const reread = sandbox.readTasks_().find(t => t.id === t2.id);
check('em dash survives storage', reread.subs[1].text, 'GIA 36F — SASC Study Abroad Service Centre');
check('title with em dash survives', sandbox.readTasks_().find(t => t.id === t1.id).title, 'Wooden A Stand — Google Review');
check('deadline is still a plain string, not a Date', typeof reread.deadline, 'string');

// ---------------------------------------------------------------------------
section('Report from real stored data');
const report = sandbox.composeReport_({ todayIso: '2026-08-08' });
const expected = [
  'Task on Hold | 8 August 2026:',
  '',
  '1. Wooden A Stand — Google Review (Deadline: 14 Aug 2026)',
  'Status: Now working with supplier on the QR.',
  '',
  '2. GIA Directory Unit (Deadline: 8 Aug 2026)',
  '- G1109 — 88 Pawnshop Co., Ltd.',
  '- GIA 36F — SASC Study Abroad Service Centre',
  'Status: Tomorrow will go to put the mock on each unit.',
  '',
  '3. Check the Sabay logo removal on pylon (Deadline: 14 Aug 2026)',
  'Status: On Pending.'
].join('\n');
check('report built from the sheet matches the required format', report.text, expected);
check('one message needed', report.parts.length, 1);

// ---------------------------------------------------------------------------
section('Telegram send');
sandbox.setConfig_({ chatId: '555000111' });
sandbox.clearConfigCache_();
telegram.sent = [];
const sendResult = sandbox.sendReportNow({ todayIso: '2026-08-08' });
check('one message sent', telegram.sent.length, 1);
check('the message is the report', telegram.sent[0], expected);
check('reported message count', sendResult.messages, 1);
check('manual send does NOT mark the day as sent', sandbox.getConfig_().lastSent, '');
check('log recorded the manual send', sandbox.readLog_(1)[0].outcome, 'manual');

section('Retry behaviour');
telegram.sent = [];
telegram.failNext = 2;               // first two attempts fail, third succeeds
sandbox.clearConfigCache_();
sandbox.sendReportNow({ todayIso: '2026-08-08' });
check('recovered after two transient failures', telegram.sent.length, 1);

telegram.sent = [];
telegram.failAllWith = { code: 400, body: { ok: false, description: 'Bad Request: chat not found' } };
sandbox.clearConfigCache_();
check('a 400 surfaces the real reason',
  err(() => sandbox.sendReportNow({ todayIso: '2026-08-08' })).indexOf('chat not found') > 0, true);
check('nothing was sent', telegram.sent.length, 0);
check('the failure is in the log', sandbox.readLog_(1)[0].outcome, 'manual-failed');
check('the bot token never reaches the log',
  sandbox.readLog_(20).some(r => r.detail.indexOf('AAtest_token') !== -1), false);
telegram.failAllWith = null;

// ---------------------------------------------------------------------------
section('Scheduled send and idempotency');
telegram.sent = [];
sandbox.clearConfigCache_();
const FRI_1801 = new Date('2026-08-14T11:01:00Z');   // 18:01 in Phnom Penh, a Friday

// Freeze "now" so performSend_ agrees with the decision table.
const RealDate = Date;
function freezeTime(when) {
  sandbox.Date = class extends RealDate {
    constructor(...args) { super(...(args.length ? args : [when])); }
    static now() { return new RealDate(when).getTime(); }
  };
}
freezeTime(FRI_1801);

const run1 = sandbox.sendDailyReportGuarded_('daily-trigger');
check('the scheduled run sent', run1.sent, true);
check('exactly one message went out', telegram.sent.length, 1);
check('lastSent is now today', sandbox.getConfig_().lastSent, '2026-08-14');

const run2 = sandbox.sendDailyReportGuarded_('hourly-catchup');
check('the hourly retry does not send a second copy', run2.sent, false);
check('and it says why', run2.reason, 'already-sent');
check('still only one message total', telegram.sent.length, 1);

const run3 = sandbox.sendDailyReportGuarded_('daily-trigger');
check('re-running the daily trigger sends nothing either', telegram.sent.length, 1);

section('A failed scheduled send is retried, not marked done');
sandbox.setConfig_({ lastSent: '' });
sandbox.clearConfigCache_();
telegram.sent = [];
telegram.failAllWith = { code: 500, body: { ok: false, description: 'Internal Server Error' } };

let threw = false;
try { sandbox.sendDailyReportGuarded_('daily-trigger'); } catch (e) { threw = true; }
check('lastSent is NOT written after a failure', sandbox.getConfig_().lastSent, '');
check('the missed day is recorded', sandbox.getConfig_().missedDays, '2026-08-14');
check('the failure is logged', sandbox.readLog_(1)[0].outcome, 'failed');

telegram.failAllWith = null;
sandbox.clearConfigCache_();
const retry = sandbox.sendDailyReportGuarded_('hourly-catchup');
check('the hourly retry then delivers it', retry.sent, true);
check('lastSent is set once it really went', sandbox.getConfig_().lastSent, '2026-08-14');
check('missedDays cleared after success', sandbox.getConfig_().missedDays, '');

section('Missed days are reported on the next successful run');
sandbox.setConfig_({ lastSent: '', missedDays: '2026-08-12,2026-08-13' });
sandbox.clearConfigCache_();
telegram.sent = [];
sandbox.sendDailyReportGuarded_('daily-trigger');
check('an extra notice message was sent', telegram.sent.length, 2);
check('the notice names the missed days',
  telegram.sent[1].indexOf('12 August 2026') > 0 && telegram.sent[1].indexOf('13 August 2026') > 0, true);
check('the report itself came first', telegram.sent[0].indexOf('Task on Hold |'), 0);
check('missedDays is cleared afterwards', sandbox.getConfig_().missedDays, '');

section('Weekend and disabled');
sandbox.setConfig_({ lastSent: '' });
sandbox.clearConfigCache_();
telegram.sent = [];
freezeTime(new Date('2026-08-15T11:30:00Z')); // Saturday
check('Saturday sends nothing', sandbox.sendDailyReportGuarded_('daily-trigger').reason, 'weekend');
check('really nothing sent', telegram.sent.length, 0);

freezeTime(FRI_1801);
sandbox.setConfig_({ enabled: 'FALSE' });
sandbox.clearConfigCache_();
check('disabled sends nothing', sandbox.sendDailyReportGuarded_('daily-trigger').reason, 'disabled');
check('still nothing sent', telegram.sent.length, 0);
sandbox.setConfig_({ enabled: 'TRUE', lastSent: '' });
sandbox.clearConfigCache_();

// ---------------------------------------------------------------------------
section('Delete and restore');
sandbox.Date = RealDate;
const before = sandbox.readTasks_().length;
const snapshot = sandbox.deleteTask_(t3.id);
check('task removed', sandbox.readTasks_().length, before - 1);
check('snapshot carries the title', snapshot.title, 'Check the Sabay logo removal on pylon');

sandbox.restoreTask_(snapshot);
check('task restored', sandbox.readTasks_().length, before);
check('restored with the same id', !!sandbox.readTasks_().find(t => t.id === t3.id), true);
check('its history still points at it', sandbox.readUpdatesForTask_(t3.id).length >= 1, true);
sandbox.restoreTask_(snapshot);
check('restoring twice does not duplicate', sandbox.readTasks_().length, before);

// ---------------------------------------------------------------------------
section('Config writes');
sandbox.clearConfigCache_();
const saved = sandbox.apiSaveConfig({ heading: 'Task on Hold', weekdaysOnly: false, chatId: '999888777' });
check('config saved ok', saved.ok, true);
check('weekdaysOnly written as text', sandbox.getConfig_().weekdaysOnly, 'FALSE');
check('chatId written', sandbox.getConfig_().chatId, '999888777');
check('a non-numeric chat id is rejected',
  sandbox.apiSaveConfig({ chatId: 'not-a-number' }).error.indexOf('is a number') > 0, true);
check('a bad send time is rejected',
  sandbox.apiSaveConfig({ sendTime: '25:99' }).error.indexOf('not a valid 24-hour time') > 0, true);
check('the rejected values did not stick', sandbox.getConfig_().chatId, '999888777');
check('internal keys cannot be written from the browser',
  (sandbox.apiSaveConfig({ lastSent: '1999-01-01' }), sandbox.getConfig_().lastSent !== '1999-01-01'), true);

// ---------------------------------------------------------------------------
section('Trigger installation');
triggers.installed = []; triggers.deleted = 0;
sandbox.clearConfigCache_();
sandbox.setupTriggers();
check('exactly two triggers installed', triggers.installed.length, 2);
check('a daily send trigger exists',
  triggers.installed.some(t => t.handler === 'runScheduledSend' && t.everyDays === 1), true);
check('it is pinned to the configured hour', triggers.installed.find(t => t.handler === 'runScheduledSend').hour, 18);
check('it is pinned to the configured timezone',
  triggers.installed.find(t => t.handler === 'runScheduledSend').tz, 'Asia/Phnom_Penh');
check('an hourly retry trigger exists',
  triggers.installed.some(t => t.handler === 'runCatchUpSend' && t.everyHours === 1), true);

const beforeRerun = triggers.installed.length;
sandbox.setupTriggers();
check('re-running does not stack duplicates', triggers.installed.length, beforeRerun);
check('the old ones were deleted first', triggers.deleted, 2);

section('Changing the send time rebuilds the schedule');
triggers.installed = []; triggers.deleted = 0;
sandbox.clearConfigCache_();
const timeChange = sandbox.apiSaveConfig({ sendTime: '17:30' });
check('the save succeeded', timeChange.ok, true);
check('it reports that it rescheduled', timeChange.data.rescheduled, true);
check('the new hour is baked into the trigger',
  triggers.installed.find(t => t.handler === 'runScheduledSend').hour, 17);
check('the stored send time changed', sandbox.getConfig_().sendTime, '17:30');

triggers.installed = []; triggers.deleted = 0;
sandbox.clearConfigCache_();
const noTimeChange = sandbox.apiSaveConfig({ heading: 'Task on Hold' });
check('an unrelated setting does not rebuild the schedule', noTimeChange.data.rescheduled, false);
check('and installs nothing', triggers.installed.length, 0);

sandbox.apiSaveConfig({ sendTime: '18:00' });
sandbox.clearConfigCache_();
check('trigger status is reported to the UI', sandbox.getTriggerStatus_().daily, true);

section('A bad timezone is rejected before it breaks the trigger');
check('unknown timezone rejected',
  sandbox.apiSaveConfig({ timezone: 'Mars/Olympus_Mons' }).error.indexOf('not a timezone Google recognises') > 0, true);
check('the good timezone survived', sandbox.getConfig_().timezone, 'Asia/Phnom_Penh');

// ---------------------------------------------------------------------------
section('Log trimming');
for (let i = 0; i < 210; i++) sandbox.logEvent_('test', 'entry ' + i, 0);
const logRows = spreadsheet.getSheetByName('Log').getLastRow() - 1;
check('log capped at 200 rows', logRows <= 200, true);
check('newest entry survives', sandbox.readLog_(1)[0].detail, 'entry 209');

// ---------------------------------------------------------------------------
section('Import');
const backup = JSON.stringify([
  { id: 'old1', title: 'Lift background panel', deadline: '20 Aug 2026', status: 'In Progress', note: 'Artwork approved.', subs: ['Level 3', 'Level 7'], updates: [{ date: '2026-08-01', oldNote: '', newNote: 'Waiting on artwork.' }] },
  { id: 'old2', title: 'Pylon sign repaint', deadline: '2026-09-01', status: 'pending', note: '', subs: [], updates: [] },
  { title: 'No id task', deadline: 'bad-date', status: 'hold', note: 'x' },
  { title: '   ' }
]);
const imp = sandbox.importFromJsonText(backup, 'merge');
check('two ids plus one generated imported', imp.imported, 3);
check('the untitled row was skipped', imp.skipped, 1);
check('history came across', imp.historyRows, 1);
check('both problem rows are reported, neither is fatal', imp.problems.length, 2);
check('the bad deadline is named', imp.problems.some(p => p.indexOf('could not read the deadline') > 0), true);
check('the untitled row is named', imp.problems.some(p => p.indexOf('no title, skipped') > 0), true);
check('old id preserved', !!sandbox.readTasks_().find(t => t.id === 'old1'), true);
check('written status normalised', sandbox.readTasks_().find(t => t.id === 'old1').status, 'progress');
check('written date parsed', sandbox.readTasks_().find(t => t.id === 'old1').deadline, '2026-08-20');
check('string subs became objects', sandbox.readTasks_().find(t => t.id === 'old1').subs.length, 2);

const imp2 = sandbox.importFromJsonText(backup, 'merge');
check('re-importing the same file adds nothing', imp2.imported, 1); // only the id-less row is new
check('invalid JSON is rejected clearly',
  err(() => sandbox.importFromJsonText('{not json', 'merge')).indexOf('not valid JSON') > 0, true);

section('Export round-trips');
const exported = sandbox.exportAsJson();
const parsedBack = JSON.parse(exported);
check('export includes every task', parsedBack.length, sandbox.readTasks_().length);
check('export carries history', parsedBack.find(t => t.id === 'old1').updates.length >= 1, true);

// ---------------------------------------------------------------------------
section('Archiving');
sandbox.clearConfigCache_();
const oldDone = sandbox.createTask_({ title: 'Finished long ago', status: 'done', note: 'Done.' });
sandbox.updateTask_({ id: oldDone.id, status: 'done' });
// Backdate its updated stamp directly in the sheet.
const tasksNow = sandbox.readTasks_();
tasksNow.find(t => t.id === oldDone.id).updated = '2026-06-01 09:00:00';
sandbox.writeTasks_(tasksNow);
const archived = sandbox.archiveOldDone_('2026-08-14');
check('the old finished task was archived', archived, 1);
check('it is archived, not deleted', !!sandbox.readTasks_().find(t => t.id === oldDone.id), true);
check('archived tasks stay out of the report',
  sandbox.composeReport_({ todayIso: '2026-08-14', includeDone: true }).text.indexOf('Finished long ago'), -1);

// ---------------------------------------------------------------------------
section('Webhook commands');
sandbox.setConfig_({ chatId: '555000111', webhookEnabled: 'TRUE' });
sandbox.clearConfigCache_();
scriptProps.TG_WEBHOOK_SECRET = 'secret123';

function post(text, opts) {
  opts = opts || {};
  telegram.sent = [];
  sandbox.doPost({
    parameter: { s: opts.secret === undefined ? 'secret123' : opts.secret },
    postData: { contents: JSON.stringify({ message: { chat: { id: opts.chatId || '555000111' }, text: text } }) }
  });
  return telegram.sent;
}

check('/help replies', post('/help')[0].indexOf('Daily Work Tracker commands'), 0);
check('a wrong secret is ignored', post('/help', { secret: 'wrong' }).length, 0);
check('a missing secret is ignored', post('/help', { secret: '' }).length, 0);
check('a stranger\'s chat id is ignored', post('/help', { chatId: '111222333' }).length, 0);
check('/list numbers the open tasks', post('/list')[0].indexOf('1. '), 0);
check('/add creates a task', post('/add Fix the lift sign | 25 Aug 2026')[0].indexOf('Added: Fix the lift sign'), 0);
check('the added task has the parsed deadline',
  sandbox.readTasks_().find(t => t.title === 'Fix the lift sign').deadline, '2026-08-25');
check('/add without a date still works', post('/add Just a title')[0].indexOf('No deadline set') > 0, true);
check('/add keeps a non-date after the pipe in the title',
  (post('/add Sign A | with note'), !!sandbox.readTasks_().find(t => t.title === 'Sign A | with note')), true);

post('/list');
const listedIds = JSON.parse(sandbox.getConfig_().lastListIds);
check('/list stored the id mapping', listedIds.length > 0, true);
const firstTitle = sandbox.readTasks_().find(t => t.id === listedIds[0]).title;
check('/done 1 completes the first listed task', post('/done 1')[0], 'Marked done: ' + firstTitle);
check('it really is done', sandbox.readTasks_().find(t => t.id === listedIds[0]).status, 'done');
check('/note 2 replaces the note', post('/note 2 Waiting on the supplier')[0].indexOf('Status: Waiting on the supplier') > 0, true);
check('the note was written', sandbox.readTasks_().find(t => t.id === listedIds[1]).note, 'Waiting on the supplier');
check('/note also recorded history', sandbox.readUpdatesForTask_(listedIds[1]).length >= 1, true);
check('an out-of-range number is handled', post('/done 999')[0].indexOf('There is no task number 999'), 0);
check('an unknown command is handled', post('/wibble')[0].indexOf('I do not know /wibble'), 0);
check('/report sends the report', post('/report')[0].indexOf('Task on Hold |'), 0);

sandbox.setConfig_({ webhookEnabled: 'FALSE' });
sandbox.clearConfigCache_();
check('webhookEnabled FALSE ignores everything', post('/help').length, 0);

// ---------------------------------------------------------------------------
section('Bootstrap payload for the UI');
sandbox.setConfig_({ webhookEnabled: 'TRUE' });
sandbox.clearConfigCache_();
const boot = sandbox.apiBootstrap();
check('bootstrap succeeds', boot.ok, true);
check('it carries tasks', boot.data.tasks.length > 0, true);
check('it carries today', /^\d{4}-\d{2}-\d{2}$/.test(boot.data.today), true);
check('tasks are decorated with daysLeft', boot.data.tasks.some(t => t.daysLeft !== null), true);
check('it reports the token is present', boot.data.health.hasToken, true);
check('THE BOT TOKEN IS NOT IN THE PAYLOAD',
  JSON.stringify(boot).indexOf('AAtest_token') === -1, true);
check('the webhook secret is not in the payload',
  JSON.stringify(boot).indexOf('secret123') === -1, true);

section('Script-injection safety of the inline boot data');
sandbox.createTask_({ title: 'Break out</script><script>alert(1)</script>', status: 'pending' });
const inline = sandbox.inlineJson_(sandbox.apiBootstrap());
check('no raw closing script tag survives', inline.indexOf('</script>'), -1);
check('the < is escaped instead', inline.indexOf('\\u003c/script>') > 0, true);
check('the data itself is unchanged after parsing',
  JSON.parse(inline).data.tasks.some(t => t.title === 'Break out</script><script>alert(1)</script>'), true);

// ---------------------------------------------------------------------------
section('The in-editor test suite (Tests.gs) itself');
// This is what the user runs from the Apps Script editor, so it needs to work.
const inEditor = sandbox.runAllTests();
check('runAllTests reports every check passing',
  /ALL \d+ CHECKS PASSED/.test(inEditor), true);
check('runAllTests has no failures', inEditor.indexOf('FAIL'), -1);

const liveTest = sandbox.runLiveSheetTest();
check('runLiveSheetTest completes', liveTest.indexOf('Sheet is back as it was') > 0, true);
check('runLiveSheetTest recorded two history rows', liveTest.indexOf('History rows: 2 (expected 2)') > 0, true);
check('runLiveSheetTest cleaned up after itself',
  sandbox.readTasks_().some(t => t.title === 'TEST — safe to delete'), false);

// ---------------------------------------------------------------------------
console.log(`\n${failures === 0 ? 'ALL CHECKS PASSED' : failures + ' CHECK(S) FAILED'}\n`);
process.exit(failures === 0 ? 0 : 1);
