/**
 * Util.gs — small pure helpers. Nothing here touches the Sheet or the network,
 * which is what makes the report format testable (see Tests.gs).
 *
 * Dates are handled as plain 'yyyy-MM-dd' strings everywhere inside the app.
 * That is deliberate: a JavaScript Date carries a time and a timezone, and the
 * combination silently shifts a deadline by a day when the script timezone and
 * the sheet timezone disagree. A string cannot drift.
 */

var MONTHS_LONG = ['January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'];
var MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Short, collision-resistant id. Generated server-side only. */
function uid_(prefix) {
  var rand = Math.floor(Math.random() * 1679616).toString(36);
  while (rand.length < 4) rand = '0' + rand;
  return (prefix || 't') + Date.now().toString(36) + rand;
}

/** Today in a given timezone, as 'yyyy-MM-dd'. */
function isoDate_(date, tz) {
  return Utilities.formatDate(date || new Date(), tz || DEFAULT_CONFIG.timezone, 'yyyy-MM-dd');
}

/** Full timestamp used for created/updated and the Log tab. */
function isoStamp_(date, tz) {
  return Utilities.formatDate(date || new Date(), tz || DEFAULT_CONFIG.timezone, "yyyy-MM-dd HH:mm:ss");
}

/** True when the string is a real calendar date in 'yyyy-MM-dd' form. */
function isIsoDate_(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  var p = s.split('-');
  var y = Number(p[0]), m = Number(p[1]), d = Number(p[2]);
  if (m < 1 || m > 12 || d < 1) return false;
  return d <= daysInMonth_(y, m);
}

function daysInMonth_(year, month) {
  return [31, isLeapYear_(year) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
}

function isLeapYear_(y) {
  return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
}

/**
 * Accepts whatever the sheet hands back for a date cell and returns
 * 'yyyy-MM-dd' or ''. Cells are formatted as plain text so they normally come
 * back as strings, but a hand-typed cell can arrive as a Date — handle both.
 */
function normalizeDateCell_(value, tz) {
  if (value === null || value === undefined || value === '') return '';
  if (Object.prototype.toString.call(value) === '[object Date]') {
    if (isNaN(value.getTime())) return '';
    return isoDate_(value, tz);
  }
  return parseDateInput_(String(value), tz);
}

/**
 * Parses the date forms a human might type: 2026-08-14, 14/08/2026, 14-08-2026,
 * 14 Aug 2026, today, tomorrow. Returns 'yyyy-MM-dd' or '' if unparseable.
 */
function parseDateInput_(input, tz, todayIso) {
  var s = String(input == null ? '' : input).trim();
  if (!s) return '';

  var lower = s.toLowerCase();
  var base = todayIso || isoDate_(new Date(), tz);
  if (lower === 'today') return base;
  if (lower === 'tomorrow') return addDaysIso_(base, 1);
  if (lower === 'yesterday') return addDaysIso_(base, -1);

  if (isIsoDate_(s)) return s;

  // 14/08/2026 or 14-08-2026 (day first — matches local convention)
  var m = s.match(/^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{4})$/);
  if (m) return buildIso_(Number(m[3]), Number(m[2]), Number(m[1]));

  // 2026/08/14
  m = s.match(/^(\d{4})[\/\-.](\d{1,2})[\/\-.](\d{1,2})$/);
  if (m) return buildIso_(Number(m[1]), Number(m[2]), Number(m[3]));

  // 14 Aug 2026 / 14 August 2026
  m = s.match(/^(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})$/);
  if (m) {
    var month = monthFromName_(m[2]);
    if (month) return buildIso_(Number(m[3]), month, Number(m[1]));
  }

  // Aug 14 2026 / August 14, 2026
  m = s.match(/^([A-Za-z]+)\s+(\d{1,2}),?\s+(\d{4})$/);
  if (m) {
    var month2 = monthFromName_(m[1]);
    if (month2) return buildIso_(Number(m[3]), month2, Number(m[2]));
  }

  return '';
}

function monthFromName_(name) {
  var n = String(name).toLowerCase().slice(0, 3);
  for (var i = 0; i < MONTHS_SHORT.length; i++) {
    if (MONTHS_SHORT[i].toLowerCase() === n) return i + 1;
  }
  return 0;
}

function buildIso_(y, m, d) {
  var iso = pad4_(y) + '-' + pad2_(m) + '-' + pad2_(d);
  return isIsoDate_(iso) ? iso : '';
}

function pad2_(n) { return (n < 10 ? '0' : '') + n; }
function pad4_(n) { return ('000' + n).slice(-4); }

/** '2026-08-08' -> '8 August 2026' (the heading date form). */
function formatLongDate_(iso) {
  if (!isIsoDate_(iso)) return String(iso || '');
  var p = iso.split('-');
  return Number(p[2]) + ' ' + MONTHS_LONG[Number(p[1]) - 1] + ' ' + Number(p[0]);
}

/** '2026-08-14' -> '14 Aug 2026' (the deadline form). */
function formatShortDate_(iso) {
  if (!isIsoDate_(iso)) return String(iso || '');
  var p = iso.split('-');
  return Number(p[2]) + ' ' + MONTHS_SHORT[Number(p[1]) - 1] + ' ' + Number(p[0]);
}

/** Whole days between two ISO dates. Positive when b is after a. */
function daysBetweenIso_(a, b) {
  return Math.round((isoToEpochDay_(b) - isoToEpochDay_(a)));
}

/** Days since 1970-01-01 for an ISO date. Pure integer maths, no timezones. */
function isoToEpochDay_(iso) {
  var p = String(iso).split('-');
  return Math.floor(Date.UTC(Number(p[0]), Number(p[1]) - 1, Number(p[2])) / 86400000);
}

function epochDayToIso_(day) {
  var d = new Date(day * 86400000);
  return pad4_(d.getUTCFullYear()) + '-' + pad2_(d.getUTCMonth() + 1) + '-' + pad2_(d.getUTCDate());
}

function addDaysIso_(iso, days) {
  if (!isIsoDate_(iso)) return '';
  return epochDayToIso_(isoToEpochDay_(iso) + days);
}

/** 0 = Sunday .. 6 = Saturday. 1970-01-01 was a Thursday (day 4). */
function dayOfWeekIso_(iso) {
  var d = (isoToEpochDay_(iso) + 4) % 7;
  return d < 0 ? d + 7 : d;
}

function isWeekendIso_(iso) {
  var d = dayOfWeekIso_(iso);
  return d === 0 || d === 6;
}

/** Sheet checkboxes come back as booleans, config values as text. Accept both. */
function truthy_(v) {
  if (v === true) return true;
  if (v === false || v === null || v === undefined) return false;
  var s = String(v).trim().toLowerCase();
  return s === 'true' || s === 'yes' || s === '1' || s === 'on';
}

function boolText_(v) { return truthy_(v) ? 'TRUE' : 'FALSE'; }

/** '18:00' -> 18. Throws on nonsense so setupTriggers fails loudly, not silently. */
function parseHour_(sendTime) {
  var m = String(sendTime == null ? '' : sendTime).trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m) throw new Error('sendTime must look like "18:00" — got "' + sendTime + '".');
  var h = Number(m[1]), min = Number(m[2]);
  if (h < 0 || h > 23 || min < 0 || min > 59) throw new Error('sendTime "' + sendTime + '" is not a valid 24-hour time.');
  return h;
}

/** Trim and hard-cap a string field. */
function clean_(value, maxLen) {
  var s = String(value == null ? '' : value).trim();
  return maxLen && s.length > maxLen ? s.slice(0, maxLen) : s;
}

/** Strip control characters that would corrupt a sheet cell or a Telegram send. */
function stripControl_(s) {
  // Keep tab (9) and newline (10); drop the other C0 control codes and DEL (127).
  // Written as character codes rather than escapes so the source stays plain ASCII.
  var str = String(s == null ? '' : s);
  var out = '';
  for (var i = 0; i < str.length; i++) {
    var c = str.charCodeAt(i);
    if (c === 9 || c === 10 || (c >= 32 && c !== 127)) out += str.charAt(i);
  }
  return out;
}

function safeJsonParse_(text, fallback) {
  try {
    var v = JSON.parse(text);
    return v === null || v === undefined ? fallback : v;
  } catch (e) {
    return fallback;
  }
}
