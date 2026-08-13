/**
 * End-to-end tests through the actual route handlers.
 *
 * Only `fetch` is faked. The store, the lock, validation, the report builder,
 * the scheduler, the auth checks and the routes are all the real code, talking
 * to an in-memory Redis that speaks the Upstash REST protocol.
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import { call, installFetchMock, TEST_ENV, useTestEnv } from './helpers.js';

const restoreEnv = useTestEnv();
const net = installFetchMock();

const app = (await import('../api/app.js')).default;
const cron = (await import('../api/cron.js')).default;
const telegram = (await import('../api/telegram.js')).default;

process.on('exit', () => { net.restore(); restoreEnv(); });

const AUTH = { 'x-app-key': TEST_ENV.APP_PASSWORD };

/** Calls an app action as the signed-in user. */
const action = (name, args = []) =>
  call(app, { method: 'POST', headers: AUTH, body: { action: name, args } });

/** Resets stored state between groups of tests. */
async function reset() {
  net.redis.clear();
  net.telegram.sent = [];
  net.telegram.calls = [];
  net.telegram.failNext = 0;
  net.telegram.failWith = null;
}

// ---------------------------------------------------------------------------
test('access control', async t => {
  await reset();

  await t.test('rejects a request with no password', async () => {
    const res = await call(app, { method: 'POST', body: { action: 'apiBootstrap' } });
    assert.equal(res.status, 401);
    assert.equal(res.body.ok, false);
  });

  await t.test('rejects a wrong password', async () => {
    const res = await call(app, { method: 'POST', headers: { 'x-app-key': 'guess' }, body: { action: 'apiBootstrap' } });
    assert.equal(res.status, 401);
  });

  await t.test('accepts the right password', async () => {
    const res = await action('apiBootstrap');
    assert.equal(res.status, 200);
    assert.equal(res.body.ok, true);
  });

  await t.test('rejects GET', async () => {
    const res = await call(app, { method: 'GET', headers: AUTH });
    assert.equal(res.status, 405);
  });

  await t.test('rejects an unknown action', async () => {
    const res = await action('apiDropEverything');
    assert.equal(res.body.ok, false);
    assert.match(res.body.error, /Unknown action/);
  });

  await t.test('refuses to serve at all when no password is configured', async () => {
    const saved = process.env.APP_PASSWORD;
    delete process.env.APP_PASSWORD;
    const res = await call(app, { method: 'POST', headers: AUTH, body: { action: 'apiBootstrap' } });
    process.env.APP_PASSWORD = saved;

    assert.equal(res.status, 503);
    assert.match(res.body.error, /no password set/);
  });
});

// ---------------------------------------------------------------------------
test('task lifecycle', async t => {
  await reset();
  let created;

  await t.test('creates a task', async () => {
    const res = await action('apiCreateTask', [{
      title: 'Wooden A Stand — Google Review',
      deadline: '14/08/2026',
      status: 'progress',
      note: 'PO is processing.'
    }]);
    assert.equal(res.body.ok, true);
    created = res.body.data;
    assert.match(created.id, /^t[a-z0-9]+$/);
    assert.equal(created.deadline, '2026-08-14', 'day-first date should be parsed');
    assert.equal(created.status, 'progress');
  });

  await t.test('the task survives a fresh read', async () => {
    const res = await action('apiListTasks');
    assert.equal(res.body.data.tasks.length, 1);
    assert.equal(res.body.data.tasks[0].title, 'Wooden A Stand — Google Review');
  });

  await t.test('records the first note in history', async () => {
    const res = await action('apiGetHistory', [created.id]);
    assert.equal(res.body.data.length, 1);
    assert.equal(res.body.data[0].newNote, 'PO is processing.');
  });

  await t.test('updates a note and keeps the old one', async () => {
    await action('apiUpdateTask', [{ id: created.id, note: 'Now working with the supplier.' }]);
    const res = await action('apiGetHistory', [created.id]);
    assert.equal(res.body.data.length, 2);
    assert.equal(res.body.data[0].newNote, 'Now working with the supplier.');
    assert.equal(res.body.data[0].oldNote, 'PO is processing.');
  });

  await t.test('an unchanged note adds no history', async () => {
    await action('apiUpdateTask', [{ id: created.id, note: 'Now working with the supplier.' }]);
    const res = await action('apiGetHistory', [created.id]);
    assert.equal(res.body.data.length, 2);
  });

  await t.test('sub-items round-trip, em dashes intact', async () => {
    await action('apiUpdateTask', [{
      id: created.id,
      subs: [{ text: 'G1109 — 88 Pawnshop Co., Ltd.', done: true }, { text: 'GIA 36F — SASC', done: false }]
    }]);
    const res = await action('apiListTasks');
    const task = res.body.data.tasks.find(t2 => t2.id === created.id);
    assert.equal(task.subs.length, 2);
    assert.equal(task.subs[0].text, 'G1109 — 88 Pawnshop Co., Ltd.');
    assert.equal(task.subs[0].done, true);
    assert.equal(task.subsDone, 1);
    assert.ok(task.subs[0].id, 'sub-items should be given ids');
  });

  await t.test('deletes and restores with the same id', async () => {
    const del = await action('apiDeleteTask', [created.id]);
    assert.equal(del.body.ok, true);
    assert.equal((await action('apiListTasks')).body.data.tasks.length, 0);

    await action('apiRestoreTask', [del.body.data]);
    const after = await action('apiListTasks');
    assert.equal(after.body.data.tasks.length, 1);
    assert.equal(after.body.data.tasks[0].id, created.id);

    // History still points at it.
    assert.equal((await action('apiGetHistory', [created.id])).body.data.length, 2);
  });

  await t.test('restoring twice does not duplicate', async () => {
    const del = await action('apiDeleteTask', [created.id]);
    await action('apiRestoreTask', [del.body.data]);
    await action('apiRestoreTask', [del.body.data]);
    assert.equal((await action('apiListTasks')).body.data.tasks.length, 1);
  });
});

// ---------------------------------------------------------------------------
test('validation', async t => {
  await reset();

  const cases = [
    [{ title: '   ' }, /A task needs a title/],
    [{ title: 'x', deadline: 'whenever' }, /is not a date I understand/],
    [{ title: 'x', status: 'banana' }, /Status must be one of/],
    [{ title: 'x', subs: 'nope' }, /Sub-items must be a list/]
  ];

  for (const [payload, pattern] of cases) {
    await t.test(`rejects ${JSON.stringify(payload)}`, async () => {
      const res = await action('apiCreateTask', [payload]);
      assert.equal(res.body.ok, false);
      assert.match(res.body.error, pattern);
    });
  }

  await t.test('nothing was written by the failed creates', async () => {
    assert.equal((await action('apiListTasks')).body.data.tasks.length, 0);
  });

  await t.test('a written status alias is accepted', async () => {
    const res = await action('apiCreateTask', [{ title: 'Alias', status: 'In Progress' }]);
    assert.equal(res.body.data.status, 'progress');
  });

  await t.test('editing a task that no longer exists is reported clearly', async () => {
    const res = await action('apiUpdateTask', [{ id: 'nope', title: 'x' }]);
    assert.equal(res.body.ok, false);
    assert.match(res.body.error, /no longer exists/);
  });
});

// ---------------------------------------------------------------------------
test('settings', async t => {
  await reset();

  await t.test('saves valid settings', async () => {
    const res = await action('apiSaveConfig', [{ chatId: '555000111', heading: 'Task on Hold', weekdaysOnly: false }]);
    assert.equal(res.body.ok, true);
    assert.equal(res.body.data.config.chatId, '555000111');
    assert.equal(res.body.data.config.weekdaysOnly, false);
  });

  await t.test('rejects a non-numeric chat ID', async () => {
    const res = await action('apiSaveConfig', [{ chatId: 'my-chat' }]);
    assert.equal(res.body.ok, false);
    assert.match(res.body.error, /is a number/);
  });

  await t.test('rejects a bad send time', async () => {
    const res = await action('apiSaveConfig', [{ sendTime: '25:99' }]);
    assert.match(res.body.error, /not a valid 24-hour time/);
  });

  await t.test('rejects an unknown timezone', async () => {
    const res = await action('apiSaveConfig', [{ timezone: 'Mars/Olympus_Mons' }]);
    assert.match(res.body.error, /not a timezone I recognise/);
  });

  await t.test('rejected values did not stick', async () => {
    const res = await action('apiBootstrap');
    assert.equal(res.body.data.config.chatId, '555000111');
    assert.equal(res.body.data.config.sendTime, '18:00');
    assert.equal(res.body.data.config.timezone, 'Asia/Phnom_Penh');
  });

  await t.test('internal keys cannot be written from the browser', async () => {
    await action('apiSaveConfig', [{ lastSent: '1999-01-01', missedDays: ['1999-01-01'] }]);
    const res = await action('apiBootstrap');
    assert.notEqual(res.body.data.config.lastSent, '1999-01-01');
  });

  await t.test('changing the send time reports the new cron line', async () => {
    const res = await action('apiSaveConfig', [{ sendTime: '09:30' }]);
    assert.equal(res.body.data.cronExpression, '30 2 * * *');
    assert.match(res.body.data.scheduleNote, /vercel\.json/);
    await action('apiSaveConfig', [{ sendTime: '18:00' }]);
  });
});

// ---------------------------------------------------------------------------
test('report and sending', async t => {
  await reset();
  await action('apiSaveConfig', [{ chatId: '555000111' }]);

  await action('apiCreateTask', [{
    title: 'Wooden A Stand — Google Review', deadline: '2026-08-14', status: 'progress',
    note: 'PO is processing and now starting to work with supplier to make sure the QR on the wooden stand is working.'
  }]);
  await action('apiCreateTask', [{
    title: 'GIA Directory Unit', deadline: '2026-08-08', status: 'hold',
    note: 'Tomorrow will go to put the mock on each unit, ensure all the mock and design is correct.',
    subs: [{ text: 'G1109 — 88 Pawnshop Co., Ltd.' }, { text: 'GIA 36F — SASC Study Abroad Service Centre' }]
  }]);
  await action('apiCreateTask', [{
    title: 'Check the Sabay logo removal on pylon', deadline: '2026-08-14', status: 'pending', note: 'On Pending.'
  }]);

  await t.test('the preview is in report order', async () => {
    const res = await action('apiPreviewReport', [{}]);
    const lines = res.body.data.text.split('\n');
    assert.match(lines[0], /^Task on Hold \| \d{1,2} \w+ \d{4}:$/);
    assert.match(res.body.data.text, /1\. Wooden A Stand — Google Review \(Deadline: 14 Aug 2026\)/);
    assert.match(res.body.data.text, /2\. GIA Directory Unit \(Deadline: 8 Aug 2026\)/);
    assert.match(res.body.data.text, /- GIA 36F — SASC Study Abroad Service Centre/);
    assert.match(res.body.data.text, /3\. Check the Sabay logo removal on pylon/);
    assert.equal(res.body.data.parts, 1);
    assert.equal(res.body.data.taskCount, 3);
  });

  await t.test('sends to Telegram as plain text', async () => {
    net.telegram.sent = [];
    const res = await action('apiSendNow', [{}]);
    assert.equal(res.body.ok, true);
    assert.equal(net.telegram.sent.length, 1);
    assert.match(net.telegram.sent[0], /^Task on Hold \|/);

    const send = net.telegram.calls.findLast(c => c.method === 'sendMessage');
    assert.equal(send.payload.parse_mode, undefined, 'must not set a parse mode');
    assert.equal(String(send.payload.chat_id), '555000111');
  });

  await t.test('a manual send does not consume the scheduled one', async () => {
    const res = await action('apiBootstrap');
    assert.equal(res.body.data.config.lastSent, '', 'manual send should leave lastSent alone');
  });

  await t.test('markAsSent makes it count as today', async () => {
    await action('apiSendNow', [{ markAsSent: true }]);
    const res = await action('apiBootstrap');
    assert.match(res.body.data.config.lastSent, /^\d{4}-\d{2}-\d{2}$/);
    // Put it back for the scheduling tests below.
    await reset();
  });
});

// ---------------------------------------------------------------------------
test('the scheduled send', async t => {
  await reset();
  await action('apiSaveConfig', [{ chatId: '555000111', weekdaysOnly: false }]);
  await action('apiCreateTask', [{ title: 'Something to report', status: 'hold', note: 'In progress.' }]);

  const cronCall = () => call(cron, { method: 'POST', headers: { authorization: `Bearer ${TEST_ENV.CRON_SECRET}` } });

  await t.test('rejects an unauthenticated cron call', async () => {
    const res = await call(cron, { method: 'POST' });
    assert.equal(res.status, 401);
    assert.equal(net.telegram.sent.length, 0);
  });

  await t.test('rejects a wrong secret', async () => {
    const res = await call(cron, { method: 'POST', headers: { authorization: 'Bearer nope' } });
    assert.equal(res.status, 401);
  });

  await t.test('sends when Vercel calls it', async () => {
    net.telegram.sent = [];
    const res = await cronCall();
    assert.equal(res.status, 200);
    assert.equal(res.body.data.sent, true);
    assert.equal(net.telegram.sent.length, 1);
  });

  await t.test('a second call the same day sends nothing', async () => {
    const res = await cronCall();
    assert.equal(res.body.data.sent, false);
    assert.equal(res.body.data.reason, 'already-sent');
    assert.equal(net.telegram.sent.length, 1, 'still exactly one message');
  });

  await t.test('a decision not to send is still a 200', async () => {
    const res = await cronCall();
    assert.equal(res.status, 200, 'a non-200 would show as a failed cron run every weekend');
  });
});

// ---------------------------------------------------------------------------
test('failure handling', async t => {
  await reset();
  await action('apiSaveConfig', [{ chatId: '555000111', weekdaysOnly: false }]);
  await action('apiCreateTask', [{ title: 'Report me', status: 'hold', note: 'Waiting.' }]);

  const cronCall = () => call(cron, { method: 'POST', headers: { authorization: `Bearer ${TEST_ENV.CRON_SECRET}` } });

  await t.test('recovers from two transient failures', async () => {
    net.telegram.sent = [];
    net.telegram.failNext = 2;
    const res = await cronCall();
    assert.equal(res.body.data.sent, true);
    assert.equal(net.telegram.sent.length, 1);
  });

  await t.test('a permanent failure does not mark the day as sent', async () => {
    await reset();
    await action('apiSaveConfig', [{ chatId: '555000111', weekdaysOnly: false }]);
    await action('apiCreateTask', [{ title: 'Report me', status: 'hold', note: 'Waiting.' }]);

    net.telegram.failWith = { code: 400, body: { ok: false, description: 'Bad Request: chat not found' } };
    const res = await cronCall();

    assert.equal(res.body.ok, false);
    assert.match(res.body.error, /chat not found/);

    net.telegram.failWith = null;
    const boot = await action('apiBootstrap');
    assert.equal(boot.body.data.config.lastSent, '', 'lastSent must not be written after a failure');
  });

  await t.test('the failure is in the log, without the token', async () => {
    const res = await action('apiGetLog', [10]);
    const entries = res.body.data;
    assert.ok(entries.some(e => e.outcome === 'failed'), 'expected a failed entry');
    for (const entry of entries) {
      assert.ok(!entry.detail.includes('AAtest_token'), 'the bot token must never reach the log');
    }
  });

  await t.test('a retry the same day just delivers the report', async () => {
    net.telegram.sent = [];
    const res = await cronCall();
    assert.equal(res.body.data.sent, true);

    // Only the report: it would be nonsense to also announce that today's
    // report failed, in the message that is today's report.
    assert.equal(net.telegram.sent.length, 1);
    assert.match(net.telegram.sent[0], /^Task on Hold \|/);

    const boot = await action('apiBootstrap');
    assert.match(boot.body.data.config.lastSent, /^\d{4}-\d{2}-\d{2}$/);
  });

  await t.test('an earlier missed day is named on the next successful run', async () => {
    // Seed a miss from a previous day, which is otherwise only reachable by
    // waiting overnight. missedDays is internal, so this writes it directly.
    const doc = JSON.parse(net.redis.get('dwt:doc'));
    doc.config.lastSent = '';
    doc.config.missedDays = ['2026-08-11', '2026-08-12'];
    net.redis.set('dwt:doc', JSON.stringify(doc));

    net.telegram.sent = [];
    const res = await cronCall();
    assert.equal(res.body.data.sent, true);

    // The report first, then a plain notice naming the days that were lost.
    assert.equal(net.telegram.sent.length, 2);
    assert.match(net.telegram.sent[0], /^Task on Hold \|/);
    assert.match(net.telegram.sent[1], /did not go out on 11 August 2026, 12 August 2026/);
    assert.match(net.telegram.sent[1], /Nothing was lost/);

    const boot = await action('apiBootstrap');
    assert.equal(boot.body.data.config.missedDays ?? undefined, undefined, 'missedDays is internal and not sent to the browser');

    // And it is cleared, so the notice is not repeated tomorrow.
    const after = JSON.parse(net.redis.get('dwt:doc'));
    assert.deepEqual(after.config.missedDays, []);
  });

  await t.test('no chat ID is reported rather than crashing', async () => {
    await reset();
    await action('apiSaveConfig', [{ weekdaysOnly: false }]);
    await action('apiCreateTask', [{ title: 'Orphan', status: 'hold' }]);

    const res = await cronCall();
    assert.equal(res.body.data.sent, false);
    assert.equal(res.body.data.reason, 'no-chat-id');
  });
});

// ---------------------------------------------------------------------------
test('the bot never leaks and never obeys strangers', async t => {
  await reset();
  await action('apiSaveConfig', [{ chatId: '555000111' }]);
  await action('apiCreateTask', [{ title: 'Pylon repaint', status: 'hold', note: 'Waiting on quote.' }]);

  const post = (text, { secret = TEST_ENV.TG_WEBHOOK_SECRET, chatId = '555000111' } = {}) => {
    net.telegram.sent = [];
    return call(telegram, {
      method: 'POST',
      headers: { 'x-telegram-bot-api-secret-token': secret },
      body: { message: { chat: { id: chatId }, text } }
    });
  };

  await t.test('ignores a request with no secret', async () => {
    await post('/help', { secret: '' });
    assert.equal(net.telegram.sent.length, 0);
  });

  await t.test('ignores a wrong secret', async () => {
    await post('/help', { secret: 'wrong-secret-value' });
    assert.equal(net.telegram.sent.length, 0);
  });

  await t.test('ignores a stranger with the right secret', async () => {
    await post('/help', { chatId: '999888777' });
    assert.equal(net.telegram.sent.length, 0);
  });

  await t.test('always answers Telegram with a 200', async () => {
    const res = await post('/help', { secret: 'wrong' });
    assert.equal(res.status, 200, 'anything else makes Telegram retry in a loop');
  });

  await t.test('/help replies to me', async () => {
    await post('/help');
    assert.match(net.telegram.sent[0], /^Daily Work Tracker commands:/);
  });

  await t.test('/list numbers the open tasks', async () => {
    await post('/list');
    assert.match(net.telegram.sent[0], /^1\. Pylon repaint/);
  });

  await t.test('/add creates a task with a parsed deadline', async () => {
    await post('/add Fix the lift sign | 25 Aug 2026');
    assert.match(net.telegram.sent[0], /^Added: Fix the lift sign/);

    const tasks = (await action('apiListTasks')).body.data.tasks;
    assert.equal(tasks.find(t2 => t2.title === 'Fix the lift sign').deadline, '2026-08-25');
  });

  await t.test('/add keeps a non-date after the pipe in the title', async () => {
    await post('/add Sign A | with a note');
    const tasks = (await action('apiListTasks')).body.data.tasks;
    assert.ok(tasks.some(t2 => t2.title === 'Sign A | with a note'));
  });

  await t.test('/done completes the numbered task', async () => {
    await post('/list');
    const listed = net.telegram.sent[0];
    const firstTitle = listed.split('\n')[0].replace(/^1\. /, '').replace(/ \(.*$/, '').replace(/ \[.*$/, '');

    await post('/done 1');
    assert.match(net.telegram.sent[0], /^Marked done: /);

    const tasks = (await action('apiListTasks')).body.data.tasks;
    assert.equal(tasks.find(t2 => t2.title === firstTitle).status, 'done');
  });

  await t.test('/note replaces the status note and records history', async () => {
    await post('/list');
    await post('/note 1 Waiting on the supplier');
    assert.match(net.telegram.sent[0], /Status: Waiting on the supplier/);
  });

  await t.test('an out-of-range number is handled', async () => {
    await post('/done 999');
    assert.match(net.telegram.sent[0], /There is no task number 999/);
  });

  await t.test('an unknown command is handled', async () => {
    await post('/wibble');
    assert.match(net.telegram.sent[0], /I do not know \/wibble/);
  });

  await t.test('plain text points at /help', async () => {
    await post('hello there');
    assert.equal(net.telegram.sent[0], 'Send /help to see what I can do.');
  });

  await t.test('/status does not print the bot token', async () => {
    await post('/status');
    assert.ok(!net.telegram.sent[0].includes('AAtest_token'));
    assert.match(net.telegram.sent[0], /Bot token:\s+set/);
  });

  await t.test('turning the webhook off silences it', async () => {
    await action('apiSaveConfig', [{ webhookEnabled: false }]);
    await post('/help');
    assert.equal(net.telegram.sent.length, 0);
    await action('apiSaveConfig', [{ webhookEnabled: true }]);
  });
});

// ---------------------------------------------------------------------------
test('import and export', async t => {
  await reset();

  const backup = JSON.stringify([
    {
      id: 'old1', title: 'Lift background panel', deadline: '20 Aug 2026', status: 'In Progress',
      note: 'Artwork approved.', subs: ['Level 3', 'Level 7'],
      updates: [{ date: '2026-08-01', oldNote: '', newNote: 'Waiting on artwork.' }]
    },
    { id: 'old2', title: 'Pylon sign repaint', deadline: '2026-09-01', status: 'pending', note: '', subs: [], updates: [] },
    { title: 'No id task', deadline: 'bad-date', status: 'hold', note: 'x' },
    { title: '   ' }
  ]);

  await t.test('imports, reporting what it could not read', async () => {
    const res = await action('apiImportJson', [backup, 'merge']);
    assert.equal(res.body.ok, true);
    assert.equal(res.body.data.imported, 3);
    assert.equal(res.body.data.skipped, 1);
    assert.equal(res.body.data.problems.length, 2);
    assert.ok(res.body.data.problems.some(p => /could not read the deadline/.test(p)));
    assert.ok(res.body.data.problems.some(p => /no title, skipped/.test(p)));
  });

  await t.test('normalises what came in', async () => {
    const tasks = (await action('apiListTasks')).body.data.tasks;
    const imported = tasks.find(t2 => t2.id === 'old1');
    assert.equal(imported.status, 'progress', 'written status should be normalised');
    assert.equal(imported.deadline, '2026-08-20', 'written date should be parsed');
    assert.equal(imported.subs.length, 2, 'string sub-items should become objects');
  });

  await t.test('carries history across', async () => {
    const res = await action('apiGetHistory', ['old1']);
    assert.equal(res.body.data.length, 1);
    assert.equal(res.body.data[0].newNote, 'Waiting on artwork.');
  });

  await t.test('re-importing the same file does not duplicate', async () => {
    const before = (await action('apiListTasks')).body.data.tasks.length;
    const res = await action('apiImportJson', [backup, 'merge']);
    assert.equal(res.body.data.imported, 1, 'only the row without an id is new');
    assert.equal((await action('apiListTasks')).body.data.tasks.length, before + 1);
  });

  await t.test('rejects invalid JSON clearly', async () => {
    const res = await action('apiImportJson', ['{not json', 'merge']);
    assert.equal(res.body.ok, false);
    assert.match(res.body.error, /not valid JSON/);
  });

  await t.test('exports in a shape the importer accepts', async () => {
    const res = await action('apiExportJson');
    const parsed = JSON.parse(res.body.data);
    assert.ok(Array.isArray(parsed));
    assert.ok(parsed.find(t2 => t2.id === 'old1').updates.length >= 1);
  });
});

// ---------------------------------------------------------------------------
test('secrets never reach the browser', async t => {
  await reset();
  await action('apiSaveConfig', [{ chatId: '555000111' }]);

  await t.test('the bootstrap payload contains no secrets', async () => {
    const res = await action('apiBootstrap');
    const serialised = JSON.stringify(res.body);

    assert.ok(!serialised.includes(TEST_ENV.TG_BOT_TOKEN), 'bot token leaked');
    assert.ok(!serialised.includes('AAtest_token'), 'bot token leaked');
    assert.ok(!serialised.includes(TEST_ENV.TG_WEBHOOK_SECRET), 'webhook secret leaked');
    assert.ok(!serialised.includes(TEST_ENV.APP_PASSWORD), 'app password leaked');
    assert.ok(!serialised.includes(TEST_ENV.CRON_SECRET), 'cron secret leaked');
    assert.ok(!serialised.includes(TEST_ENV.KV_REST_API_TOKEN), 'database token leaked');

    // It should still say whether things are configured.
    assert.equal(res.body.data.health.hasToken, true);
    assert.equal(res.body.data.health.hasChatId, true);
  });

  await t.test('the status action reports presence, not values', async () => {
    const res = await action('apiStatus');
    const serialised = JSON.stringify(res.body);
    assert.ok(!serialised.includes('AAtest_token'));
    assert.equal(res.body.data.hasCronSecret, true);
    assert.equal(res.body.data.hasWebhookSecret, true);
  });
});
