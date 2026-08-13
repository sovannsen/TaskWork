/**
 * /api/telegram — the webhook, so you can drive the tracker from your phone.
 *
 * THREE LOCKS, because this URL is reachable by anyone on the internet:
 *
 *   1. Telegram's secret token. setWebhook registers a secret, and Telegram
 *      sends it back in the X-Telegram-Bot-Api-Secret-Token header on every
 *      delivery. No header, no reply. (The Apps Script build could not do this
 *      — it cannot read request headers — and had to put the secret in the URL
 *      instead. This is the better mechanism.)
 *   2. The chat ID on the message must match the configured one. A stranger
 *      who finds your bot gets silence, not your task list.
 *   3. webhookEnabled in settings, so it can be switched off without
 *      redeploying.
 *
 * Anything failing a check gets an empty 200 and no reply. Telling a stranger
 * "unauthorised" would confirm the bot exists; silence tells them nothing.
 */

import { routeCommand } from '../lib/commands.js';
import { readBody, route, secretsMatch } from '../lib/http.js';
import { maybeCatchUp } from '../lib/scheduler.js';
import { createStore } from '../lib/store.js';
import { sendTelegramText } from '../lib/telegram.js';

/** Always 200: Telegram retries anything else, and a retry loop is expensive. */
function acknowledge(res) {
  res.setHeader('Content-Type', 'text/plain');
  res.status(200).send('');
}

export default route(async (req, res) => {
  const expected = process.env.TG_WEBHOOK_SECRET;

  // Lock 1: the shared secret.
  if (!expected || !secretsMatch(req.headers['x-telegram-bot-api-secret-token'], expected)) {
    return acknowledge(res);
  }

  const update = readBody(req);
  const message = update?.message || update?.edited_message;
  if (!message?.chat || typeof message.text !== 'string') return acknowledge(res);

  const store = createStore();
  const doc = await store.read();

  if (!doc.config.webhookEnabled) return acknowledge(res);

  // Lock 2: the sender must be me.
  const fromChat = String(message.chat.id);
  if (!doc.config.chatId || fromChat !== String(doc.config.chatId).trim()) {
    await store.log('webhook-rejected', `Ignored a message from chat ${fromChat}.`, 0);
    return acknowledge(res);
  }

  try {
    const reply = await routeCommand(store, message.text);
    if (reply) await sendTelegramText(fromChat, reply);
  } catch (err) {
    await store.log('webhook-error', err?.message || String(err), 0);
    try {
      await sendTelegramText(fromChat, `Something went wrong: ${err?.message || err}`);
    } catch {
      // If we cannot even report the failure, the log entry above is the record.
    }
  }

  // Messaging the bot also counts as touching the app, so it is a chance to
  // notice that today's report has not gone out yet.
  maybeCatchUp(store).catch(() => {});

  return acknowledge(res);
}, { methods: ['POST'] });
