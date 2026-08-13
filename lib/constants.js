/**
 * Shared names, defaults and limits.
 *
 * Ported from the Apps Script build, where the same values are covered by the
 * report-format tests — the report output must not change just because the
 * hosting moved.
 */

export const APP_VERSION = '2.0.0-vercel';

/** Valid task statuses. Anything else is rejected by validation. */
export const STATUSES = ['progress', 'hold', 'pending', 'done'];

/** Human labels, used as the "Status:" fallback when a task has no note. */
export const STATUS_LABEL = {
  progress: 'In Progress',
  hold: 'On Hold',
  pending: 'On Pending',
  done: 'Done'
};

/** Report grouping order: In Progress -> On Hold -> Pending -> Done. */
export const STATUS_RANK = { progress: 0, hold: 1, pending: 2, done: 3 };

/** Everything the app stores, as one document. */
export const DEFAULT_CONFIG = {
  heading: 'Task on Hold',
  sendTime: '18:00',
  timezone: 'Asia/Phnom_Penh',
  weekdaysOnly: true,
  includeDone: false,
  chatId: '',
  enabled: true,
  lastSent: '',        // yyyy-MM-dd of the last CONFIRMED successful send
  missedDays: [],      // yyyy-MM-dd list of days that failed
  webhookEnabled: true,
  subItemMode: 'all',  // 'all' lists every sub-item, 'open' hides finished ones
  catchUpHours: 4,
  archiveAfterDays: 30,
  lastListIds: []      // task ids behind the numbers in the last report
};

/** Config keys the browser is allowed to write. Everything else is internal. */
export const USER_EDITABLE_CONFIG = [
  'heading', 'sendTime', 'timezone', 'weekdaysOnly', 'includeDone',
  'chatId', 'enabled', 'subItemMode', 'webhookEnabled', 'catchUpHours'
];

/** Telegram hard limit is 4096 characters. We split well below it. */
export const TELEGRAM_LIMIT = 4096;
export const SAFE_LIMIT = 3900;

/** The activity log is trimmed to this many entries. */
export const LOG_MAX_ROWS = 200;

/** Field length caps used by validation. */
export const LIMITS = {
  title: 500,
  note: 4000,
  subText: 300,
  subCount: 50,
  heading: 120,
  chatId: 40
};

/** Redis keys. */
export const KEY_DOC = 'dwt:doc';
export const KEY_LOCK = 'dwt:lock';       // short: held across a read-modify-write
export const KEY_SEND_LOCK = 'dwt:send';  // long: held across a Telegram send
