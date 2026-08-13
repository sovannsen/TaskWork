/**
 * Code.gs — the entry points: the web page, the Sheet menu, and every function
 * the browser is allowed to call.
 *
 * Everything the UI calls is named api* and follows one rule: it never throws.
 * It returns { ok: true, data: ... } or { ok: false, error: "plain English" }.
 * That way the page can always show something useful instead of failing
 * silently, and can never claim a save succeeded when it did not.
 */

// ---------------------------------------------------------------------------
// Web app
// ---------------------------------------------------------------------------

/**
 * Serves the tracker UI.
 *
 * Optional lock: if you set a Script Property called UI_ACCESS_KEY, the page
 * will only open at <your web app URL>?k=<that key>. Worth doing, because the
 * two-way Telegram commands require the deployment to be readable by "Anyone
 * with the link", and this stops a guessed link from showing your task list.
 */
function doGet(e) {
  var accessKey = PropertiesService.getScriptProperties().getProperty('UI_ACCESS_KEY');
  if (accessKey) {
    var supplied = e && e.parameter ? e.parameter.k : '';
    if (String(supplied) !== String(accessKey)) {
      return HtmlService.createHtmlOutput(
        '<div style="font:16px system-ui;padding:40px;text-align:center">' +
        '<h2>Not available</h2><p>This link is not complete.</p></div>'
      ).setTitle('Daily Work Tracker');
    }
  }

  var template = HtmlService.createTemplateFromFile('Index');

  // Hand the first load of data to the page inline, so it paints immediately
  // instead of waiting for a second round trip.
  try {
    template.boot = inlineJson_(apiBootstrap());
  } catch (err) {
    template.boot = inlineJson_({ ok: false, error: String(err && err.message ? err.message : err) });
  }

  return template.evaluate()
    .setTitle('Daily Work Tracker')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1, viewport-fit=cover');
}

/**
 * JSON for embedding inside an inline script block.
 *
 * Every "<" is escaped, because a task titled with a literal closing script tag
 * would otherwise end the script element early and break the whole page. Inside
 * JSON, "<" only ever appears within a string, where the escaped form means
 * exactly the same thing — so the data is unchanged, only the transport is
 * made safe.
 */
function inlineJson_(value) {
  return JSON.stringify(value).replace(/</g, '\\u003c');
}

/** Adds a menu inside the Sheet, so the common jobs need no code editor. */
function onOpen() {
  try {
    SpreadsheetApp.getUi()
      .createMenu('Daily Tracker')
      .addItem('Open tracker (web app URL)', 'showWebAppUrl')
      .addSeparator()
      .addItem('Send report now', 'menuSendNow')
      .addItem('Send test message', 'sendTestMessage')
      .addItem('Check schedule health', 'menuCheckSchedule')
      .addSeparator()
      .addItem('Set up / repair triggers', 'menuSetupTriggers')
      .addItem('Find my Telegram chat ID', 'menuFindChatId')
      .addToUi();
  } catch (e) {
    // onOpen also runs in contexts without a UI; ignore.
  }
}

function menuSendNow() { alertResult_(function () { var r = sendReportNow({}); return 'Sent ' + r.messages + ' message(s).'; }); }
function menuCheckSchedule() { alertResult_(checkScheduleNow); }
function menuSetupTriggers() { alertResult_(setupTriggers); }
function menuFindChatId() { alertResult_(findMyChatId); }

function showWebAppUrl() {
  var url = getWebAppUrl_();
  alertResult_(function () {
    return url ? 'Your tracker is at:\n\n' + url : 'Not deployed yet. See SETUP.md step 7 (Deploy > New deployment > Web app).';
  });
}

function alertResult_(fn) {
  var ui;
  try { ui = SpreadsheetApp.getUi(); } catch (e) { return; }
  try {
    ui.alert(String(fn()));
  } catch (err) {
    ui.alert('Problem: ' + String(err && err.message ? err.message : err));
  }
}

// ---------------------------------------------------------------------------
// Functions the browser calls with google.script.run
// ---------------------------------------------------------------------------

/** Wraps a server call so the UI always gets a predictable shape. */
function apiRun_(label, fn) {
  try {
    clearConfigCache_();
    return { ok: true, data: fn() };
  } catch (err) {
    var message = scrubSecrets_(String(err && err.message ? err.message : err));
    console.error(label + ' failed: ' + message);
    return { ok: false, error: message };
  }
}

/** Everything the page needs on first paint. */
function apiBootstrap() {
  return apiRun_('apiBootstrap', function () {
    initSheetsIfNeeded_();
    var cfg = getConfigCached_();
    var tz = cfg.timezone || DEFAULT_CONFIG.timezone;
    var todayIso = isoDate_(new Date(), tz);
    var tasks = readTasks_(tz);
    var status = getTriggerStatus_();

    return {
      today: todayIso,
      todayLabel: formatLongDate_(todayIso),
      timezone: tz,
      version: APP_VERSION,
      tasks: decorateTasks_(tasks, todayIso),
      config: publicConfig_(cfg),
      log: readLog_(10),
      health: {
        hasToken: hasTelegramToken_(),
        hasChatId: !!cfg.chatId,
        dailyTrigger: status.daily,
        hourlyTrigger: status.hourly,
        webAppUrl: getWebAppUrl_()
      }
    };
  });
}

/** Config as the browser is allowed to see it. No secrets pass through here. */
function publicConfig_(cfg) {
  return {
    heading: cfg.heading,
    sendTime: cfg.sendTime,
    timezone: cfg.timezone,
    weekdaysOnly: truthy_(cfg.weekdaysOnly),
    includeDone: truthy_(cfg.includeDone),
    chatId: cfg.chatId,
    enabled: truthy_(cfg.enabled),
    webhookEnabled: truthy_(cfg.webhookEnabled),
    subItemMode: cfg.subItemMode,
    catchUpHours: Number(cfg.catchUpHours) || 4,
    lastSent: cfg.lastSent
  };
}

function apiListTasks() {
  return apiRun_('apiListTasks', function () {
    var cfg = getConfigCached_();
    var todayIso = isoDate_(new Date(), cfg.timezone);
    return { today: todayIso, tasks: decorateTasks_(readTasks_(cfg.timezone), todayIso) };
  });
}

function apiCreateTask(payload) {
  return apiRun_('apiCreateTask', function () {
    var cfg = getConfigCached_();
    var task = createTask_(payload);
    return decorateTasks_([task], isoDate_(new Date(), cfg.timezone))[0];
  });
}

function apiUpdateTask(payload) {
  return apiRun_('apiUpdateTask', function () {
    var cfg = getConfigCached_();
    var task = updateTask_(payload);
    return decorateTasks_([task], isoDate_(new Date(), cfg.timezone))[0];
  });
}

function apiDeleteTask(id) {
  return apiRun_('apiDeleteTask', function () {
    return deleteTask_(id); // the raw snapshot, for Undo
  });
}

function apiRestoreTask(snapshot) {
  return apiRun_('apiRestoreTask', function () {
    var cfg = getConfigCached_();
    var task = restoreTask_(snapshot);
    return decorateTasks_([task], isoDate_(new Date(), cfg.timezone))[0];
  });
}

function apiGetHistory(taskId) {
  return apiRun_('apiGetHistory', function () {
    if (!taskId) throw new Error('No task was selected.');
    return readUpdatesForTask_(taskId);
  });
}

/** Saves settings. Changing the send time or timezone reinstalls the triggers. */
function apiSaveConfig(patch) {
  return apiRun_('apiSaveConfig', function () {
    if (!patch || typeof patch !== 'object') throw new Error('No settings were received.');

    var before = getConfigCached_();
    var clean = {};

    Object.keys(patch).forEach(function (key) {
      if (USER_EDITABLE_CONFIG.indexOf(key) === -1) return; // ignore anything internal
      var value = patch[key];

      switch (key) {
        case 'heading':
          clean.heading = stripControl_(clean_(value, LIMITS.heading));
          if (!clean.heading) throw new Error('The report heading cannot be empty.');
          break;
        case 'sendTime':
          parseHour_(value); // throws with a readable message if malformed
          clean.sendTime = normalizeSendTime_(value);
          break;
        case 'timezone':
          var tz = clean_(value, 64);
          if (!tz) throw new Error('The timezone cannot be empty.');
          // Reject anything Utilities cannot use, before it breaks the trigger.
          try { Utilities.formatDate(new Date(), tz, 'yyyy'); }
          catch (e) { throw new Error('"' + tz + '" is not a timezone Google recognises. Try Asia/Phnom_Penh.'); }
          clean.timezone = tz;
          break;
        case 'chatId':
          var chatId = clean_(value, LIMITS.chatId);
          if (chatId && !/^-?\d+$/.test(chatId)) {
            throw new Error('A Telegram chat ID is a number, like 123456789 or -1001234567890.');
          }
          clean.chatId = chatId;
          break;
        case 'catchUpHours':
          var hours = Number(value);
          if (!(hours >= 1 && hours <= 12)) throw new Error('The retry window must be between 1 and 12 hours.');
          clean.catchUpHours = String(Math.round(hours));
          break;
        case 'subItemMode':
          clean.subItemMode = String(value).toLowerCase() === 'open' ? 'open' : 'all';
          break;
        default:
          clean[key] = boolText_(value); // weekdaysOnly, includeDone, enabled, webhookEnabled
      }
    });

    var after = setConfig_(clean);
    clearConfigCache_();

    // The trigger is created with a fixed hour and timezone baked in, so it has
    // to be rebuilt when either of those changes — otherwise the setting would
    // look saved but the report would keep arriving at the old time.
    var rescheduled = false;
    if ((clean.sendTime && clean.sendTime !== before.sendTime) ||
        (clean.timezone && clean.timezone !== before.timezone)) {
      try {
        setupTriggers();
        rescheduled = true;
      } catch (e) {
        throw new Error('Settings saved, but the schedule could not be updated: ' + e.message);
      }
    }

    return { config: publicConfig_(after), rescheduled: rescheduled };
  });
}

/** Builds the report without sending it, for the preview panel. */
function apiPreviewReport(overrides) {
  return apiRun_('apiPreviewReport', function () {
    var report = composeReport_(overrides || {});
    return {
      text: report.text,
      parts: report.parts.length,
      characters: report.text.length,
      taskCount: report.taskCount
    };
  });
}

function apiSendNow(overrides) {
  return apiRun_('apiSendNow', function () {
    return sendReportNow(overrides || {});
  });
}

function apiGetLog(limit) {
  return apiRun_('apiGetLog', function () {
    return readLog_(Math.min(Number(limit) || 10, 50));
  });
}

function apiImportJson(jsonText, mode) {
  return apiRun_('apiImportJson', function () {
    return importFromJsonText(jsonText, mode);
  });
}

function apiExportJson() {
  return apiRun_('apiExportJson', function () {
    return exportAsJson();
  });
}

/**
 * Creates the tabs on first use only. getSheet_ is cheap when the tab already
 * exists (one lookup, no writes), so this is safe to call on every load.
 */
function initSheetsIfNeeded_() {
  tasksSheet_();
  updatesSheet_();
  configSheet_();
  logSheet_();
}
