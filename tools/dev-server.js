/**
 * tools/dev-server.js — runs the whole app on your own machine.
 *
 *   node tools/dev-server.js
 *   open http://localhost:3000   (password: "dev")
 *
 * The real route handlers run; only the two network services are faked, using
 * the same doubles as the test suite:
 *
 *   the database  -> in memory, wiped when you stop the server
 *   Telegram      -> nothing is sent; messages are printed to the terminal
 *
 * That makes it safe to click around without a database signup or a bot, and
 * it is how the browser checks in tools/smoke-vercel.js drive the page.
 *
 * To run against your REAL Upstash and a REAL bot instead, use `vercel dev`.
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { installFetchMock, TEST_ENV } from '../test/helpers.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT) || 3000;
const PASSWORD = process.env.APP_PASSWORD || 'dev';

Object.assign(process.env, TEST_ENV, { APP_PASSWORD: PASSWORD });

const net = installFetchMock();
const app = (await import('../api/app.js')).default;
const cronRoute = (await import('../api/cron.js')).default;
const telegramRoute = (await import('../api/telegram.js')).default;

// Report anything the fake bot was asked to send, so a send can be watched.
const originalSent = net.telegram.sent;
net.telegram.sent = new Proxy(originalSent, {
  set(target, prop, value) {
    if (prop !== 'length') {
      console.log('\n--- Telegram would have received ---\n' + value + '\n-----------------------------------\n');
    }
    target[prop] = value;
    return true;
  }
});

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml' };

function readBody(req) {
  return new Promise(resolve => {
    let data = '';
    req.on('data', chunk => { data += chunk; });
    req.on('end', () => {
      try { resolve(JSON.parse(data || '{}')); } catch { resolve({}); }
    });
  });
}

/** Adapts a Node response to the Vercel-style res the handlers expect. */
function adapt(res) {
  let status = 200;
  return {
    setHeader: (k, v) => { res.setHeader(k, v); return res; },
    status(code) { status = code; return this; },
    send(payload) { res.writeHead(status); res.end(payload); }
  };
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);

  try {
    if (url.pathname.startsWith('/api/')) {
      const handler = { '/api/app': app, '/api/cron': cronRoute, '/api/telegram': telegramRoute }[url.pathname];
      if (!handler) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ ok: false, error: 'No such endpoint.' }));
      }

      const body = req.method === 'POST' ? await readBody(req) : {};
      const headers = {};
      for (const [k, v] of Object.entries(req.headers)) headers[k.toLowerCase()] = v;

      return handler({ method: req.method, headers, body }, adapt(res));
    }

    const file = url.pathname === '/' ? '/index.html' : url.pathname;
    const full = path.join(ROOT, 'public', path.normalize(file).replace(/^(\.\.[/\\])+/, ''));

    if (!fs.existsSync(full) || !fs.statSync(full).isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      return res.end('Not found');
    }

    res.writeHead(200, { 'Content-Type': MIME[path.extname(full)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    return res.end(fs.readFileSync(full));
  } catch (err) {
    console.error(err);
    res.writeHead(500, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: false, error: String(err?.message || err) }));
  }
});

server.listen(PORT, () => {
  console.log(`\n  Daily Work Tracker — development server`);
  console.log(`  http://localhost:${PORT}`);
  console.log(`  password: ${PASSWORD}`);
  console.log(`\n  In-memory database, no real Telegram. Ctrl+C to stop.\n`);
});
