/**
 * Small pure helpers: dates, ids, coercion.
 *
 * Dates are plain 'yyyy-MM-dd' strings everywhere inside the app. That is
 * deliberate: a JavaScript Date carries a time and a timezone, and the
 * combination silently shifts a deadline by a day whenever the server's
 * timezone and the user's disagree. On Vercel the server is always UTC and the
 * user is in Asia/Phnom_Penh, so this matters more here, not less.
 *
 * The only place a real timezone is consulted is "what is today, there?" —
 * everything downstream is integer arithmetic on date strings.
 */

import { DEFAULT_CONFIG, LIMITS, STATUSES } from './constants.js';

export const MONTHS_LONG = ['January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'];
export const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Short, collision-resistant id. Generated server-side only. */
export function uid(prefix = 't') {
  const rand = Math.floor(Math.random() * 1679616).toString(36).padStart(4, '0');
  return prefix + Date.now().toString(36) + rand;
}

/**
 * The calendar parts of an instant, in a named timezone. Everything below that
 * needs a timezone goes through here, so there is exactly one place where a
 * timezone can be got wrong.
 */
function partsInZone(date, timeZone) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
    hourCycle: 'h23'
  }).formatToParts(date);

  const get = type => parts.find(p => p.type === type).value;
  return {
    year: get('year'), month: get('month'), day: get('day'),
    hour: get('hour'), minute: get('minute'), second: get('second')
  };
}

/** Today's date in a timezone, as 'yyyy-MM-dd'. */
export function isoDate(date = new Date(), timeZone = DEFAULT_CONFIG.timezone) {
  const p = partsInZone(date, timeZone);
  return `${p.year}-${p.month}-${p.day}`;
}

/** Full local timestamp, used for created/updated and the log. */
export function isoStamp(date = new Date(), timeZone = DEFAULT_CONFIG.timezone) {
  const p = partsInZone(date, timeZone);
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}:${p.second}`;
}

/** Hour of the day, 0-23, in a timezone. */
export function hourInZone(date = new Date(), timeZone = DEFAULT_CONFIG.timezone) {
  return Number(partsInZone(date, timeZone).hour);
}

/** True if the string names a timezone this runtime understands. */
export function isValidTimeZone(tz) {
  if (!tz || typeof tz !== 'string') return false;
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone: tz }).format(new Date());
    return true;
  } catch {
    return false;
  }
}

/** True when the string is a real calendar date in 'yyyy-MM-dd' form. */
export function isIsoDate(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  if (m < 1 || m > 12 || d < 1) return false;
  return d <= daysInMonth(y, m);
}

export function daysInMonth(year, month) {
  return [31, isLeapYear(year) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
}

export function isLeapYear(y) {
  return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
}

/**
 * Parses the date forms a human might type: 2026-08-14, 14/08/2026,
 * 14 Aug 2026, today, tomorrow. Returns 'yyyy-MM-dd' or '' if unreadable.
 */
export function parseDateInput(input, timeZone = DEFAULT_CONFIG.timezone, todayIso = null) {
  const s = String(input ?? '').trim();
  if (!s) return '';

  const lower = s.toLowerCase();
  const base = todayIso || isoDate(new Date(), timeZone);
  if (lower === 'today') return base;
  if (lower === 'tomorrow') return addDaysIso(base, 1);
  if (lower === 'yesterday') return addDaysIso(base, -1);

  if (isIsoDate(s)) return s;

  // 14/08/2026 or 14-08-2026 — day first, matching local convention
  let m = s.match(/^(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{4})$/);
  if (m) return buildIso(Number(m[3]), Number(m[2]), Number(m[1]));

  // 2026/08/14
  m = s.match(/^(\d{4})[/\-.](\d{1,2})[/\-.](\d{1,2})$/);
  if (m) return buildIso(Number(m[1]), Number(m[2]), Number(m[3]));

  // 14 Aug 2026 / 14 August 2026
  m = s.match(/^(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})$/);
  if (m) {
    const month = monthFromName(m[2]);
    if (month) return buildIso(Number(m[3]), month, Number(m[1]));
  }

  // Aug 14 2026 / August 14, 2026
  m = s.match(/^([A-Za-z]+)\s+(\d{1,2}),?\s+(\d{4})$/);
  if (m) {
    const month = monthFromName(m[1]);
    if (month) return buildIso(Number(m[3]), month, Number(m[2]));
  }

  return '';
}

export function monthFromName(name) {
  const n = String(name).toLowerCase().slice(0, 3);
  const i = MONTHS_SHORT.findIndex(m => m.toLowerCase() === n);
  return i === -1 ? 0 : i + 1;
}

function buildIso(y, m, d) {
  const iso = `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  return isIsoDate(iso) ? iso : '';
}

/** '2026-08-08' -> '8 August 2026' (the report heading form). */
export function formatLongDate(iso) {
  if (!isIsoDate(iso)) return String(iso || '');
  const [y, m, d] = iso.split('-').map(Number);
  return `${d} ${MONTHS_LONG[m - 1]} ${y}`;
}

/** '2026-08-14' -> '14 Aug 2026' (the deadline form). */
export function formatShortDate(iso) {
  if (!isIsoDate(iso)) return String(iso || '');
  const [y, m, d] = iso.split('-').map(Number);
  return `${d} ${MONTHS_SHORT[m - 1]} ${y}`;
}

/** Days since 1970-01-01. Pure integer maths — no timezone involved. */
export function isoToEpochDay(iso) {
  const [y, m, d] = String(iso).split('-').map(Number);
  return Math.floor(Date.UTC(y, m - 1, d) / 86400000);
}

export function epochDayToIso(day) {
  const d = new Date(day * 86400000);
  return `${String(d.getUTCFullYear()).padStart(4, '0')}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
}

/** Whole days between two ISO dates. Positive when b is after a. */
export function daysBetweenIso(a, b) {
  return isoToEpochDay(b) - isoToEpochDay(a);
}

export function addDaysIso(iso, days) {
  if (!isIsoDate(iso)) return '';
  return epochDayToIso(isoToEpochDay(iso) + days);
}

/** 0 = Sunday .. 6 = Saturday. 1970-01-01 was a Thursday (day 4). */
export function dayOfWeekIso(iso) {
  const d = (isoToEpochDay(iso) + 4) % 7;
  return d < 0 ? d + 7 : d;
}

export function isWeekendIso(iso) {
  const d = dayOfWeekIso(iso);
  return d === 0 || d === 6;
}

/** Accepts the several shapes a checkbox or a stored flag can arrive in. */
export function truthy(v) {
  if (v === true) return true;
  if (v === false || v === null || v === undefined) return false;
  const s = String(v).trim().toLowerCase();
  return s === 'true' || s === 'yes' || s === '1' || s === 'on';
}

/** '18:00' -> 18. Throws on nonsense rather than silently sending at midnight. */
export function parseHour(sendTime) {
  const m = String(sendTime ?? '').trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m) throw new Error(`The send time should look like "18:00" — got "${sendTime}".`);
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h < 0 || h > 23 || min < 0 || min > 59) {
    throw new Error(`"${sendTime}" is not a valid 24-hour time.`);
  }
  return h;
}

export function normalizeSendTime(value) {
  const m = String(value ?? '').trim().match(/^(\d{1,2}):(\d{2})/);
  if (!m) return DEFAULT_CONFIG.sendTime;
  return `${String(Number(m[1])).padStart(2, '0')}:${m[2]}`;
}

/** Trim and hard-cap a string field. */
export function clean(value, maxLen) {
  const s = String(value ?? '').trim();
  return maxLen && s.length > maxLen ? s.slice(0, maxLen) : s;
}

/** Drop control characters that would corrupt storage or a Telegram send. */
export function stripControl(s) {
  let out = '';
  const str = String(s ?? '');
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    if (c === 9 || c === 10 || (c >= 32 && c !== 127)) out += str.charAt(i);
  }
  return out;
}

export function safeJsonParse(text, fallback) {
  try {
    const v = JSON.parse(text);
    return v === null || v === undefined ? fallback : v;
  } catch {
    return fallback;
  }
}

/**
 * Recognised status labels, including ones a human might type. Returns '' when
 * the value means nothing to us — callers decide whether that is an error.
 */
export function strictStatus(value) {
  const s = String(value ?? '').trim().toLowerCase();
  if (STATUSES.includes(s)) return s;

  const aliases = {
    'in progress': 'progress', inprogress: 'progress', doing: 'progress', wip: 'progress',
    'on hold': 'hold', 'hold on': 'hold', waiting: 'hold', blocked: 'hold',
    'on pending': 'pending', todo: 'pending', 'to do': 'pending', 'not started': 'pending',
    complete: 'done', completed: 'done', finished: 'done', closed: 'done'
  };
  return aliases[s] || '';
}

/** Tolerant version, for data already in storage: unknown becomes 'pending'. */
export function normalizeStatus(value) {
  return strictStatus(value) || 'pending';
}

/** Sub-items are stored as objects. Accept a few shapes defensively. */
export function normalizeSubs(value) {
  let raw = value;
  if (typeof raw === 'string') raw = safeJsonParse(raw, []);
  if (!Array.isArray(raw)) return [];

  const out = [];
  for (const item of raw) {
    if (item == null || out.length >= LIMITS.subCount) continue;

    if (typeof item === 'string') {
      if (!item.trim()) continue;
      out.push({ id: uid('s'), text: clean(item, LIMITS.subText), done: false });
      continue;
    }
    if (typeof item === 'object') {
      const text = clean(item.text ?? item.title, LIMITS.subText);
      if (!text) continue;
      out.push({
        id: String(item.id || uid('s')),
        text,
        done: truthy(item.done !== undefined ? item.done : item.completed)
      });
    }
  }
  return out;
}

/**
 * Removes anything secret-looking before it is logged or shown. Telegram tokens
 * look like 123456789:AAG… — belt and braces, since the token is never
 * deliberately put into a message anyway.
 */
export function scrubSecrets(text) {
  return String(text ?? '')
    .replace(/\d{6,12}:[A-Za-z0-9_-]{30,}/g, '<token hidden>')
    .replace(/\/bot[A-Za-z0-9_:-]+\//g, '/bot<token hidden>/');
}
