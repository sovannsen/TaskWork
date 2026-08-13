/**
 * Scheduler.gs — the time-driven send, and the logic that keeps it honest.
 *
 * HOW THE SCHEDULE WORKS
 * ----------------------
 * Two triggers are installed, and both call the same guarded function:
 *
 *   1. A daily trigger at hour 18 in Asia/Phnom_Penh. Google fires these at a
 *      random minute inside the hour, so the report lands somewhere between
 *      18:00 and 18:59. That is expected and fine.
 *
 *   2. An hourly trigger acting as a safety net. If the daily trigger fails —
 *      Telegram down, a transient Google error — the hourly one retries during
 *      the next few hours (catchUpHours) and the report still goes out the same
 *      day, just later. Without it, one failure means a whole missed day.
 *
 * WHY THAT IS SAFE (idempotency)
 * ------------------------------
 * Two triggers calling the same function would normally mean two reports. It
 * does not here, because of two guards:
 *
 *   - `lastSent` in the Config tab holds the yyyy-MM-dd of the last CONFIRMED
 *     successful send. Any run that finds lastSent === today returns
 *     immediately. This is checked before any message is sent.
 *
 *   - `lastSent` is written ONLY after Telegram has confirmed the send. If the
 *     send throws, lastSent is untouched, so the next run correctly tries
 *     again. A failure can never mark the day as done.
 *
 * A script lock wraps the whole thing, so the hourly trigger, the daily trigger
 * and a manual "Send now" can never overlap — one waits or gives up.
 */

/** Handler for the daily 18:00 trigger. */
function runScheduledSend() {
  return sendDailyReportGuarded_('daily-trigger');
}

/** Handler for the hourly safety-net trigger. */
function runCatchUpSend() {
  return sendDailyReportGuarded_('hourly-catchup');
}

/**
 * Decides whether this run should send. Pure apart from reading the clock, so
 * the decision table is easy to follow and to test.
 * Returns { send: boolean, reason: string }.
 */
function shouldSendNow_(cfg, now, source) {
  if (!truthy_(cfg.enabled)) {
    return { send: false, reason: 'disabled' };
  }

  var tz = cfg.timezone || DEFAULT_CONFIG.timezone;
  var todayIso = isoDate_(now, tz);

  if (truthy_(cfg.weekdaysOnly) && isWeekendIso_(todayIso)) {
    return { send: false, reason: 'weekend' };
  }

  // The idempotency guard. Already sent today — do nothing, whichever trigger
  // this is and however many times it fires.
  if (cfg.lastSent === todayIso) {
    return { send: false, reason: 'already-sent' };
  }

  var currentHour = Number(Utilities.formatDate(now, tz, 'H'));
  var sendHour = parseHour_(cfg.sendTime);

  if (currentHour < sendHour) {
    return { send: false, reason: 'too-early' };
  }

  // The hourly net only stays open for a few hours after the send time, so a
  // long outage cannot deliver yesterday's report at 3am.
  if (source === 'hourly-catchup') {
    var windowHours = Number(cfg.catchUpHours);
    if (!(windowHours > 0)) windowHours = 4;
    if (currentHour >= sendHour + windowHours) {
      return { send: false, reason: 'catch-up-window-closed' };
    }
  }

  return { send: true, reason: 'due' };
}

/**
 * The guarded scheduled send. Takes the lock, checks every gate, and only then
 * sends. Safe to call as often as you like.
 */
function sendDailyReportGuarded_(source) {
  var lock = LockService.getScriptLock();

  // Wait briefly rather than queueing: if another run holds the lock it is
  // already doing this exact work, so there is nothing for us to do.
  if (!lock.tryLock(20000)) {
    return { sent: false, reason: 'busy' };
  }

  try {
    clearConfigCache_();
    var cfg = getConfigCached_();
    var tz = cfg.timezone || DEFAULT_CONFIG.timezone;
    var now = new Date();
    var todayIso = isoDate_(now, tz);

    var decision = shouldSendNow_(cfg, now, source);
    if (!decision.send) {
      // These are the normal quiet outcomes (weekend, already sent, too early).
      // They are not logged, because the hourly trigger would otherwise write
      // 20+ noise rows a day and bury the entries that matter.
      return { sent: false, reason: decision.reason };
    }

    var result = performSend_(cfg, todayIso, source, {});

    // Housekeeping on the one run a day that actually sends.
    try {
      var archived = archiveOldDone_(todayIso);
      if (archived) logEvent_('archive', 'Archived ' + archived + ' finished task(s) older than ' + (cfg.archiveAfterDays || 30) + ' days.', 0);
    } catch (archiveErr) {
      logEvent_('archive-error', String(archiveErr && archiveErr.message ? archiveErr.message : archiveErr), 0);
    }

    return result;
  } catch (err) {
    // performSend_ already logged the detail; this catches anything else.
    console.error('sendDailyReportGuarded_ failed: ' + err);
    return { sent: false, reason: 'error', error: String(err && err.message ? err.message : err) };
  } finally {
    lock.releaseLock();
  }
}

/**
 * Builds and sends the report, then records the outcome.
 *
 * The order here is deliberate: send first, and only write lastSent after
 * Telegram has confirmed every part. If anything throws, lastSent keeps its old
 * value and today is recorded as missed, so the next run retries.
 */
function performSend_(cfg, todayIso, source, overrides) {
  var report = composeReport_(overrides || {});
  var parts = report.parts.slice();

  // If earlier days failed, tell me about them on this successful run. Appended
  // after the report so the report itself always comes first.
  var missed = parseMissedDays_(cfg.missedDays).filter(function (d) { return d !== todayIso; });
  if (missed.length) {
    parts.push('Heads up: the daily report did not go out on ' +
      missed.map(formatLongDate_).join(', ') + '. ' +
      'Those days were missed because Telegram could not be reached. Nothing was lost — the tasks are all still in the tracker.');
  }

  try {
    var count = sendTelegramParts_(cfg.chatId, parts);

    // Confirmed delivered. Now it is safe to mark the day done.
    setConfig_({
      lastSent: todayIso,
      missedDays: '',
      lastListIds: JSON.stringify(report.ids)
    });
    clearConfigCache_();

    logEvent_('success', 'Sent ' + report.taskCount + ' task(s) in ' + count + ' message(s) [' + source + '].', count);
    return { sent: true, reason: 'sent', messages: count, taskCount: report.taskCount, text: report.text };

  } catch (err) {
    var message = String(err && err.message ? err.message : err);

    // Record the miss so the next successful run can report it. Scheduled runs
    // only — a failed manual send is visible on screen straight away.
    if (source !== 'manual') {
      var updated = parseMissedDays_(cfg.missedDays);
      if (updated.indexOf(todayIso) === -1) updated.push(todayIso);
      setConfig_({ missedDays: updated.slice(-10).join(',') });
      clearConfigCache_();
    }

    logEvent_('failed', message + ' [' + source + ']', 0);
    throw new Error(message);
  }
}

function parseMissedDays_(value) {
  return String(value || '')
    .split(',')
    .map(function (s) { return s.trim(); })
    .filter(isIsoDate_);
}

/**
 * Manual send, used by the "Send now" button and the /report command.
 *
 * By design this does NOT mark the day as sent, so testing the button at
 * lunchtime still leaves the 18:00 report to go out normally. Pass
 * markAsSent: true when you deliberately want it to replace today's send.
 */
function sendReportNow(overrides) {
  overrides = overrides || {};
  var lock = LockService.getScriptLock();

  if (!lock.tryLock(20000)) {
    throw new Error('A scheduled send is running right now. Try again in a few seconds.');
  }

  try {
    clearConfigCache_();
    var cfg = getConfigCached_();
    var tz = cfg.timezone || DEFAULT_CONFIG.timezone;
    var todayIso = isoDate_(new Date(), tz);

    if (!cfg.chatId) {
      throw new Error('No chat ID is set. Open Settings and paste your Telegram chat ID first.');
    }

    var report = composeReport_(overrides);
    var count = sendTelegramParts_(cfg.chatId, report.parts);

    var patch = { lastListIds: JSON.stringify(report.ids) };
    if (truthy_(overrides.markAsSent)) patch.lastSent = todayIso;
    setConfig_(patch);
    clearConfigCache_();

    logEvent_('manual', 'Sent ' + report.taskCount + ' task(s) in ' + count + ' message(s).' +
      (truthy_(overrides.markAsSent) ? ' Counted as today\'s scheduled send.' : ''), count);

    return { sent: true, messages: count, taskCount: report.taskCount, text: report.text };
  } catch (err) {
    logEvent_('manual-failed', String(err && err.message ? err.message : err), 0);
    throw err;
  } finally {
    lock.releaseLock();
  }
}

// ---------------------------------------------------------------------------
// Trigger installation
// ---------------------------------------------------------------------------

/**
 * RUN THIS ONCE after pasting the code, and again any time you change the send
 * time or timezone.
 *
 * It deletes every trigger this project owns before creating the new ones, so
 * running it ten times leaves exactly two triggers, never twenty.
 */
function setupTriggers() {
  var cfg = getConfig_();
  var tz = cfg.timezone || DEFAULT_CONFIG.timezone;
  var hour = parseHour_(cfg.sendTime); // throws on a malformed sendTime

  // Remove first. This is what makes re-running safe.
  var existing = ScriptApp.getProjectTriggers();
  for (var i = 0; i < existing.length; i++) {
    ScriptApp.deleteTrigger(existing[i]);
  }

  // Primary: once a day, at hour `hour`, in the configured timezone.
  ScriptApp.newTrigger('runScheduledSend')
    .timeBased()
    .atHour(hour)
    .everyDays(1)
    .inTimezone(tz)
    .create();

  // Safety net: every hour. The guards inside decide whether to act.
  ScriptApp.newTrigger('runCatchUpSend')
    .timeBased()
    .everyHours(1)
    .create();

  var summary = 'Triggers installed: a daily send at about ' + cfg.sendTime + ' ' + tz +
    ', plus an hourly retry for the ' + (cfg.catchUpHours || 4) + ' hours after it. ' +
    'Removed ' + existing.length + ' old trigger(s).';
  logEvent_('setup', summary, 0);
  return summary;
}

/** Removes all triggers. The web UI keeps working; only the automatic send stops. */
function removeTriggers() {
  var triggers = ScriptApp.getProjectTriggers();
  for (var i = 0; i < triggers.length; i++) ScriptApp.deleteTrigger(triggers[i]);
  logEvent_('setup', 'All triggers removed.', 0);
  return 'Removed ' + triggers.length + ' trigger(s). The scheduled report will no longer be sent.';
}

/** What the Settings panel shows about the schedule. */
function getTriggerStatus_() {
  var triggers = ScriptApp.getProjectTriggers();
  var daily = false, hourly = false;

  for (var i = 0; i < triggers.length; i++) {
    var fn = triggers[i].getHandlerFunction();
    if (fn === 'runScheduledSend') daily = true;
    if (fn === 'runCatchUpSend') hourly = true;
  }
  return { daily: daily, hourly: hourly, count: triggers.length };
}

/**
 * A dry run you can use from the editor: reports what the next scheduled run
 * would decide to do right now, without sending anything.
 */
function checkScheduleNow() {
  var cfg = getConfig_();
  var now = new Date();
  var tz = cfg.timezone || DEFAULT_CONFIG.timezone;
  var decision = shouldSendNow_(cfg, now, 'daily-trigger');
  var status = getTriggerStatus_();

  var explanation = {
    'disabled': 'Sending is switched off (Config: enabled = FALSE).',
    'weekend': 'It is the weekend and weekdaysOnly is TRUE.',
    'already-sent': 'Today\'s report has already gone out (Config: lastSent = ' + cfg.lastSent + ').',
    'too-early': 'It is before the send time of ' + cfg.sendTime + '.',
    'catch-up-window-closed': 'The retry window for today has closed.',
    'due': 'A report would be sent right now.'
  }[decision.reason] || decision.reason;

  var lines = [
    'Local time now:   ' + isoStamp_(now, tz) + ' (' + tz + ')',
    'Send time:        ' + cfg.sendTime,
    'Enabled:          ' + boolText_(cfg.enabled),
    'Weekdays only:    ' + boolText_(cfg.weekdaysOnly),
    'Last sent:        ' + (cfg.lastSent || 'never'),
    'Chat ID set:      ' + (cfg.chatId ? 'yes' : 'NO — the send will fail'),
    'Bot token set:    ' + (hasTelegramToken_() ? 'yes' : 'NO — the send will fail'),
    'Daily trigger:    ' + (status.daily ? 'installed' : 'MISSING — run setupTriggers()'),
    'Hourly retry:     ' + (status.hourly ? 'installed' : 'MISSING — run setupTriggers()'),
    '',
    'Right now: ' + explanation
  ];

  var text = lines.join('\n');
  console.log(text);
  return text;
}
