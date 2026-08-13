/**
 * Storage.
 *
 * On Apps Script the Google Sheet was the database. Vercel stores nothing of
 * its own, so this talks to a Redis over HTTP — Upstash, which is what both
 * Vercel's own Storage tab and the Upstash free tier give you.
 *
 * The whole app is one JSON document: a few hundred tasks is tiny, and one
 * document means a read is one request and a write is one request. That keeps
 * us far inside the free tier's daily command budget and, more importantly,
 * makes every change atomic — there is no half-applied state.
 *
 * Writes go through mutate(), which takes a short lock first. Without it, the
 * 18:00 cron and a tap on your phone could read the same document, change
 * different parts of it, and the second write would silently discard the first.
 */

import { DEFAULT_CONFIG, KEY_DOC, KEY_LOCK, LOG_MAX_ROWS } from './constants.js';
import { isoStamp, normalizeStatus, normalizeSubs, safeJsonParse, scrubSecrets, truthy } from './util.js';

/** An empty document, used the very first time the app runs. */
export function emptyDoc() {
  return {
    version: 1,
    tasks: [],
    updates: [],
    config: { ...DEFAULT_CONFIG },
    log: []
  };
}

/**
 * Fills in anything missing or malformed, so a hand-edited or partially
 * written document can never crash a send.
 */
export function normalizeDoc(raw) {
  const doc = raw && typeof raw === 'object' ? raw : {};
  const config = { ...DEFAULT_CONFIG, ...(doc.config || {}) };

  config.weekdaysOnly = truthy(config.weekdaysOnly);
  config.includeDone = truthy(config.includeDone);
  config.enabled = truthy(config.enabled);
  config.webhookEnabled = truthy(config.webhookEnabled);
  config.subItemMode = String(config.subItemMode).toLowerCase() === 'open' ? 'open' : 'all';
  config.chatId = String(config.chatId ?? '').trim();
  config.lastSent = String(config.lastSent ?? '').trim();
  config.missedDays = Array.isArray(config.missedDays) ? config.missedDays : [];
  config.lastListIds = Array.isArray(config.lastListIds) ? config.lastListIds : [];
  config.catchUpHours = Number(config.catchUpHours) || DEFAULT_CONFIG.catchUpHours;
  config.archiveAfterDays = Number(config.archiveAfterDays) || DEFAULT_CONFIG.archiveAfterDays;

  const tasks = (Array.isArray(doc.tasks) ? doc.tasks : [])
    .filter(t => t && t.id)
    .map(t => ({
      id: String(t.id),
      title: String(t.title ?? ''),
      deadline: String(t.deadline ?? ''),
      status: normalizeStatus(t.status),
      note: String(t.note ?? ''),
      subs: normalizeSubs(t.subs),
      created: String(t.created ?? ''),
      updated: String(t.updated ?? ''),
      sortOrder: Number(t.sortOrder) || 0,
      archived: truthy(t.archived)
    }));

  return {
    version: 1,
    tasks,
    updates: Array.isArray(doc.updates) ? doc.updates : [],
    config,
    log: Array.isArray(doc.log) ? doc.log.slice(-LOG_MAX_ROWS) : []
  };
}

// ---------------------------------------------------------------------------
// Backends
// ---------------------------------------------------------------------------

/**
 * Upstash Redis over its REST API. Commands are sent as a JSON array, which
 * avoids having to URL-encode task titles containing slashes or em dashes.
 */
function upstashBackend(url, token) {
  const base = url.replace(/\/+$/, '');

  async function command(args) {
    const response = await fetch(base, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(args)
    });

    const body = await response.text();
    if (!response.ok) {
      throw new Error(`Database error (HTTP ${response.status}): ${scrubSecrets(body).slice(0, 200)}`);
    }

    const parsed = safeJsonParse(body, null);
    if (parsed && parsed.error) throw new Error(`Database error: ${scrubSecrets(parsed.error)}`);
    return parsed ? parsed.result : null;
  }

  return {
    name: 'upstash',
    async get(key) { return command(['GET', key]); },
    async set(key, value) { return command(['SET', key, value]); },
    async acquire(key, value, seconds) {
      return (await command(['SET', key, value, 'NX', 'EX', seconds])) === 'OK';
    },
    async release(key) { return command(['DEL', key]); }
  };
}

/** In-memory backend. Used by the tests; never selected on Vercel. */
export function memoryBackend() {
  const data = new Map();
  return {
    name: 'memory',
    async get(key) { return data.has(key) ? data.get(key) : null; },
    async set(key, value) { data.set(key, value); return 'OK'; },
    async acquire(key, value, seconds) {
      if (data.has(key)) return false;
      data.set(key, value);
      setTimeout(() => data.delete(key), seconds * 1000).unref?.();
      return true;
    },
    async release(key) { data.delete(key); return 1; },
    _data: data
  };
}

/**
 * Picks a backend from the environment. Vercel's Storage tab and a manual
 * Upstash signup use different variable names for the same two values, so both
 * are accepted.
 */
export function backendFromEnv(env = process.env) {
  const url = env.KV_REST_API_URL || env.UPSTASH_REDIS_REST_URL;
  const token = env.KV_REST_API_TOKEN || env.UPSTASH_REDIS_REST_TOKEN;

  if (!url || !token) {
    throw new Error(
      'No database is connected yet. In the Vercel dashboard open Storage, create an Upstash Redis store and connect it to this project — that sets the two variables this app needs. See SETUP-VERCEL.md step 3.'
    );
  }
  return upstashBackend(url, token);
}

// ---------------------------------------------------------------------------
// Store
// ---------------------------------------------------------------------------

export function createStore(backend) {
  const db = backend || backendFromEnv();

  async function read() {
    const raw = await db.get(KEY_DOC);
    if (!raw) return emptyDoc();
    return normalizeDoc(typeof raw === 'string' ? safeJsonParse(raw, null) : raw);
  }

  async function write(doc) {
    await db.set(KEY_DOC, JSON.stringify(doc));
    return doc;
  }

  /**
   * Runs fn while holding a named lock. The lock expires on its own after
   * `seconds`, so a function that crashes mid-way cannot wedge the app
   * permanently — the next request simply waits for the expiry.
   *
   * There are two locks, held for very different lengths of time:
   *
   *   KEY_LOCK      wraps a read-modify-write. Milliseconds.
   *   KEY_SEND_LOCK wraps an entire Telegram send, retries included, which can
   *                 run for tens of seconds.
   *
   * Keeping them separate means a slow send does not make the app unusable on
   * your phone: you can still add and edit tasks while the 18:00 report is
   * going out, and two sends still cannot overlap.
   */
  async function lock(key, fn, { seconds = 30, waitMs = 4000, busyMessage } = {}) {
    const token = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const deadline = Date.now() + waitMs;

    let held = await db.acquire(key, token, seconds);
    while (!held && Date.now() < deadline) {
      await new Promise(r => setTimeout(r, 200));
      held = await db.acquire(key, token, seconds);
    }
    if (!held) {
      const err = new Error(busyMessage || 'Something else is saving right now. Try again in a moment.');
      err.busy = true;
      throw err;
    }

    try {
      return await fn();
    } finally {
      await db.release(key).catch(() => {});
    }
  }

  const withLock = (fn, opts) => lock(KEY_LOCK, fn, opts);

  /** Read, change, write — all inside the write lock. The only way to write. */
  async function mutate(fn, lockOpts) {
    return withLock(async () => {
      const doc = await read();
      const result = await fn(doc);
      await write(doc);
      return result;
    }, lockOpts);
  }

  /** Appends an activity entry and trims the list. Never stores a secret. */
  function addLog(doc, outcome, detail, messageCount = 0) {
    doc.log.push({
      timestamp: isoStamp(new Date(), doc.config.timezone),
      outcome: String(outcome),
      detail: scrubSecrets(String(detail ?? '')).slice(0, 800),
      messageCount: Number(messageCount) || 0
    });
    if (doc.log.length > LOG_MAX_ROWS) doc.log = doc.log.slice(-LOG_MAX_ROWS);
  }

  /** Log something without touching anything else. */
  async function log(outcome, detail, messageCount = 0) {
    try {
      await mutate(doc => addLog(doc, outcome, detail, messageCount));
    } catch {
      // Logging must never be the thing that breaks a send.
    }
  }

  return { backendName: db.name, read, write, lock, withLock, mutate, addLog, log };
}
