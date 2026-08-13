/**
 * Constants.gs — shared names, defaults and limits.
 *
 * Apps Script puts every .gs file in one shared global scope, so anything
 * declared here is visible from every other file. File order does not matter.
 */

var APP_VERSION = '1.0.0';

/** Sheet tab names. Change these only if you also rename the tabs by hand. */
var SHEET = {
  TASKS: 'Tasks',
  UPDATES: 'Updates',
  CONFIG: 'Config',
  LOG: 'Log'
};

/** Column headers. The order here IS the column order in the sheet. */
var TASK_HEADERS = ['id', 'title', 'deadline', 'status', 'note', 'subs', 'created', 'updated', 'sortOrder', 'archived'];
var UPDATE_HEADERS = ['id', 'taskId', 'date', 'oldNote', 'newNote'];
var CONFIG_HEADERS = ['key', 'value'];
var LOG_HEADERS = ['timestamp', 'outcome', 'detail', 'messageCount'];

/** Valid task statuses. Anything else is rejected by validation. */
var STATUSES = ['progress', 'hold', 'pending', 'done'];

/** Human labels, used as the "Status:" fallback when a task has no note. */
var STATUS_LABEL = {
  progress: 'In Progress',
  hold: 'On Hold',
  pending: 'On Pending',
  done: 'Done'
};

/** Report grouping order: In Progress -> On Hold -> Pending -> Done. */
var STATUS_RANK = { progress: 0, hold: 1, pending: 2, done: 3 };

/**
 * Config defaults. Written into the Config tab the first time the script runs.
 * Values are stored as text so the sheet stays readable and editable by hand.
 */
var DEFAULT_CONFIG = {
  heading: 'Task on Hold',
  sendTime: '18:00',
  timezone: 'Asia/Phnom_Penh',
  weekdaysOnly: 'TRUE',
  includeDone: 'FALSE',
  chatId: '',
  enabled: 'TRUE',
  lastSent: '',           // yyyy-MM-dd of the last CONFIRMED successful send
  missedDays: '',         // comma separated yyyy-MM-dd list of days that failed
  webhookEnabled: 'TRUE', // set FALSE to ignore all incoming Telegram commands
  subItemMode: 'all',     // 'all' = list every sub-item, 'open' = hide finished ones
  catchUpHours: '4',      // how many hours after sendTime the retry window stays open
  archiveAfterDays: '30',
  lastListIds: ''         // JSON array: task ids behind the numbers in the last report
};

/** Config keys the web UI is allowed to write. Everything else is internal. */
var USER_EDITABLE_CONFIG = ['heading', 'sendTime', 'timezone', 'weekdaysOnly', 'includeDone', 'chatId', 'enabled', 'subItemMode', 'webhookEnabled', 'catchUpHours'];

/** Telegram hard limit is 4096 characters. We split well below it for safety. */
var TELEGRAM_LIMIT = 4096;
var SAFE_LIMIT = 3900;

/** Log tab is trimmed to this many rows. */
var LOG_MAX_ROWS = 200;

/** Field length caps used by validation. */
var LIMITS = {
  title: 500,
  note: 4000,
  subText: 300,
  subCount: 50,
  heading: 120,
  chatId: 40
};
