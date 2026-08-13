/**
 * tools/verify-report.js — runs the real Report.gs + Util.gs source in Node and
 * checks the output against the sample report from the brief, character by
 * character. This is a development aid; it is not part of the Apps Script
 * project and does not need to be pasted into the editor.
 *
 *   node tools/verify-report.js
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const SRC = path.join(__dirname, '..', 'src');

// Minimal stand-ins for the Apps Script globals the pure code touches.
const sandbox = {
  console,
  Utilities: {
    formatDate(date, tz, fmt) {
      // Only used here for 'yyyy-MM-dd'; the report itself formats dates from
      // ISO strings with its own helpers, so this stub is enough.
      const d = new Date(date);
      const p = n => String(n).padStart(2, '0');
      if (fmt === 'yyyy-MM-dd') return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}`;
      return d.toISOString();
    }
  }
};
vm.createContext(sandbox);

for (const file of ['Constants.gs', 'Util.gs', 'Report.gs']) {
  vm.runInContext(fs.readFileSync(path.join(SRC, file), 'utf8'), sandbox, { filename: file });
}

// ---------------------------------------------------------------------------
// The sample from the brief, rebuilt as task records.
// ---------------------------------------------------------------------------
// Note the statuses: the sample orders Wooden A Stand (14 Aug) ahead of GIA
// Directory Unit (8 Aug), which only happens when the first is In Progress and
// the second is On Hold — status group wins over deadline, exactly as specified.
const tasks = [
  {
    id: 'a', title: 'Wooden A Stand — Google Review', deadline: '2026-08-14',
    status: 'progress', note: 'PO is processing and now starting to work with supplier to make sure the QR on the wooden stand is working.',
    subs: [], created: '2026-08-01 09:00:00', sortOrder: 1, archived: false
  },
  {
    id: 'b', title: 'GIA Directory Unit', deadline: '2026-08-08',
    status: 'hold', note: 'Tomorrow will go to put the mock on each unit, ensure all the mock and design is correct.',
    subs: [
      { id: 's1', text: 'G1109 — 88 Pawnshop Co., Ltd.', done: false },
      { id: 's2', text: 'GIA 36F — SASC Study Abroad Service Centre', done: false }
    ],
    created: '2026-08-01 09:01:00', sortOrder: 2, archived: false
  },
  {
    id: 'c', title: 'Check the Sabay logo removal on pylon', deadline: '2026-08-14',
    status: 'pending', note: 'On Pending.',
    subs: [], created: '2026-08-01 09:02:00', sortOrder: 3, archived: false
  }
];

const EXPECTED = [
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

let failures = 0;
function check(name, actual, expected) {
  if (actual === expected) {
    console.log(`  PASS  ${name}`);
  } else {
    failures++;
    console.log(`  FAIL  ${name}`);
    console.log('  ---- expected ----');
    console.log(JSON.stringify(expected));
    console.log('  ---- actual ------');
    console.log(JSON.stringify(actual));
  }
}

console.log('\n=== Report format ===');
const report = sandbox.buildReport_(tasks, {
  heading: 'Task on Hold',
  todayIso: '2026-08-08',
  includeDone: false,
  subItemMode: 'all'
});
check('matches the sample report exactly', report.text, EXPECTED);

console.log('\n--- rendered output ---');
console.log(report.text);
console.log('--- end ---');

// ---------------------------------------------------------------------------
console.log('\n=== Ordering ===');
const mixed = [
  { id: '1', title: 'Pending later', deadline: '2026-08-20', status: 'pending', note: '', subs: [], sortOrder: 1 },
  { id: '2', title: 'Hold early', deadline: '2026-08-09', status: 'hold', note: '', subs: [], sortOrder: 2 },
  { id: '3', title: 'Progress late', deadline: '2026-08-30', status: 'progress', note: '', subs: [], sortOrder: 3 },
  { id: '4', title: 'Progress early', deadline: '2026-08-10', status: 'progress', note: '', subs: [], sortOrder: 4 },
  { id: '5', title: 'Hold undated', deadline: '', status: 'hold', note: '', subs: [], sortOrder: 5 },
  { id: '6', title: 'Done one', deadline: '2026-08-01', status: 'done', note: '', subs: [], sortOrder: 6 }
];
check('status groups then deadline ascending, undated last',
  sandbox.selectReportTasks_(mixed, false).map(t => t.title).join(' | '),
  'Progress early | Progress late | Hold early | Hold undated | Pending later');
check('includeDone appends done tasks at the end',
  sandbox.selectReportTasks_(mixed, true).map(t => t.title).join(' | '),
  'Progress early | Progress late | Hold early | Hold undated | Pending later | Done one');
check('archived tasks never appear',
  sandbox.selectReportTasks_([{ id: 'z', title: 'Archived', status: 'hold', archived: true, subs: [] }], true).length,
  0);

console.log('\n=== Fallback status line ===');
check('no note falls back to the status label',
  sandbox.renderTaskBlock_({ id: 'x', title: 'No note task', deadline: '', status: 'pending', subs: [] }, 4, {}),
  '4. No note task\nStatus: On Pending.');
check('no deadline omits the bracket',
  sandbox.renderTaskBlock_({ id: 'x', title: 'Undated', deadline: '', status: 'progress', note: 'Doing it.', subs: [] }, 1, {}),
  '1. Undated\nStatus: Doing it.');

console.log('\n=== Empty report ===');
check('nothing to report',
  sandbox.buildReport_([], { heading: 'Task on Hold', todayIso: '2026-08-08' }).text,
  'Task on Hold | 8 August 2026:\n\nNothing to report.');

console.log('\n=== subItemMode ===');
const withDoneSub = {
  id: 'q', title: 'Mixed subs', deadline: '', status: 'hold', note: 'Half done.',
  subs: [{ id: '1', text: 'Alpha', done: true }, { id: '2', text: 'Beta', done: false }]
};
check('mode "all" lists every sub-item',
  sandbox.renderTaskBlock_(withDoneSub, 1, { subItemMode: 'all' }),
  '1. Mixed subs\n- Alpha\n- Beta\nStatus: Half done.');
check('mode "open" hides finished sub-items',
  sandbox.renderTaskBlock_(withDoneSub, 1, { subItemMode: 'open' }),
  '1. Mixed subs\n- Beta\nStatus: Half done.');

console.log('\n=== Message splitting ===');
const bigBlocks = [];
for (let i = 1; i <= 60; i++) {
  bigBlocks.push(`${i}. Task number ${i} with a reasonably long title for testing\nStatus: ${'x'.repeat(120)}`);
}
const parts = sandbox.splitForTelegram_('Task on Hold | 8 August 2026:', bigBlocks, 3900);
check('every part is within the Telegram limit',
  parts.every(p => p.length <= 3900), true);
check('splits produce more than one message', parts.length > 1, true);
check('no task is broken across two messages',
  parts.every(p => {
    // Every "N." opener in a part must be followed by its own Status line.
    const openers = (p.match(/^\d+\. /gm) || []).length;
    const statuses = (p.match(/^Status: /gm) || []).length;
    return openers === statuses;
  }), true);
check('rejoined parts equal the original report',
  parts.join('\n\n'),
  'Task on Hold | 8 August 2026:\n\n' + bigBlocks.join('\n\n'));

const oneHuge = ['1. Huge\n' + ('y'.repeat(9000))];
const hugeParts = sandbox.splitForTelegram_('Heading:', oneHuge, 3900);
check('a single oversized task is split rather than dropped',
  hugeParts.every(p => p.length <= 3900) && hugeParts.length >= 3, true);

console.log('\n=== Date helpers ===');
check('long date', sandbox.formatLongDate_('2026-08-08'), '8 August 2026');
check('short date', sandbox.formatShortDate_('2026-08-14'), '14 Aug 2026');
check('single digit short date', sandbox.formatShortDate_('2026-08-08'), '8 Aug 2026');
check('weekend detection — Saturday', sandbox.isWeekendIso_('2026-08-08'), true);
check('weekend detection — Sunday', sandbox.isWeekendIso_('2026-08-09'), true);
check('weekend detection — Monday', sandbox.isWeekendIso_('2026-08-10'), false);
check('weekend detection — Friday', sandbox.isWeekendIso_('2026-08-14'), false);
check('leap day is valid', sandbox.isIsoDate_('2028-02-29'), true);
check('non-leap 29 Feb is rejected', sandbox.isIsoDate_('2027-02-29'), false);
check('31 April is rejected', sandbox.isIsoDate_('2026-04-31'), false);
check('parse day-first slashes', sandbox.parseDateInput_('14/08/2026'), '2026-08-14');
check('parse written date', sandbox.parseDateInput_('14 Aug 2026'), '2026-08-14');
check('parse ISO', sandbox.parseDateInput_('2026-08-14'), '2026-08-14');
check('parse rubbish returns empty', sandbox.parseDateInput_('next tuesday-ish'), '');
check('add days across a month boundary', sandbox.addDaysIso_('2026-08-31', 1), '2026-09-01');
check('days between', sandbox.daysBetweenIso_('2026-08-08', '2026-08-14'), 6);
check('parse hour', sandbox.parseHour_('18:00'), 18);

console.log('\n=== Control character stripping ===');
check("keeps newlines, drops control codes",
  sandbox.stripControl_("line one\n" + String.fromCharCode(7) + "line two" + String.fromCharCode(0) + " end"),
  "line one\nline two end");

console.log(`\n${failures === 0 ? 'ALL CHECKS PASSED' : failures + ' CHECK(S) FAILED'}\n`);
process.exit(failures === 0 ? 0 : 1);
