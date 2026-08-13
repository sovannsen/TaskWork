/**
 * Test doubles.
 *
 * `installFetchMock` stands in for BOTH network services the app uses, so the
 * real Upstash client code and the real Telegram client code are exercised
 * rather than bypassed:
 *
 *   https://fake-upstash.local   -> an in-memory Redis speaking the REST protocol
 *   https://api.telegram.org     -> a bot that records what it was sent
 *
 * Only `fetch` is faked. Everything above it — the store, the lock, the
 * scheduler, the routes — is the code that runs in production.
 */

export const TEST_ENV = {
  KV_REST_API_URL: 'https://fake-upstash.local',
  KV_REST_API_TOKEN: 'fake-upstash-token',
  TG_BOT_TOKEN: '123456789:AAtest_token_value_that_is_secret_xxxxx',
  TG_WEBHOOK_SECRET: 'webhook-secret-value',
  APP_PASSWORD: 'correct horse battery staple',
  CRON_SECRET: 'cron-secret-value'
};

export function installFetchMock() {
  const redis = new Map();
  const expiries = new Map();

  const telegram = {
    sent: [],        // every message text, in order
    calls: [],       // every method called
    failNext: 0,     // fail this many calls with a 502, then recover
    failWith: null   // { code, body } to fail every call
  };

  function redisCommand(args) {
    const [cmd, key, value, ...rest] = args;

    // Expire anything past its TTL before answering.
    const now = Date.now();
    for (const [k, at] of expiries) {
      if (at <= now) { redis.delete(k); expiries.delete(k); }
    }

    switch (String(cmd).toUpperCase()) {
      case 'GET':
        return redis.has(key) ? redis.get(key) : null;
      case 'DEL': {
        const had = redis.delete(key);
        expiries.delete(key);
        return had ? 1 : 0;
      }
      case 'SET': {
        const upper = rest.map(r => String(r).toUpperCase());
        const nx = upper.includes('NX');
        if (nx && redis.has(key)) return null;

        redis.set(key, value);
        const exAt = upper.indexOf('EX');
        if (exAt !== -1) expiries.set(key, now + Number(rest[exAt + 1]) * 1000);
        return 'OK';
      }
      default:
        throw new Error(`fake redis: unsupported command ${cmd}`);
    }
  }

  const originalFetch = globalThis.fetch;

  globalThis.fetch = async (url, options = {}) => {
    const target = String(url);

    if (target.startsWith(TEST_ENV.KV_REST_API_URL)) {
      const auth = options.headers?.Authorization || '';
      if (auth !== `Bearer ${TEST_ENV.KV_REST_API_TOKEN}`) {
        return response(401, JSON.stringify({ error: 'unauthorized' }));
      }
      try {
        return response(200, JSON.stringify({ result: redisCommand(JSON.parse(options.body)) }));
      } catch (err) {
        return response(400, JSON.stringify({ error: err.message }));
      }
    }

    if (target.startsWith('https://api.telegram.org/')) {
      const method = target.split('/').pop();
      const payload = JSON.parse(options.body || '{}');
      telegram.calls.push({ method, payload });

      if (telegram.failWith) {
        return response(telegram.failWith.code, JSON.stringify(telegram.failWith.body));
      }
      if (telegram.failNext > 0) {
        telegram.failNext--;
        return response(502, JSON.stringify({ ok: false, description: 'Bad Gateway' }));
      }
      if (method === 'sendMessage') telegram.sent.push(payload.text);
      if (method === 'getUpdates') {
        return response(200, JSON.stringify({
          ok: true,
          result: [{ message: { chat: { id: 555000111, first_name: 'Sovann' }, text: 'hello' } }]
        }));
      }
      if (method === 'getWebhookInfo') {
        return response(200, JSON.stringify({ ok: true, result: { url: '', pending_update_count: 0 } }));
      }
      return response(200, JSON.stringify({ ok: true, result: { message_id: telegram.sent.length } }));
    }

    throw new Error(`Unexpected network call in a test: ${target}`);
  };

  return {
    telegram,
    redis,
    restore() { globalThis.fetch = originalFetch; }
  };
}

function response(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async text() { return body; },
    async json() { return JSON.parse(body); }
  };
}

/** Applies the test environment to process.env for the duration of a test file. */
export function useTestEnv(extra = {}) {
  const saved = { ...process.env };
  Object.assign(process.env, TEST_ENV, extra);
  return () => {
    for (const key of Object.keys(process.env)) delete process.env[key];
    Object.assign(process.env, saved);
  };
}

/** A minimal stand-in for the Vercel request/response pair. */
export function fakeReq({ method = 'POST', headers = {}, body = {} } = {}) {
  const lower = {};
  for (const [k, v] of Object.entries(headers)) lower[k.toLowerCase()] = v;
  return { method, headers: lower, body };
}

export function fakeRes() {
  const res = {
    statusCode: 0,
    headers: {},
    body: '',
    setHeader(k, v) { res.headers[k.toLowerCase()] = v; return res; },
    status(code) { res.statusCode = code; return res; },
    send(payload) { res.body = payload; return res; },
    get json() {
      try { return JSON.parse(res.body); } catch { return null; }
    }
  };
  return res;
}

/** Calls a route handler and returns { status, body }. */
export async function call(handler, options) {
  const req = fakeReq(options);
  const res = fakeRes();
  await handler(req, res);
  return { status: res.statusCode, body: res.json, raw: res.body };
}
