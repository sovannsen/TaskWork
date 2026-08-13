/**
 * Everything that talks to the Telegram Bot API.
 *
 * Two rules enforced here:
 *  1. The bot token is read from an environment variable and never leaves this
 *     file. It is not logged, not stored in the database, and not sent to the
 *     browser.
 *  2. Messages are sent as PLAIN TEXT. No parse_mode. Titles contain em
 *     dashes, ampersands and underscores, all of which break Markdown and HTML
 *     modes and make Telegram reject the message outright.
 */

import { safeJsonParse, scrubSecrets } from './util.js';

export function telegramToken(env = process.env) {
  const token = env.TG_BOT_TOKEN;
  if (!token || !String(token).trim()) {
    throw new Error('The bot token is missing. Add an Environment Variable called TG_BOT_TOKEN in the Vercel dashboard — see SETUP-VERCEL.md step 4.');
  }
  return String(token).trim();
}

export function hasTelegramToken(env = process.env) {
  return !!(env.TG_BOT_TOKEN && String(env.TG_BOT_TOKEN).trim());
}

/**
 * One Telegram API call. Returns the `result` field, or throws a clean Error.
 * The token appears only in the URL, and any error text is scrubbed before it
 * escapes this function.
 */
export async function tgApi(method, payload = {}, env = process.env) {
  let response;
  let body;

  try {
    response = await fetch(`https://api.telegram.org/bot${telegramToken(env)}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    body = await response.text();
  } catch (err) {
    throw new Error(`Could not reach Telegram: ${scrubSecrets(err?.message || String(err))}`);
  }

  const json = safeJsonParse(body, null);
  if (response.ok && json && json.ok === true) return json.result;

  const description = json?.description || `HTTP ${response.status} ${String(body).slice(0, 200)}`;
  const error = new Error(`Telegram ${method} failed: ${scrubSecrets(description)}`);
  error.telegramCode = response.status;
  error.retryAfter = Number(json?.parameters?.retry_after) || 0;
  throw error;
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

/**
 * Sends one plain-text message, retrying twice with a growing pause.
 * Telegram's transient failures are 429 (rate limited, with a retry_after
 * hint) and 5xx; both are worth another try. A 400 or 403 means the request
 * itself is wrong — a bad chat id, or the bot blocked — so retrying cannot
 * help and the real reason is surfaced immediately.
 */
export async function sendTelegramText(chatId, text, env = process.env) {
  if (!chatId) {
    throw new Error('No chat ID is set. Open Settings and paste your Telegram chat ID first.');
  }

  const backoff = [2000, 5000];
  let lastError;

  for (let attempt = 0; attempt <= backoff.length; attempt++) {
    try {
      return await tgApi('sendMessage', {
        chat_id: String(chatId),
        text,
        disable_web_page_preview: true
      }, env);
    } catch (err) {
      lastError = err;
      if (err.telegramCode === 400 || err.telegramCode === 403) throw err;
      if (attempt < backoff.length) {
        await sleep(err.retryAfter ? Math.min(err.retryAfter * 1000, 20000) : backoff[attempt]);
      }
    }
  }
  throw lastError;
}

/**
 * Sends the parts of a report in order. If a later part fails, the error names
 * which one, so the log makes it clear that some of the report did arrive.
 */
export async function sendTelegramParts(chatId, parts, env = process.env) {
  for (let i = 0; i < parts.length; i++) {
    try {
      await sendTelegramText(chatId, parts[i], env);
    } catch (err) {
      const where = parts.length > 1 ? ` (part ${i + 1} of ${parts.length})` : '';
      throw new Error(`${err?.message || err}${where}`);
    }
    if (i < parts.length - 1) await sleep(400);
  }
  return parts.length;
}

/**
 * Registers the webhook so the bot can take commands.
 *
 * Unlike Apps Script, a Vercel function can read request headers, so this uses
 * Telegram's own secret_token mechanism: Telegram sends the secret back in the
 * X-Telegram-Bot-Api-Secret-Token header on every delivery, and the webhook
 * route rejects anything without it.
 */
export async function setWebhook(publicUrl, secret, env = process.env) {
  return tgApi('setWebhook', {
    url: `${publicUrl.replace(/\/+$/, '')}/api/telegram`,
    secret_token: secret,
    allowed_updates: ['message'],
    drop_pending_updates: true
  }, env);
}

export async function deleteWebhook(env = process.env) {
  return tgApi('deleteWebhook', { drop_pending_updates: false }, env);
}

export async function getWebhookInfo(env = process.env) {
  return tgApi('getWebhookInfo', {}, env);
}

/** Finds your chat ID from recent messages to the bot. */
export async function findChatIds(env = process.env) {
  const updates = await tgApi('getUpdates', { limit: 20 }, env);
  const seen = new Map();

  for (const u of updates || []) {
    const msg = u.message || u.edited_message || u.channel_post;
    if (!msg?.chat) continue;
    const id = String(msg.chat.id);
    if (seen.has(id)) continue;
    const name = msg.chat.title
      || [msg.chat.first_name, msg.chat.last_name].filter(Boolean).join(' ')
      || msg.chat.username
      || '';
    seen.set(id, name);
  }
  return [...seen].map(([id, name]) => ({ id, name }));
}
