/**
 * tools/build-demo.js — builds a standalone, clickable preview of the tracker.
 *
 * The preview is assembled FROM THE REAL SOURCE FILES, not a copy of them:
 * src/Index.html is used verbatim, and the actual server logic (validation,
 * the report builder, task CRUD, import) is inlined and run in the browser.
 * Only the four things a browser cannot do are swapped out:
 *
 *   Google Sheets   -> an in-memory store, saved to localStorage
 *   Telegram        -> nothing is sent; "Send now" builds the report and logs it
 *   Triggers        -> reported as installed, since there is nothing to install
 *   Script Properties -> a plain object
 *
 * Because the real code does the work, what you click in the preview behaves
 * the way the deployed app behaves.
 *
 *   node tools/build-demo.js
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const SRC = path.join(ROOT, 'src');
const OUT = path.join(ROOT, 'demo', 'index.html');

// Server files whose real behaviour we want in the preview. Telegram.gs,
// Scheduler.gs and Webhook.gs are left out — they only do things a browser
// cannot, and the few functions they export are stubbed below instead.
const INLINE = ['Constants.gs', 'Util.gs', 'Store.gs', 'Tasks.gs', 'Report.gs', 'Import.gs', 'Code.gs'];

const read = f => fs.readFileSync(path.join(SRC, f), 'utf8');

// A script tag cannot contain the literal characters that would close it.
const safe = js => js.replace(/<\/script>/gi, '<\\/script>');

// ---------------------------------------------------------------------------
// Collision check: the .gs files and the page's own script share one global
// scope here, which they never do in Apps Script (one runs on Google's servers,
// the other in the browser). A name declared in both would silently take the
// page's value and change how the server logic behaves — exactly the kind of
// drift this preview must not have. Catch it at build time.
// ---------------------------------------------------------------------------
function topLevelNames(js) {
  const names = new Set();
  // Column zero only. Both the .gs files and the page's script declare their
  // globals unindented, so anything indented is a local inside a function.
  for (const m of js.matchAll(/^(?:var|function)\s+([A-Za-z0-9_$]+)/gm)) names.add(m[1]);
  return names;
}

const html = fs.readFileSync(path.join(SRC, 'Index.html'), 'utf8');
const pageScript = html.slice(html.lastIndexOf('<script>') + '<script>'.length, html.lastIndexOf('</script>'));

const serverNames = new Set();
for (const f of INLINE) for (const n of topLevelNames(read(f))) serverNames.add(n);

// Known and handled: the page keeps its own status labels for on-screen use
// ("Pending"), while the report needs the server's ("On Pending."). Renaming
// the page's copy keeps both correct.
const RENAME = { STATUS_LABEL: 'UI_STATUS_LABEL' };

const collisions = [...topLevelNames(pageScript)].filter(n => serverNames.has(n) && !RENAME[n]);
if (collisions.length) {
  console.error('Unhandled name collisions between the page and the server code:', collisions.join(', '));
  console.error('Add each to RENAME in tools/build-demo.js, or rename it in the source.');
  process.exit(1);
}

let patchedPageScript = pageScript;
for (const [from, to] of Object.entries(RENAME)) {
  patchedPageScript = patchedPageScript.replace(new RegExp('\\b' + from + '\\b', 'g'), to);
}

// ---------------------------------------------------------------------------
// The browser-side stand-ins.
// ---------------------------------------------------------------------------
const PRELUDE = `
// ==========================================================================
// Preview shims. Everything below replaces a Google service with a local
// equivalent; the real logic is inlined after it and left untouched.
// ==========================================================================

var Utilities = {
  formatDate: function (date, tz, pattern) {
    var parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
    }).formatToParts(new Date(date));
    var g = function (t) { return parts.find(function (p) { return p.type === t; }).value; };
    return pattern
      .replace('yyyy', g('year')).replace('MM', g('month')).replace('dd', g('day'))
      .replace('HH', g('hour')).replace('mm', g('minute')).replace('ss', g('second'));
  },
  sleep: function () {},
  getUuid: function () { return 'id-' + Math.random().toString(36).slice(2); }
};

var PropertiesService = {
  getScriptProperties: function () {
    return { getProperty: function () { return null; }, setProperty: function () {} };
  }
};

// Never called in the preview, but referenced by function bodies that are.
var SpreadsheetApp = { getActive: function () { return null; }, getUi: function () { throw new Error('no ui'); } };
var HtmlService = {}, ContentService = {}, UrlFetchApp = {}, ScriptApp = {}, LockService = {};
`;

const OVERRIDES = `
// ==========================================================================
// Storage: an in-memory copy of what the Sheet would hold, kept in
// localStorage so your edits survive a reload. These four functions are the
// entire seam between the real code and the browser.
// ==========================================================================

var DEMO_KEY = 'daily-work-tracker-preview-v1';
var DEMO = null;

function demoSeed_() {
  var tz = 'Asia/Phnom_Penh';
  var today = Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd');
  var day = function (n) { return addDaysIso_(today, n); };
  var at = function (n) { return addDaysIso_(today, n) + ' 09:12:04'; };

  var config = {};
  Object.keys(DEFAULT_CONFIG).forEach(function (k) { config[k] = DEFAULT_CONFIG[k]; });
  config.chatId = '123456789';
  config.lastSent = day(-1);

  return {
    config: config,
    tasks: [
      {
        id: 'demo1', title: 'Wooden A Stand — Google Review', deadline: day(1), status: 'progress',
        note: 'PO is processing and now starting to work with supplier to make sure the QR on the wooden stand is working.',
        subs: [], created: at(-9), updated: at(-1), sortOrder: 1, archived: false
      },
      {
        id: 'demo2', title: 'GIA Directory Unit', deadline: day(-1), status: 'hold',
        note: 'Tomorrow will go to put the mock on each unit, ensure all the mock and design is correct.',
        subs: [
          { id: 's1', text: 'G1109 — 88 Pawnshop Co., Ltd.', done: true },
          { id: 's2', text: 'GIA 36F — SASC Study Abroad Service Centre', done: false },
          { id: 's3', text: 'GIA 21B — Mekong Trading Co.', done: false }
        ],
        created: at(-12), updated: at(-2), sortOrder: 2, archived: false
      },
      {
        id: 'demo3', title: 'Check the Sabay logo removal on pylon', deadline: day(1), status: 'pending',
        note: 'On Pending.', subs: [], created: at(-6), updated: at(-6), sortOrder: 3, archived: false
      },
      {
        id: 'demo4', title: 'Lift lobby background panels — L3 and L7', deadline: day(3), status: 'progress',
        note: 'Artwork approved. Printer confirmed installation for the weekend shift.',
        subs: [
          { id: 's4', text: 'Level 3 — north lift bank', done: true },
          { id: 's5', text: 'Level 7 — south lift bank', done: false }
        ],
        created: at(-4), updated: at(0), sortOrder: 4, archived: false
      },
      {
        id: 'demo5', title: 'Pylon sign repaint — supplier quotation', deadline: '', status: 'hold',
        note: 'Waiting on the second quotation before raising the PO.',
        subs: [], created: at(-15), updated: at(-3), sortOrder: 5, archived: false
      },
      {
        id: 'demo6', title: 'Level 12 tenant directory update', deadline: day(-5), status: 'done',
        note: 'Installed and signed off.', subs: [], created: at(-20), updated: at(-5), sortOrder: 6, archived: false
      }
    ],
    updates: [
      { id: 'u1', taskId: 'demo2', date: at(-12), oldNote: '', newNote: 'Received the unit list from building management.' },
      { id: 'u2', taskId: 'demo2', date: at(-7), oldNote: 'Received the unit list from building management.', newNote: 'Waiting for the supplier quotation.' },
      { id: 'u3', taskId: 'demo2', date: at(-2), oldNote: 'Waiting for the supplier quotation.', newNote: 'Tomorrow will go to put the mock on each unit, ensure all the mock and design is correct.' },
      { id: 'u4', taskId: 'demo1', date: at(-9), oldNote: '', newNote: 'PO raised, waiting for approval.' },
      { id: 'u5', taskId: 'demo1', date: at(-1), oldNote: 'PO raised, waiting for approval.', newNote: 'PO is processing and now starting to work with supplier to make sure the QR on the wooden stand is working.' },
      { id: 'u6', taskId: 'demo5', date: at(-3), oldNote: '', newNote: 'Waiting on the second quotation before raising the PO.' }
    ],
    log: [
      { timestamp: at(-4), outcome: 'success', detail: 'Sent 5 task(s) in 1 message(s) [daily-trigger].', messageCount: 1 },
      { timestamp: at(-3), outcome: 'success', detail: 'Sent 5 task(s) in 1 message(s) [daily-trigger].', messageCount: 1 },
      { timestamp: at(-2), outcome: 'failed', detail: 'Telegram sendMessage failed: Bad Gateway [daily-trigger].', messageCount: 0 },
      { timestamp: at(-2), outcome: 'success', detail: 'Sent 5 task(s) in 1 message(s) [hourly-catchup].', messageCount: 1 },
      { timestamp: at(-1), outcome: 'success', detail: 'Sent 6 task(s) in 1 message(s) [daily-trigger].', messageCount: 1 }
    ]
  };
}

function demoSave_() {
  try { localStorage.setItem(DEMO_KEY, JSON.stringify(DEMO)); } catch (e) {}
}

function demoLoad_() {
  try {
    var raw = localStorage.getItem(DEMO_KEY);
    if (raw) {
      var parsed = JSON.parse(raw);
      if (parsed && parsed.tasks && parsed.config) return parsed;
    }
  } catch (e) {}
  return demoSeed_();
}

DEMO = demoLoad_();

function demoReset_() {
  DEMO = demoSeed_();
  demoSave_();
  location.reload();
}

// --- the seam: these replace the Sheet, and nothing else changes ------------
function readTasks_() { return JSON.parse(JSON.stringify(DEMO.tasks)); }
function writeTasks_(tasks) { DEMO.tasks = JSON.parse(JSON.stringify(tasks)); demoSave_(); }

function appendUpdates_(entries) {
  if (!entries || !entries.length) return;
  entries.forEach(function (e) {
    DEMO.updates.push({ id: e.id || uid_('u'), taskId: e.taskId, date: e.date, oldNote: e.oldNote || '', newNote: e.newNote || '' });
  });
  demoSave_();
}

function readUpdatesForTask_(taskId) {
  return DEMO.updates.filter(function (u) { return String(u.taskId) === String(taskId); }).slice().reverse();
}

function getConfig_() {
  var c = {};
  Object.keys(DEMO.config).forEach(function (k) { c[k] = DEMO.config[k]; });
  c.subItemMode = String(c.subItemMode).toLowerCase() === 'open' ? 'open' : 'all';
  return c;
}

function setConfig_(patch) {
  Object.keys(patch).forEach(function (k) { DEMO.config[k] = patch[k]; });
  _configCache = null;
  demoSave_();
  return getConfig_();
}

function logEvent_(outcome, detail, count) {
  DEMO.log.push({
    timestamp: isoStamp_(new Date(), DEMO.config.timezone),
    outcome: String(outcome),
    detail: String(detail == null ? '' : detail),
    messageCount: Number(count) || 0
  });
  if (DEMO.log.length > LOG_MAX_ROWS) DEMO.log = DEMO.log.slice(-LOG_MAX_ROWS);
  demoSave_();
}

function readLog_(limit) { return DEMO.log.slice(-(Number(limit) || 10)).reverse(); }

// --- things that need Google services, reported honestly -------------------
function initSheetsIfNeeded_() {}
function getTriggerStatus_() { return { daily: true, hourly: true, count: 2 }; }
function hasTelegramToken_() { return true; }
function getWebAppUrl_() { return ''; }
function setupTriggers() { return 'Preview: the schedule would be rebuilt here.'; }

function exportAsJson() {
  var byTask = {};
  DEMO.updates.forEach(function (u) {
    if (!byTask[u.taskId]) byTask[u.taskId] = [];
    byTask[u.taskId].push({ date: u.date, oldNote: u.oldNote, newNote: u.newNote });
  });
  return JSON.stringify(DEMO.tasks.map(function (t) {
    return {
      id: t.id, title: t.title, deadline: t.deadline, status: t.status, note: t.note,
      subs: t.subs, created: t.created, updated: t.updated,
      sortOrder: t.sortOrder, archived: t.archived, updates: byTask[t.id] || []
    };
  }), null, 2);
}

/**
 * "Send now" in the preview: it builds the real report and records it, but
 * nothing leaves the page. The Send log says so in as many words, so the
 * preview never implies a message was delivered.
 */
function sendReportNow(overrides) {
  overrides = overrides || {};
  var report = composeReport_(overrides);
  var patch = { lastListIds: JSON.stringify(report.ids) };
  if (truthy_(overrides.markAsSent)) patch.lastSent = isoDate_(new Date(), DEMO.config.timezone);
  setConfig_(patch);
  logEvent_('preview', 'Preview only — nothing was sent to Telegram. The report would have been ' +
    report.taskCount + ' task(s) in ' + report.parts.length + ' message(s).', report.parts.length);
  return { sent: true, messages: report.parts.length, taskCount: report.taskCount, text: report.text };
}

// ==========================================================================
// google.script.run stand-in. Each access returns a fresh runner, so the
// page's existing withSuccessHandler / withFailureHandler chain works
// unchanged. The small delay makes the saving indicator visible, as it is
// against the real server.
// ==========================================================================
var DEMO_API = ['apiBootstrap', 'apiListTasks', 'apiCreateTask', 'apiUpdateTask', 'apiDeleteTask',
  'apiRestoreTask', 'apiGetHistory', 'apiSaveConfig', 'apiPreviewReport', 'apiSendNow',
  'apiGetLog', 'apiImportJson', 'apiExportJson'];

function demoRunner_() {
  var onSuccess = function () {};
  var onFailure = function () {};
  var runner = {
    withSuccessHandler: function (f) { onSuccess = f; return runner; },
    withFailureHandler: function (f) { onFailure = f; return runner; }
  };
  DEMO_API.forEach(function (name) {
    runner[name] = function () {
      var args = Array.prototype.slice.call(arguments);
      setTimeout(function () {
        try { onSuccess(window[name].apply(null, args)); }
        catch (err) { onFailure(err); }
      }, 180);
    };
  });
  return runner;
}

window.google = { script: { get run() { return demoRunner_(); } } };
`;

// ---------------------------------------------------------------------------
// A short note at the top of the page, using the app's own tokens so it reads
// as part of the design rather than pasted on.
// ---------------------------------------------------------------------------
const BANNER_CSS = `
  .preview-note {
    background: var(--accent-soft); border: 1px solid var(--accent);
    border-radius: var(--radius); padding: 11px 13px; margin-bottom: 12px;
    font-size: 13px; color: var(--text); box-shadow: var(--shadow);
  }
  .preview-note strong { font-weight: 650; }
  .preview-note p { margin: 0; }
  .preview-note p + p { margin-top: 6px; color: var(--muted); }
  .preview-note button {
    font: inherit; font-size: 12.5px; color: var(--accent); background: transparent;
    border: 0; padding: 0; cursor: pointer; text-decoration: underline;
  }
`;

const BANNER_HTML = `  <div class="preview-note">
    <p><strong>This is a preview.</strong> Everything works — add tasks, edit them, drag through the tabs, watch the report build itself. It runs entirely in this page.</p>
    <p>Nothing is sent to Telegram and nothing is saved to a Google Sheet; your changes live in this browser only. Follow SETUP.md to run the real thing. <button onclick="demoReset_()">Reset the example data</button></p>
  </div>
`;

// ---------------------------------------------------------------------------
// Assemble.
// ---------------------------------------------------------------------------
let out = html;

// 1. Swap the page's script for the renamed version.
out = out.slice(0, out.lastIndexOf('<script>')) + '<script>' + patchedPageScript + '</script>\n';

// 2. The server normally injects the first payload; here the page builds it.
out = out.replace(/<\?!=\s*boot\s*\?>/, 'apiBootstrap()');

// 3. Inline the shims, the real server code, and the storage seam.
const inlined = INLINE.map(f => `\n// ----- ${f} ${'-'.repeat(Math.max(0, 60 - f.length))}\n${safe(read(f))}`).join('\n');
const prelude = `<script>\n${PRELUDE}\n${inlined}\n${OVERRIDES}\n</script>\n`;
out = out.slice(0, out.lastIndexOf('<script>')) + prelude + out.slice(out.lastIndexOf('<script>'));

// 4. Title and banner.
out = `<title>Daily Work Tracker</title>\n` + out;
out = out.replace('</style>', BANNER_CSS + '</style>');
out = out.replace('  <header>', BANNER_HTML + '  <header>');

fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, out);

console.log(`Built ${path.relative(ROOT, OUT)}  (${(out.length / 1024).toFixed(0)} KB)`);
console.log(`Inlined: ${INLINE.join(', ')}`);
console.log(`Renamed to avoid collisions: ${Object.entries(RENAME).map(([a, b]) => a + ' -> ' + b).join(', ') || 'none'}`);
