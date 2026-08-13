/**
 * tools/build-vercel-ui.js — produces public/index.html from src/Index.html.
 *
 * The two builds share one user interface. Rather than maintain a second copy
 * of 1,100 lines of markup, CSS and rendering code, this swaps out only the
 * parts that genuinely differ between hosts:
 *
 *   - the transport: google.script.run becomes fetch('/api/app')
 *   - authentication: Apps Script signs you in with Google, Vercel needs a
 *     password, so a login screen is added
 *   - the health panel: "triggers installed" becomes "database connected" and
 *     the cron line, which are the things that can actually be wrong here
 *
 * Everything else — the cards, the editor, grouping, search, undo, the report
 * preview, the keyboard shortcuts — is byte-for-byte the code already verified
 * in a real browser.
 *
 * Every replacement below must match exactly once. If the source moves on and
 * an anchor stops matching, this build fails loudly rather than quietly
 * shipping a page with the wrong transport in it.
 *
 *   node tools/build-vercel-ui.js
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const SOURCE = path.join(ROOT, 'src', 'Index.html');
const OUT = path.join(ROOT, 'public', 'index.html');

let html = fs.readFileSync(SOURCE, 'utf8');

// ---------------------------------------------------------------------------
const replacements = [];
const replace = (name, pattern, replacement) => replacements.push({ name, pattern, replacement });

// 1. No server-rendered first payload here; the page fetches it after login.
replace('boot payload', /var BOOT = <\?!=\s*boot\s*\?>;/, 'var BOOT = null;\nvar APP_KEY = null;');

// 2. The transport.
replace('callServer', /\/\*\* Promise wrapper around google\.script\.run\. \*\/\nfunction callServer\(fn, args\) \{[\s\S]*?\n\}\n/, `/**
 * Calls the server. Every action goes to one endpoint as { action, args },
 * and every reply is { ok, data } or { ok:false, error } — the same contract
 * the Apps Script build used, so nothing else on this page had to change.
 */
function callServer(fn, args) {
  return fetch('/api/app', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-app-key': APP_KEY || '' },
    body: JSON.stringify({ action: fn, args: args || [] })
  }).then(function (response) {
    return response.text().then(function (text) {
      var payload = null;
      try { payload = JSON.parse(text); } catch (e) { payload = null; }

      if (response.status === 401) {
        forgetKey();
        throw new Error('Wrong password.');
      }
      if (!payload) {
        throw new Error('The server sent something unreadable (HTTP ' + response.status + ').');
      }
      if (payload.ok === false) {
        throw new Error(payload.error || 'The server rejected that.');
      }
      return payload.data;
    });
  }, function () {
    throw new Error('Could not reach the server. Check your connection.');
  });
}
`);

// 3. The health panel describes a different set of things that can be wrong.
replace('renderHealth', /function renderHealth\(\) \{[\s\S]*?\n\}\n/, `function renderHealth() {
  var h = state.health || {};
  var items = [
    { ok: h.hasToken, good: 'Bot token set', bad: 'No bot token — add TG_BOT_TOKEN in Vercel' },
    { ok: h.hasChatId, good: 'Chat ID set', bad: 'No chat ID — the send will fail' },
    { ok: !!h.storage, good: 'Database connected (' + (h.storage || '') + ')', bad: 'No database connected' }
  ];

  document.getElementById('health').innerHTML = items.map(function (i) {
    return '<span class="chip ' + (i.ok ? '' : 'red') + '">' + (i.ok ? '✓ ' : '! ') + escapeHtml(i.ok ? i.good : i.bad) + '</span>';
  }).join('');

  var lines = [];
  lines.push(state.config.lastSent ? 'Last confirmed send: ' + state.config.lastSent : 'No report has been sent yet.');
  if (h.cronExpression) {
    lines.push('Schedule line for vercel.json: <code>"schedule": "' + escapeHtml(h.cronExpression) + '"</code>');
  }
  if (state.scheduleNote) lines.push('<strong>' + escapeHtml(state.scheduleNote) + '</strong>');
  lines.push('<button class="btn small" onclick="forgetKey(); location.reload();">Sign out of this device</button>');

  document.getElementById('lastSentLine').innerHTML = lines.join('<br>');
}
`);

// 4. Saving the send time cannot rebuild the schedule on Vercel — it lives in
//    vercel.json — so surface what the server said instead of implying it did.
replace('saveSettings tail', /  saving\('Saving settings…', 'apiSaveConfig', \[patch\]\)\.then\(function \(result\) \{[\s\S]*?\n  \}\);/, `  saving('Saving settings…', 'apiSaveConfig', [patch]).then(function (result) {
    state.config = result.config;
    if (result.cronExpression) state.health.cronExpression = result.cronExpression;
    // Only nag about redeploying when the time actually stopped matching.
    state.scheduleNote = (result.cronExpression && result.cronExpression !== state.health.deployedCron)
      ? result.scheduleNote : '';
    fillSettings();
    showSave('Saved', 'ok');
  });`);

// 5. The schedule works differently here, so the note under it must say so.
replace('schedule hint', /        <div class="hint">Google fires the trigger at a random minute inside the chosen hour, so 18:00 means somewhere between 18:00 and 18:59\.<\/div>/, `        <div class="hint">Vercel reads the schedule from vercel.json, in UTC, and may start it any time within that hour. Changing the time here does not move it — save, then copy the line shown under Health into vercel.json and redeploy.</div>`);

// 6. Apps Script had a code editor for one-off setup jobs. Vercel does not, so
//    the two that matter get buttons.
replace('telegram tools', /          <div class="hint">Find it by running findMyChatId\(\) in the Apps Script editor\. The bot token lives in Script Properties and is never shown here\.<\/div>/, `          <div class="hint">The bot token lives in Vercel's environment variables and is never shown here.</div>
          <div class="row" style="margin-top:8px">
            <button class="btn small grow" onclick="findChatId()">Find my chat ID</button>
            <button class="btn small grow" onclick="setupBotCommands()">Set up bot commands</button>
          </div>
          <div class="hint" id="telegramTools"></div>`);

// 7. Boot: log in first, then load.
// Stops at the closing script tag rather than running to end of file — a
// greedy match here silently eats </script> and the whole page stops working.
replace('first paint', /\/\/ First paint uses the data doGet\(\) embedded in the page[\s\S]*?(?=<\/script>)/, `// ---------------------------------------------------------------------------
// Setup jobs that had no home once the Apps Script editor went away.
// ---------------------------------------------------------------------------

function findChatId() {
  var out = document.getElementById('telegramTools');
  out.textContent = 'Looking…';

  callServer('apiFindChatId', []).then(function (result) {
    if (!result.chats.length) { out.textContent = result.note; return; }

    out.innerHTML = result.note + '<br>' + result.chats.map(function (c) {
      return '<button class="btn small" style="margin-top:6px" onclick="useChatId(\\'' + c.id + '\\')">Use ' +
        escapeHtml(c.id) + (c.name ? ' — ' + escapeHtml(c.name) : '') + '</button>';
    }).join(' ');
  }).catch(function (err) {
    out.textContent = err.message;
  });
}

function useChatId(id) {
  document.getElementById('cfgChatId').value = id;
  document.getElementById('telegramTools').textContent = 'Filled in. Press Save settings to keep it.';
}

function setupBotCommands() {
  var out = document.getElementById('telegramTools');
  out.textContent = 'Registering…';

  callServer('apiSetupWebhook', []).then(function (result) {
    out.textContent = 'Done. ' + result.note;
  }).catch(function (err) {
    out.textContent = err.message;
  });
}

// ---------------------------------------------------------------------------
// Login. The Apps Script build was protected by a Google sign-in; a Vercel URL
// is public, so the password is the only thing standing in front of your task
// list. It is kept in this browser so you type it once per device, and sent in
// a header rather than the URL so it stays out of history and server logs.
// ---------------------------------------------------------------------------
var KEY_NAME = 'dwt-key';

function rememberKey(key) {
  APP_KEY = key;
  try { localStorage.setItem(KEY_NAME, key); } catch (e) { /* private browsing */ }
}

function forgetKey() {
  APP_KEY = null;
  try { localStorage.removeItem(KEY_NAME); } catch (e) {}
}

function showLogin(message) {
  document.getElementById('login').classList.add('on');
  document.getElementById('loginError').textContent = message || '';
  document.getElementById('loginInput').focus();
}

function hideLogin() {
  document.getElementById('login').classList.remove('on');
}

function submitLogin() {
  var input = document.getElementById('loginInput');
  var value = input.value.trim();
  if (!value) { input.focus(); return; }

  var button = document.getElementById('loginButton');
  button.disabled = true;
  document.getElementById('loginError').textContent = '';

  APP_KEY = value;
  callServer('apiBootstrap', []).then(function (data) {
    rememberKey(value);
    button.disabled = false;
    input.value = '';
    hideLogin();
    applyBoot(data);
  }).catch(function (err) {
    button.disabled = false;
    APP_KEY = null;
    showLogin(err.message);
  });
}

function reloadAll() {
  return callServer('apiBootstrap', []).then(applyBoot).catch(function (err) {
    showSave(err.message, 'error');
    throw err;
  });
}

document.getElementById('loginInput').addEventListener('keydown', function (e) {
  if (e.key === 'Enter') { e.preventDefault(); submitLogin(); }
});

(function start() {
  var saved = null;
  try { saved = localStorage.getItem(KEY_NAME); } catch (e) {}

  if (!saved) { showLogin(''); return; }

  APP_KEY = saved;
  callServer('apiBootstrap', []).then(function (data) {
    hideLogin();
    applyBoot(data);
  }).catch(function (err) {
    showLogin(err.message === 'Wrong password.' ? 'That password no longer works. Enter it again.' : err.message);
  });
})();
`);

// 8. reloadAll is redefined above, so drop the original.
replace('old reloadAll', /function reloadAll\(\) \{\n  callServer\('apiBootstrap', \[\]\)\.then\(applyBoot\)\.catch\(function \(err\) \{\n    showSave\(err\.message, 'error'\);\n  \}\);\n\}\n/, '');

// ---------------------------------------------------------------------------
for (const { name, pattern, replacement } of replacements) {
  const matches = html.match(new RegExp(pattern.source, pattern.flags.includes('g') ? pattern.flags : pattern.flags + 'g'));
  if (!matches || matches.length !== 1) {
    console.error(`Anchor "${name}" matched ${matches ? matches.length : 0} times, expected exactly 1.`);
    console.error('src/Index.html has changed in a way this build does not understand. Fix the anchor in tools/build-vercel-ui.js.');
    process.exit(1);
  }
  html = html.replace(pattern, () => replacement);
}

// ---------------------------------------------------------------------------
// The login screen, styled with the app's own tokens.
// ---------------------------------------------------------------------------
const LOGIN_CSS = `
  .login {
    position: fixed; inset: 0; z-index: 80; background: var(--bg);
    display: none; align-items: center; justify-content: center; padding: 20px;
  }
  .login.on { display: flex; }
  .login-card {
    background: var(--card); border: 1px solid var(--line); border-radius: var(--radius);
    padding: 24px; width: 100%; max-width: 360px; box-shadow: var(--shadow);
  }
  .login-card h2 { margin: 0 0 6px; font-size: 18px; }
  .login-card p { margin: 0 0 18px; color: var(--muted); font-size: 13.5px; }
  .login-card .row { margin-top: 14px; }
  .login-error { color: var(--danger); font-size: 13px; margin-top: 10px; min-height: 18px; }
`;

const LOGIN_HTML = `<div class="login on" id="login">
  <div class="login-card">
    <h2>Daily Work Tracker</h2>
    <p>Enter your password to open your tasks.</p>
    <input type="password" id="loginInput" placeholder="Password" autocomplete="current-password" inputmode="text">
    <div class="row">
      <button class="btn primary grow" id="loginButton" onclick="submitLogin()" style="width:100%">Open tracker</button>
    </div>
    <div class="login-error" id="loginError"></div>
  </div>
</div>

`;

// Inlined as a data URI so the page makes no extra request and browsers stop
// asking for /favicon.ico.
const FAVICON = '<link rel="icon" href="data:image/svg+xml,'
  + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="7" fill="#2563eb"/><path d="M9 16.5l4.5 4.5L23 11.5" fill="none" stroke="#fff" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"/></svg>')
  + '">';

html = html.replace('</style>', LOGIN_CSS + '</style>');
html = html.replace('<div id="saveState"></div>', '<div id="saveState"></div>\n\n' + LOGIN_HTML);
html = `<title>Daily Work Tracker</title>\n${FAVICON}\n<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">\n<meta name="robots" content="noindex, nofollow">\n` + html;

// ---------------------------------------------------------------------------
// Structural checks. String surgery on a 1,100-line page can produce something
// that looks fine and is completely broken — an over-greedy match that ate the
// closing script tag will still "match exactly once". So check the output is
// actually a working page before writing it.
// ---------------------------------------------------------------------------
const opens = (html.match(/<script[\s>]/g) || []).length;
const closes = (html.match(/<\/script>/g) || []).length;

if (opens !== 1 || closes !== 1) {
  console.error(`Output has ${opens} opening and ${closes} closing script tags; expected exactly 1 of each.`);
  process.exit(1);
}

const inline = html.slice(html.indexOf('<script>') + '<script>'.length, html.indexOf('</script>'));
try {
  new (await import('node:vm')).Script(inline, { filename: 'public/index.html' });
} catch (err) {
  console.error(`The generated page does not parse as JavaScript: ${err.message}`);
  process.exit(1);
}

for (const required of ['function callServer', 'function submitLogin', 'function forgetKey', 'function reloadAll', 'function applyBoot']) {
  if (!inline.includes(required)) {
    console.error(`The generated page is missing "${required}".`);
    process.exit(1);
  }
}

if (inline.includes('google.script.run')) {
  console.error('The generated page still references google.script.run — the transport was not replaced.');
  process.exit(1);
}

fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, html);

console.log(`Built ${path.relative(ROOT, OUT)}  (${(html.length / 1024).toFixed(0)} KB)`);
console.log(`Applied ${replacements.length} replacements, each matched exactly once.`);
console.log('Checked: one script block, parses as JavaScript, no google.script.run left.');
