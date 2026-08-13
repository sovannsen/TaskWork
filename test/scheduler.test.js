/**
 * The send decision table, and the UTC cron arithmetic.
 *
 * Getting the timezone wrong is the easiest way to break this whole build, so
 * the times below are written as UTC instants and asserted against
 * Asia/Phnom_Penh (UTC+7 all year, no daylight saving).
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import { cronExpressionFor, shouldSendNow, timeZoneOffsetMinutes } from '../lib/scheduler.js';

const base = {
  enabled: true,
  weekdaysOnly: true,
  timezone: 'Asia/Phnom_Penh',
  sendTime: '18:00',
  lastSent: '',
  catchUpHours: 4
};
const cfg = over => ({ ...base, ...over });

// Friday 14 August 2026 in Phnom Penh
const FRI_1000 = new Date('2026-08-14T03:00:00Z');
const FRI_1730 = new Date('2026-08-14T10:30:00Z');
const FRI_1801 = new Date('2026-08-14T11:01:00Z');
const FRI_2030 = new Date('2026-08-14T13:30:00Z');
const FRI_2330 = new Date('2026-08-14T16:30:00Z');
const SAT_1830 = new Date('2026-08-15T11:30:00Z');
const SUN_1830 = new Date('2026-08-16T11:30:00Z');
const MON_1830 = new Date('2026-08-17T11:30:00Z');

test('the cron source sends whenever Vercel calls it', () => {
  // Vercel owns the schedule, so /api/cron must not second-guess the hour —
  // otherwise a mismatch with vercel.json means no report at all.
  assert.equal(shouldSendNow(cfg(), FRI_1801, 'cron').reason, 'due');
  assert.equal(shouldSendNow(cfg(), FRI_1000, 'cron').reason, 'due');
  assert.equal(shouldSendNow(cfg(), FRI_2330, 'cron').reason, 'due');
});

test('idempotency: never twice on the same day', () => {
  assert.equal(shouldSendNow(cfg({ lastSent: '2026-08-14' }), FRI_1801, 'cron').reason, 'already-sent');
  assert.equal(shouldSendNow(cfg({ lastSent: '2026-08-14' }), FRI_2030, 'catchup').reason, 'already-sent');
  assert.equal(shouldSendNow(cfg({ lastSent: '2026-08-14' }), FRI_2330, 'cron').reason, 'already-sent');
  // Yesterday's value must not block today.
  assert.equal(shouldSendNow(cfg({ lastSent: '2026-08-13' }), FRI_1801, 'cron').reason, 'due');
});

test('weekends are skipped when weekdaysOnly is on', () => {
  assert.equal(shouldSendNow(cfg(), SAT_1830, 'cron').reason, 'weekend');
  assert.equal(shouldSendNow(cfg(), SUN_1830, 'cron').reason, 'weekend');
  assert.equal(shouldSendNow(cfg(), MON_1830, 'cron').reason, 'due');
  assert.equal(shouldSendNow(cfg({ weekdaysOnly: false }), SAT_1830, 'cron').reason, 'due');
});

test('the enabled switch outranks everything', () => {
  assert.equal(shouldSendNow(cfg({ enabled: false }), FRI_1801, 'cron').reason, 'disabled');
  assert.equal(shouldSendNow(cfg({ enabled: false, weekdaysOnly: false }), SAT_1830, 'catchup').reason, 'disabled');
});

test('the opportunistic catch-up is bounded to its window', () => {
  assert.equal(shouldSendNow(cfg(), FRI_1730, 'catchup').reason, 'too-early');
  assert.equal(shouldSendNow(cfg(), FRI_1801, 'catchup').reason, 'due');
  assert.equal(shouldSendNow(cfg(), FRI_2030, 'catchup').reason, 'due');
  assert.equal(shouldSendNow(cfg(), FRI_2330, 'catchup').reason, 'catch-up-window-closed');
  assert.equal(shouldSendNow(cfg({ catchUpHours: 1 }), FRI_2030, 'catchup').reason, 'catch-up-window-closed');
});

test('a manual send ignores every gate', () => {
  assert.equal(shouldSendNow(cfg({ enabled: false }), SAT_1830, 'manual').send, true);
  assert.equal(shouldSendNow(cfg({ lastSent: '2026-08-14' }), FRI_1801, 'manual').send, true);
});

test('timezone offsets', () => {
  assert.equal(timeZoneOffsetMinutes('Asia/Phnom_Penh', FRI_1801), 420);
  assert.equal(timeZoneOffsetMinutes('UTC', FRI_1801), 0);
  assert.equal(timeZoneOffsetMinutes('Asia/Kolkata', FRI_1801), 330);
});

test('cron expression for a local send time', () => {
  // 18:00 in Phnom Penh is 11:00 UTC.
  assert.equal(cronExpressionFor('18:00', 'Asia/Phnom_Penh', FRI_1801).expression, '0 11 * * *');
  assert.equal(cronExpressionFor('09:30', 'Asia/Phnom_Penh', FRI_1801).expression, '30 2 * * *');
  // Crossing midnight backwards.
  assert.equal(cronExpressionFor('06:00', 'Asia/Phnom_Penh', FRI_1801).expression, '0 23 * * *');
  // A half-hour zone shifts the minute too.
  assert.equal(cronExpressionFor('18:00', 'Asia/Kolkata', FRI_1801).expression, '30 12 * * *');
  assert.equal(cronExpressionFor('18:00', 'UTC', FRI_1801).expression, '0 18 * * *');
});

test('the shipped vercel.json matches the default send time', async () => {
  const { readFileSync } = await import('node:fs');
  const config = JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url), 'utf8'));
  const cron = config.crons?.find(c => c.path === '/api/cron');

  assert.ok(cron, 'vercel.json should define a cron for /api/cron');
  assert.equal(cron.schedule, cronExpressionFor('18:00', 'Asia/Phnom_Penh').expression);
});
