/**
 * Telegram.gs — everything that talks to the Telegram Bot API.
 *
 * Two rules enforced here:
 *  1. The bot token is read from Script Properties and never leaves this file.
 *     It is not logged, not written to the Sheet, and not sent to the browser.
 *  2. Messages are sent as PLAIN TEXT. No parse_mode. Titles contain em dashes,
 *     ampersands and underscores, all of which break Markdown and HTML modes
 *     and cause Telegram to reject the message outright.
 */

var TG_TOKEN_PROPERTY = 'TG_BOT_TOKEN';

/** Reads the bot token, with an error that says exactly what to do about it. */
function tgToken_() {
  var token = PropertiesService.getScriptProperties().getProperty(TG_TOKEN_PROPERTY);
  if (!token || !String(token).trim()) {
    throw new Error('The bot token is missing. Add a Script Property called ' + TG_TOKEN_PROPERTY + ' — see SETUP.md step 5.');
  }
  return String(token).trim();
}

/** True if a token has been set. Safe to send to the browser — it is only a boolean. */
function hasTelegramToken_() {
  var token = PropertiesService.getScriptProperties().getProperty(TG_TOKEN_PROPERTY);
  return !!(token && String(token).trim());
}

/**
 * One Telegram API call. Returns the `result` field on success, throws a clean
 * Error on any failure. muteHttpExceptions keeps UrlFetchApp from throwing its
 * own exception (which would include the URL, and therefore the token).
 */
function tgApi_(method, payload) {
  var response;
  try {
    response = UrlFetchApp.fetch('https://api.telegram.org/bot' + tgToken_() + '/' + method, {
      method: 'post',
      contentType: 'application/json',
      payload: JSON.stringify(payload || {}),
      muteHttpExceptions: true,
      followRedirects: true,
      validateHttpsCertificates: true
    });
  } catch (err) {
    // Network-level failure (DNS, timeout). Scrub in case the URL is included.
    throw new Error('Could not reach Telegram: ' + scrubSecrets_(String(err && err.message ? err.message : err)));
  }

  var code = response.getResponseCode();
  var body = response.getContentText();
  var json = safeJsonParse_(body, null);

  if (code === 200 && json && json.ok === true) return json.result;

  var description = json && json.description
    ? json.description
    : 'HTTP ' + code + ' ' + String(body).slice(0, 200);

  var error = new Error('Telegram ' + method + ' failed: ' + scrubSecrets_(description));
  error.telegramCode = code;
  error.retryAfter = json && json.parameters && json.parameters.retry_after ? Number(json.parameters.retry_after) : 0;
  throw error;
}

/**
 * Sends one plain-text message, retrying twice with a growing pause.
 * Telegram's common transient failures are 429 (rate limited, with a
 * retry_after hint) and 5xx; both are worth a second and third try.
 */
function sendTelegramText_(chatId, text) {
  if (!chatId) {
    throw new Error('No chat ID is configured. Put your Telegram chat ID in Settings — see SETUP.md step 4.');
  }

  var backoff = [2000, 5000]; // pause before retry 1 and retry 2
  var lastError = null;

  for (var attempt = 0; attempt <= backoff.length; attempt++) {
    try {
      return tgApi_('sendMessage', {
        chat_id: String(chatId),
        text: text,
        disable_web_page_preview: true
      });
    } catch (err) {
      lastError = err;

      // 400/403 mean the request itself is wrong (bad chat id, bot blocked).
      // Retrying cannot help, so fail immediately with the real reason.
      if (err.telegramCode === 400 || err.telegramCode === 403) throw err;

      if (attempt < backoff.length) {
        var pause = err.retryAfter ? Math.min(err.retryAfter * 1000, 20000) : backoff[attempt];
        Utilities.sleep(pause);
      }
    }
  }
  throw lastError;
}

/**
 * Sends the parts of a report in order. If a later part fails after its
 * retries, the error names which part, so the Log makes it obvious that some
 * of the report did arrive.
 */
function sendTelegramParts_(chatId, parts) {
  for (var i = 0; i < parts.length; i++) {
    try {
      sendTelegramText_(chatId, parts[i]);
    } catch (err) {
      var where = parts.length > 1 ? ' (part ' + (i + 1) + ' of ' + parts.length + ')' : '';
      throw new Error(String(err.message || err) + where);
    }
    // A small gap keeps multi-part reports in order and away from rate limits.
    if (i < parts.length - 1) Utilities.sleep(400);
  }
  return parts.length;
}

// ---------------------------------------------------------------------------
// Functions you run by hand from the Apps Script editor
// ---------------------------------------------------------------------------

/**
 * RUN THIS to check your setup. Sends one short message to the configured chat.
 * If it arrives, your token and chat ID are both correct.
 */
function sendTestMessage() {
  var cfg = getConfig_();
  if (!cfg.chatId) {
    throw new Error('No chat ID configured yet. Run findMyChatId() first, or set it in the web app Settings tab.');
  }

  var when = isoStamp_(new Date(), cfg.timezone);
  sendTelegramText_(cfg.chatId, 'Daily Work Tracker test message.\nSent ' + when + ' (' + cfg.timezone + ').\nIf you can read this, your token and chat ID are correct.');

  logEvent_('test', 'Test message sent to chat ' + cfg.chatId, 1);
  return 'Sent. Check Telegram.';
}

/**
 * RUN THIS to find your chat ID. Message your bot once from your phone first
 * (say "hello"), then run this and read the result.
 */
function findMyChatId() {
  var updates = tgApi_('getUpdates', { limit: 20 });

  if (!updates || !updates.length) {
    var info = tgApi_('getWebhookInfo', {});
    if (info && info.url) {
      return 'No messages available because a webhook is active. Run deleteWebhook(), send your bot a message, run findMyChatId() again, then run setWebhook() to put it back.';
    }
    return 'No messages found. Open Telegram, send your bot any message, then run this again.';
  }

  var seen = {};
  var lines = [];
  updates.forEach(function (u) {
    var msg = u.message || u.edited_message || u.channel_post;
    if (!msg || !msg.chat) return;
    var id = String(msg.chat.id);
    if (seen[id]) return;
    seen[id] = true;
    var name = msg.chat.title || [msg.chat.first_name, msg.chat.last_name].filter(String).join(' ') || msg.chat.username || '';
    lines.push('chat ID ' + id + (name ? '  (' + name + ')' : ''));
  });

  var result = lines.length
    ? 'Your chat ID:\n' + lines.join('\n') + '\n\nPaste it into the Settings tab of the web app, or into the Config sheet under "chatId".'
    : 'Messages found but no chat could be read. Send your bot a plain text message and try again.';

  console.log(result);
  return result;
}

/**
 * RUN THIS after deploying the web app, to switch on the /report, /list, /done,
 * /note and /add commands. Paste your web app URL when prompted by SETUP.md.
 */
function setWebhook() {
  var url = getWebAppUrl_();
  if (!url) {
    throw new Error('I do not know this web app\'s address yet. Deploy it (SETUP.md step 9), then add a Script Property called WEB_APP_URL holding the /exec URL — see SETUP.md step 10.');
  }
  if (!/^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_\-]+\/exec$/.test(url)) {
    throw new Error('WEB_APP_URL should be the deployment URL ending in /exec, with no query string. Got: ' + url);
  }

  // The secret travels in the URL query string, not in the secret_token header.
  // Apps Script's doPost(e) cannot read request headers at all, but it does
  // give us e.parameter, so a query parameter is the only way to prove that a
  // request really came from Telegram and not from someone guessing the URL.
  var secret = getOrCreateWebhookSecret_();
  var result = tgApi_('setWebhook', {
    url: url + '?s=' + encodeURIComponent(secret),
    allowed_updates: ['message'],
    drop_pending_updates: true
  });

  logEvent_('webhook', 'Webhook registered.', 0);
  return 'Webhook set. Message your bot /help to try it. (' + JSON.stringify(result) + ')';
}

/** Saves the deployed web app URL, which setWebhook() needs. */
function setWebAppUrl(url) {
  var clean = String(url || '').trim();
  if (!/^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_\-]+\/exec$/.test(clean)) {
    throw new Error('That does not look like a web app URL. It should end in /exec, e.g. https://script.google.com/macros/s/AKfy.../exec');
  }
  PropertiesService.getScriptProperties().setProperty('WEB_APP_URL', clean);
  return 'Saved. Now run setWebhook().';
}

function getWebAppUrl_() {
  var stored = PropertiesService.getScriptProperties().getProperty('WEB_APP_URL');
  if (stored) return stored;
  try {
    return ScriptApp.getService().getUrl() || '';
  } catch (e) {
    return '';
  }
}

/**
 * A random secret Telegram echoes back on every webhook call, so doPost can
 * tell a real Telegram delivery from anyone else who finds the URL.
 */
function getOrCreateWebhookSecret_() {
  var props = PropertiesService.getScriptProperties();
  var secret = props.getProperty('TG_WEBHOOK_SECRET');
  if (!secret) {
    secret = Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '').slice(0, 8);
    props.setProperty('TG_WEBHOOK_SECRET', secret);
  }
  return secret;
}

/** Turns the two-way commands off again. */
function deleteWebhook() {
  tgApi_('deleteWebhook', { drop_pending_updates: false });
  logEvent_('webhook', 'Webhook removed.', 0);
  return 'Webhook removed. The scheduled 18:00 report is unaffected.';
}

/** Shows what Telegram thinks the webhook is, including its last error. */
function getWebhookInfo() {
  var info = tgApi_('getWebhookInfo', {});
  var text = JSON.stringify(info, null, 2);
  console.log(text);
  return text;
}
