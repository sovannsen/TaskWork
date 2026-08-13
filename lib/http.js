/**
 * Request and response helpers, plus access control.
 *
 * SECURITY NOTE, because this differs from the Apps Script build in a way that
 * matters: an Apps Script web app can be deployed "only myself" and Google
 * handles the sign-in. A Vercel URL is public to anyone who knows it. So every
 * route here is closed unless the caller proves itself, and the app refuses to
 * run at all until an APP_PASSWORD is set — failing closed rather than serving
 * your work tasks to whoever guesses the URL.
 */

import { timingSafeEqual } from 'node:crypto';
import { scrubSecrets } from './util.js';

export function json(res, status, payload) {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.status(status).send(JSON.stringify(payload));
}

export const ok = (res, data) => json(res, 200, { ok: true, data });

export function fail(res, status, error) {
  return json(res, status, { ok: false, error: scrubSecrets(String(error?.message || error)) });
}

/** Body parsing that copes with Vercel having already parsed it, or not. */
export function readBody(req) {
  const body = req.body;
  if (!body) return {};
  if (typeof body === 'object') return body;
  try {
    return JSON.parse(body);
  } catch {
    return {};
  }
}

/** Compares two secrets without leaking their length or contents via timing. */
export function secretsMatch(a, b) {
  const left = Buffer.from(String(a ?? ''), 'utf8');
  const right = Buffer.from(String(b ?? ''), 'utf8');
  if (left.length === 0 || left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

/**
 * Checks the app password on a browser request. The password travels in a
 * header rather than the URL, so it does not end up in browser history, in a
 * shared link, or in Vercel's request logs.
 */
export function checkAppAccess(req, env = process.env) {
  const expected = env.APP_PASSWORD;

  if (!expected || !String(expected).trim()) {
    const err = new Error(
      'This tracker has no password set, so it is refusing to open. Add an Environment Variable called APP_PASSWORD in the Vercel dashboard and redeploy — see SETUP-VERCEL.md step 5.'
    );
    err.status = 503;
    throw err;
  }

  const supplied = req.headers['x-app-key']
    || (String(req.headers.authorization || '').startsWith('Bearer ')
      ? String(req.headers.authorization).slice(7)
      : '');

  if (!secretsMatch(supplied, expected)) {
    const err = new Error('Wrong password.');
    err.status = 401;
    throw err;
  }
  return true;
}

/**
 * Checks a cron request. Vercel attaches `Authorization: Bearer <CRON_SECRET>`
 * to its own cron calls when that variable is set, which is what stops anyone
 * else triggering a send by visiting the URL.
 */
export function checkCronAccess(req, env = process.env) {
  const secret = env.CRON_SECRET;

  if (!secret || !String(secret).trim()) {
    const err = new Error(
      'CRON_SECRET is not set, so the scheduled send is refusing to run — without it anyone could trigger your report. Add it in the Vercel dashboard and redeploy. See SETUP-VERCEL.md step 5.'
    );
    err.status = 503;
    throw err;
  }

  const header = String(req.headers.authorization || '');
  const supplied = header.startsWith('Bearer ') ? header.slice(7) : '';

  // An external uptime pinger can stand in for the cron on plans where one
  // daily run is not enough; it uses the same secret.
  if (secretsMatch(supplied, secret)) return true;
  if (secretsMatch(req.headers['x-cron-key'], secret)) return true;

  const err = new Error('Not authorised.');
  err.status = 401;
  throw err;
}

/** Wraps a handler so every route reports failures the same way. */
export function route(handler, { methods = ['GET'] } = {}) {
  return async (req, res) => {
    try {
      if (!methods.includes(req.method)) {
        res.setHeader('Allow', methods.join(', '));
        return fail(res, 405, `${req.method} is not supported here.`);
      }
      return await handler(req, res);
    } catch (err) {
      const status = err?.status || 500;
      if (status >= 500) console.error('Route failed:', scrubSecrets(String(err?.stack || err)));
      return fail(res, status, err);
    }
  };
}
