/**
 * tools/verify-scheduler.js — exercises the real scheduling decision table from
 * Scheduler.gs against a timezone-accurate clock, so the 18:00 Asia/Phnom_Penh
 * behaviour is proven rather than assumed.
 *
 *   node tools/verify-scheduler.js
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const SRC = path.join(__dirname, '..', 'src');

/** A faithful stand-in for Utilities.formatDate, including timezone handling. */
function formatDate(date, tz, pattern) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: tz,
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
    hourCycle: 'h23'
  }).formatToParts(new Date(date));
  const g = type => parts.find(p => p.type === type).value;

  return pattern
    .replace('yyyy', g('year'))
    .replace('MM', g('month'))
    .replace('dd', g('day'))
    .replace('HH', g('hour'))
    .replace('mm', g('minute'))
    .replace('ss', g('second'))
    .replace(/(^|[^H])H(?!H)/, (m, p) => p + String(Number(g('hour'))));
}

const sandbox = {
  console,
  Utilities: { formatDate, sleep() {} },
  PropertiesService: { getScriptProperties: () => ({ getProperty: () => null, setProperty: () => {} }) }
};
vm.createContext(sandbox);

for (const file of ['Constants.gs', 'Util.gs', 'Report.gs', 'Scheduler.gs']) {
  vm.runInContext(fs.readFileSync(path.join(SRC, file), 'utf8'), sandbox, { filename: file });
}

let failures = 0;
function check(name, actual, expected) {
  if (String(actual) === String(expected)) {
    console.log(`  PASS  ${name}`);
  } else {
    failures++;
    console.log(`  FAIL  ${name}\n        expected: ${expected}\n        actual:   ${actual}`);
  }
}

const base = {
  enabled: 'TRUE',
  weekdaysOnly: 'TRUE',
  timezone: 'Asia/Phnom_Penh',
  sendTime: '18:00',
  lastSent: '',
  catchUpHours: '4'
};
const cfg = over => Object.assign({}, base, over);

// Asia/Phnom_Penh is UTC+7 all year (no daylight saving).
// Friday 14 August 2026: 18:30 local == 11:30 UTC.
const FRI_1730 = new Date('2026-08-14T10:30:00Z');
const FRI_1801 = new Date('2026-08-14T11:01:00Z');
const FRI_1859 = new Date('2026-08-14T11:59:00Z');
const FRI_2030 = new Date('2026-08-14T13:30:00Z');
const FRI_2330 = new Date('2026-08-14T16:30:00Z');
const SAT_1830 = new Date('2026-08-15T11:30:00Z');
const SUN_1830 = new Date('2026-08-16T11:30:00Z');
const MON_1830 = new Date('2026-08-17T11:30:00Z');

console.log('\n=== Timezone sanity ===');
check('18:30 UTC+7 is hour 18 locally', formatDate(FRI_1801, 'Asia/Phnom_Penh', 'H'), '18');
check('local date rolls correctly at 23:30', formatDate(FRI_2330, 'Asia/Phnom_Penh', 'yyyy-MM-dd'), '2026-08-14');
check('07:00 UTC+7 next day is a new local date',
  formatDate(new Date('2026-08-14T17:30:00Z'), 'Asia/Phnom_Penh', 'yyyy-MM-dd'), '2026-08-15');

console.log('\n=== Daily trigger window ===');
check('17:30 is too early', sandbox.shouldSendNow_(cfg(), FRI_1730, 'daily-trigger').reason, 'too-early');
check('18:01 sends', sandbox.shouldSendNow_(cfg(), FRI_1801, 'daily-trigger').reason, 'due');
check('18:59 still sends (random minute in the hour)',
  sandbox.shouldSendNow_(cfg(), FRI_1859, 'daily-trigger').reason, 'due');

console.log('\n=== Idempotency — the guard against duplicates ===');
check('already sent today, daily trigger does nothing',
  sandbox.shouldSendNow_(cfg({ lastSent: '2026-08-14' }), FRI_1801, 'daily-trigger').reason, 'already-sent');
check('already sent today, hourly retry does nothing either',
  sandbox.shouldSendNow_(cfg({ lastSent: '2026-08-14' }), FRI_2030, 'hourly-catchup').reason, 'already-sent');
check('yesterday\'s lastSent does not block today',
  sandbox.shouldSendNow_(cfg({ lastSent: '2026-08-13' }), FRI_1801, 'daily-trigger').reason, 'due');
check('a lastSent from a different timezone day still blocks correctly',
  sandbox.shouldSendNow_(cfg({ lastSent: '2026-08-14' }), FRI_2330, 'daily-trigger').reason, 'already-sent');

console.log('\n=== Weekends ===');
check('Saturday is skipped', sandbox.shouldSendNow_(cfg(), SAT_1830, 'daily-trigger').reason, 'weekend');
check('Sunday is skipped', sandbox.shouldSendNow_(cfg(), SUN_1830, 'daily-trigger').reason, 'weekend');
check('Monday sends', sandbox.shouldSendNow_(cfg(), MON_1830, 'daily-trigger').reason, 'due');
check('weekdaysOnly FALSE sends on Saturday',
  sandbox.shouldSendNow_(cfg({ weekdaysOnly: 'FALSE' }), SAT_1830, 'daily-trigger').reason, 'due');

console.log('\n=== Enabled switch ===');
check('enabled FALSE stops everything',
  sandbox.shouldSendNow_(cfg({ enabled: 'FALSE' }), FRI_1801, 'daily-trigger').reason, 'disabled');
check('enabled FALSE outranks every other gate',
  sandbox.shouldSendNow_(cfg({ enabled: 'FALSE', weekdaysOnly: 'FALSE' }), SAT_1830, 'hourly-catchup').reason, 'disabled');

console.log('\n=== Hourly catch-up window ===');
check('20:30 is inside the 4 hour window and retries',
  sandbox.shouldSendNow_(cfg(), FRI_2030, 'hourly-catchup').reason, 'due');
check('23:30 is outside the window and stays quiet',
  sandbox.shouldSendNow_(cfg(), FRI_2330, 'hourly-catchup').reason, 'catch-up-window-closed');
check('the daily trigger has no upper bound (self-corrects a changed send time)',
  sandbox.shouldSendNow_(cfg(), FRI_2330, 'daily-trigger').reason, 'due');
check('a 1 hour window closes at 19:00',
  sandbox.shouldSendNow_(cfg({ catchUpHours: '1' }), FRI_2030, 'hourly-catchup').reason, 'catch-up-window-closed');

console.log('\n=== A changed send time is respected before the triggers are rebuilt ===');
check('sendTime 09:00 means the 18:xx daily trigger still sends (late, not never)',
  sandbox.shouldSendNow_(cfg({ sendTime: '09:00' }), FRI_1801, 'daily-trigger').reason, 'due');
check('sendTime 21:00 makes an 18:xx firing too early, as it should be',
  sandbox.shouldSendNow_(cfg({ sendTime: '21:00' }), FRI_1801, 'daily-trigger').reason, 'too-early');

console.log('\n=== Missed-day bookkeeping ===');
check('parses a stored list', sandbox.parseMissedDays_('2026-08-12,2026-08-13').join('|'), '2026-08-12|2026-08-13');
check('ignores junk entries', sandbox.parseMissedDays_('2026-08-12, ,rubbish').join('|'), '2026-08-12');
check('an empty value gives an empty list', sandbox.parseMissedDays_('').length, 0);

console.log(`\n${failures === 0 ? 'ALL CHECKS PASSED' : failures + ' CHECK(S) FAILED'}\n`);
process.exit(failures === 0 ? 0 : 1);
