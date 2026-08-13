/**
 * The report format.
 *
 * These are the same assertions as the Apps Script build, deliberately: moving
 * the hosting to Vercel must not change a single character of what lands in
 * Telegram. If this file passes on both builds, the format is safe.
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import { SAFE_LIMIT } from '../lib/constants.js';
import { buildReport, renderTaskBlock, selectReportTasks, splitForTelegram } from '../lib/report.js';
import {
  addDaysIso, daysBetweenIso, formatLongDate, formatShortDate,
  isIsoDate, isWeekendIso, parseDateInput, parseHour
} from '../lib/util.js';

// The sample from the brief. Note the statuses: the sample orders Wooden A
// Stand (14 Aug) ahead of GIA Directory Unit (8 Aug), which only happens when
// the first is In Progress and the second On Hold — status group wins over
// deadline.
const SAMPLE = [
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

test('report matches the required format exactly', () => {
  const report = buildReport(SAMPLE, {
    heading: 'Task on Hold', todayIso: '2026-08-08', includeDone: false, subItemMode: 'all'
  });
  assert.equal(report.text, EXPECTED);
});

test('ordering: status group first, then deadline ascending, undated last', () => {
  const mixed = [
    { id: '1', title: 'Pending later', deadline: '2026-08-20', status: 'pending', subs: [] },
    { id: '2', title: 'Hold early', deadline: '2026-08-09', status: 'hold', subs: [] },
    { id: '3', title: 'Progress late', deadline: '2026-08-30', status: 'progress', subs: [] },
    { id: '4', title: 'Progress early', deadline: '2026-08-10', status: 'progress', subs: [] },
    { id: '5', title: 'Hold undated', deadline: '', status: 'hold', subs: [] },
    { id: '6', title: 'Done one', deadline: '2026-08-01', status: 'done', subs: [] }
  ];

  assert.equal(
    selectReportTasks(mixed, false).map(t => t.title).join(' | '),
    'Progress early | Progress late | Hold early | Hold undated | Pending later'
  );
  assert.equal(selectReportTasks(mixed, true).length, 6);
  assert.equal(selectReportTasks(mixed, true).at(-1).title, 'Done one');
});

test('archived tasks never appear', () => {
  assert.equal(selectReportTasks([{ id: 'z', title: 'Old', status: 'hold', archived: true, subs: [] }], true).length, 0);
});

test('a task with no note falls back to its status label', () => {
  assert.equal(
    renderTaskBlock({ id: 'x', title: 'No note', deadline: '', status: 'pending', subs: [] }, 4, {}),
    '4. No note\nStatus: On Pending.'
  );
});

test('a task with no deadline omits the bracket', () => {
  assert.equal(
    renderTaskBlock({ id: 'x', title: 'Undated', deadline: '', status: 'progress', note: 'Doing it.', subs: [] }, 1, {}),
    '1. Undated\nStatus: Doing it.'
  );
});

test('an empty report says Nothing to report', () => {
  assert.equal(
    buildReport([], { heading: 'Task on Hold', todayIso: '2026-08-08' }).text,
    'Task on Hold | 8 August 2026:\n\nNothing to report.'
  );
});

test('subItemMode controls whether finished sub-items are listed', () => {
  const task = {
    id: 'q', title: 'Mixed subs', deadline: '', status: 'hold', note: 'Half done.',
    subs: [{ id: '1', text: 'Alpha', done: true }, { id: '2', text: 'Beta', done: false }]
  };
  assert.equal(renderTaskBlock(task, 1, { subItemMode: 'all' }), '1. Mixed subs\n- Alpha\n- Beta\nStatus: Half done.');
  assert.equal(renderTaskBlock(task, 1, { subItemMode: 'open' }), '1. Mixed subs\n- Beta\nStatus: Half done.');
});

test('long reports split on task boundaries and lose nothing', () => {
  const blocks = [];
  for (let i = 1; i <= 60; i++) {
    blocks.push(`${i}. Task number ${i} with a reasonably long title\nStatus: ${'x'.repeat(120)}`);
  }
  const heading = 'Task on Hold | 8 August 2026:';
  const parts = splitForTelegram(heading, blocks, SAFE_LIMIT);

  assert.ok(parts.length > 1, 'expected more than one message');
  for (const part of parts) assert.ok(part.length <= SAFE_LIMIT, 'a part exceeded the limit');

  // No task straddles two messages: each opener has its own Status line.
  for (const part of parts) {
    const openers = (part.match(/^\d+\. /gm) || []).length;
    const statuses = (part.match(/^Status: /gm) || []).length;
    assert.equal(openers, statuses);
  }

  assert.equal(parts.join('\n\n'), `${heading}\n\n${blocks.join('\n\n')}`);
});

test('a single oversized task is split rather than dropped', () => {
  const parts = splitForTelegram('Heading:', [`1. Huge\n${'y'.repeat(9000)}`], SAFE_LIMIT);
  assert.ok(parts.length >= 3);
  for (const part of parts) assert.ok(part.length <= SAFE_LIMIT);
});

test('date formats', () => {
  assert.equal(formatLongDate('2026-08-08'), '8 August 2026');
  assert.equal(formatShortDate('2026-08-14'), '14 Aug 2026');
  assert.equal(formatShortDate('2026-08-08'), '8 Aug 2026');
});

test('weekend detection', () => {
  assert.equal(isWeekendIso('2026-08-08'), true);  // Saturday
  assert.equal(isWeekendIso('2026-08-09'), true);  // Sunday
  assert.equal(isWeekendIso('2026-08-10'), false); // Monday
  assert.equal(isWeekendIso('2026-08-14'), false); // Friday
});

test('calendar validation', () => {
  assert.equal(isIsoDate('2028-02-29'), true);
  assert.equal(isIsoDate('2027-02-29'), false);
  assert.equal(isIsoDate('2026-04-31'), false);
  assert.equal(isIsoDate('not a date'), false);
});

test('date parsing accepts what a person types', () => {
  assert.equal(parseDateInput('2026-08-14'), '2026-08-14');
  assert.equal(parseDateInput('14/08/2026'), '2026-08-14');
  assert.equal(parseDateInput('14 Aug 2026'), '2026-08-14');
  assert.equal(parseDateInput('August 14, 2026'), '2026-08-14');
  assert.equal(parseDateInput('next tuesday-ish'), '');
});

test('date arithmetic', () => {
  assert.equal(addDaysIso('2026-08-31', 1), '2026-09-01');
  assert.equal(addDaysIso('2026-01-01', -1), '2025-12-31');
  assert.equal(daysBetweenIso('2026-08-08', '2026-08-14'), 6);
  assert.equal(parseHour('18:00'), 18);
  assert.throws(() => parseHour('25:99'), /not a valid 24-hour time/);
  assert.throws(() => parseHour('evening'), /should look like/);
});
