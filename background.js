import {
  commitState,
  getState,
  initializeState,
  recordContentEvent,
  resetEmergencyStop,
  activateEmergencyStop,
  setAutoApprovePreference,
  setMonitoringPreference,
  toContentState,
  toPublicState,
  StorageRuleError
} from "./storage.js";

import {
  GEMINI_MATCH_PATTERN,
  MESSAGE_TYPES,
  isAllowedContentSender,
  isAllowedUiSender,
  parseContentMessage,
  parseUiMessage
} from "./validation.js";

const ALLOWED_UI_PAGES = new Set(["popup.html", "dashboard.html"]);
const TAB_MESSAGE_TIMEOUT_MS = 1500;
const WATCHDOG_ALARM_NAME = "gph-background-watchdog";
const WATCHDOG_PERIOD_MINUTES = 2;
const GEMINI_RELOAD_ALARM_NAME = "gph-gemini-page-reload";
const GEMINI_RELOAD_PERIOD_MINUTES = 3;
const WATCHDOG_SCAN_TIMEOUT_MS = 1200;
const WATCHDOG_FALLBACK_SCAN_TIMEOUT_MS = 600;
const WATCHDOG_FALLBACK_ACTIVATION_DELAY_MS = 300;
const WATCHDOG_FALLBACK_WINDOW_MS = 1600;
const WATCHDOG_FALLBACK_POLL_MS = 250;
const WATCHDOG_PENDING_RAF_MS = 1500;
const WATCHDOG_FALLBACK_BACKOFF_MS = 5 * 60 * 1000;
const WATCHDOG_FALLBACK_STORAGE_KEY = "gphWatchdogFallbackAttempts";

function success(data = {}) {
  return { ok: true, ...data };
}

function failure(code, message) {
  return { ok: false, error: { code, message } };
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function syncRepeatingAlarm(name, periodInMinutes, active) {
  try {
    if (!active) {
      await chrome.alarms.clear(name);
      return;
    }

    const existing = await chrome.alarms.get(name);
    if (existing && existing.periodInMinutes === periodInMinutes) {
      return;
    }

    if (existing) {
      await chrome.alarms.clear(name);
    }

    await chrome.alarms.create(name, {
      delayInMinutes: periodInMinutes,
      periodInMinutes
    });
  } catch (error) {
    console.warn(
      `Gemini Permission Helper: alarm "${name}" could not be updated.`,
      error
    );
  }
}

async function syncBackgroundAlarmsFromState(state) {
  const active = toPublicState(state).effective.autoApprovalActive === true;
  await Promise.all([
    syncRepeatingAlarm(
      WATCHDOG_ALARM_NAME,
      WATCHDOG_PERIOD_MINUTES,
      active
    ),
    syncRepeatingAlarm(
      GEMINI_RELOAD_ALARM_NAME,
      GEMINI_RELOAD_PERIOD_MINUTES,
      active
    )
  ]);
}

function initializeStorage() {
  return initializeState()
    .then(async (state) => {
      await syncBackgroundAlarmsFromState(state);
      return state;
    })
    .catch((error) => {
      console.error("Gemini Permission Helper: storage initialization failed.", error);
    });
}

let initializationTask = initializeStorage();

chrome.runtime.onInstalled.addListener(() => {
  initializationTask = initializeStorage();
});

chrome.runtime.onStartup.addListener(() => {
  initializationTask = initializeStorage();
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (!alarm) {
    return;
  }

  if (alarm.name === WATCHDOG_ALARM_NAME) {
    void requestWatchdogRun();
  } else if (alarm.name === GEMINI_RELOAD_ALARM_NAME) {
    void requestGeminiReload();
  }
});

function sendTabMessage(tabId, message, timeoutMs = TAB_MESSAGE_TIMEOUT_MS) {
  return new Promise((resolve) => {
    let settled = false;

    const finish = (value) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };

    const timer = setTimeout(() => finish(null), timeoutMs);

    try {
      chrome.tabs.sendMessage(tabId, message, (response) => {
        if (chrome.runtime.lastError) {
          finish(null);
          return;
        }
        finish(response ?? null);
      });
    } catch {
      finish(null);
    }
  });
}

function sendWatchdogScan(tabId, timeoutMs = WATCHDOG_SCAN_TIMEOUT_MS) {
  return new Promise((resolve) => {
    let settled = false;

    const finish = (value) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };

    const timer = setTimeout(
      () => finish({ kind: "timeout", result: null, error: "timeout" }),
      timeoutMs
    );

    try {
      chrome.tabs.sendMessage(
        tabId,
        { type: MESSAGE_TYPES.CONTENT_SCAN },
        (response) => {
          if (chrome.runtime.lastError) {
            const message = chrome.runtime.lastError.message || "";
            finish({
              kind:
                /Receiving end does not exist|Could not establish connection|No tab with id|The tab was closed/i.test(
                  message
                )
                  ? "no_receiver"
                  : "error",
              result: null,
              error: message
            });
            return;
          }

          if (
            !response ||
            response.ok !== true ||
            !response.result ||
            typeof response.result.status !== "string"
          ) {
            finish({ kind: "error", result: null, error: "invalid_response" });
            return;
          }

          finish({ kind: "response", result: response.result, error: null });
        }
      );
    } catch (error) {
      finish({
        kind: "error",
        result: null,
        error: error && typeof error.message === "string" ? error.message : "send_failed"
      });
    }
  });
}

async function isAutoApprovalActiveNow() {
  await initializationTask;
  const state = await getState();
  return toPublicState(state).effective.autoApprovalActive === true;
}

async function readFallbackAttempts() {
  try {
    const stored = await chrome.storage.session.get(WATCHDOG_FALLBACK_STORAGE_KEY);
    const raw = stored ? stored[WATCHDOG_FALLBACK_STORAGE_KEY] : null;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return {};
    }

    const now = Date.now();
    const attempts = {};
    for (const [key, value] of Object.entries(raw)) {
      if (
        /^\d+$/.test(key) &&
        Number.isSafeInteger(value) &&
        value > 0 &&
        now - value < WATCHDOG_FALLBACK_BACKOFF_MS
      ) {
        attempts[key] = value;
      }
    }
    return attempts;
  } catch {
    return {};
  }
}

async function updateFallbackAttempt(tabId, at) {
  try {
    const attempts = await readFallbackAttempts();
    const key = String(tabId);
    if (at === null) {
      delete attempts[key];
    } else {
      attempts[key] = at;
    }
    await chrome.storage.session.set({
      [WATCHDOG_FALLBACK_STORAGE_KEY]: attempts
    });
  } catch {
    // The watchdog still works without the short in-session backoff.
  }
}

async function waitForFallbackScan(tabId, windowMs = WATCHDOG_FALLBACK_WINDOW_MS) {
  const deadline = Date.now() + windowMs;
  let last = { kind: "timeout", result: null, error: "timeout" };

  while (Date.now() < deadline) {
    if (!(await isAutoApprovalActiveNow())) {
      return { kind: "paused", result: null, error: null };
    }

    const remaining = Math.max(100, deadline - Date.now());
    last = await sendWatchdogScan(
      tabId,
      Math.min(WATCHDOG_FALLBACK_SCAN_TIMEOUT_MS, remaining)
    );

    if (last.kind === "no_receiver") {
      return last;
    }

    if (last.kind === "response") {
      const status = last.result ? last.result.status : "";
      if (
        status === "clicked" ||
        status === "waiting" ||
        status === "click_failed" ||
        status === "suppressed" ||
        status === "observed" ||
        status === "paused" ||
        status === "ambiguous"
      ) {
        return last;
      }
    }

    const wait = Math.min(WATCHDOG_FALLBACK_POLL_MS, deadline - Date.now());
    if (wait > 0) {
      await delay(wait);
    }
  }

  return last;
}

async function attemptTabFallback(tab) {
  const tabId = tab.id;
  const windowId = tab.windowId;
  if (!Number.isInteger(windowId)) {
    return;
  }

  if (!(await isAutoApprovalActiveNow())) {
    return;
  }

  await updateFallbackAttempt(tabId, Date.now());

  let previousActiveId = null;
  try {
    const activeTabs = await chrome.tabs.query({ windowId, active: true });
    if (Array.isArray(activeTabs)) {
      const previous = activeTabs.find(
        (candidate) => Number.isInteger(candidate.id) && candidate.id !== tabId
      );
      previousActiveId = previous ? previous.id : null;
    }
  } catch {
    previousActiveId = null;
  }

  let previousWindowId = null;
  try {
    const focused = await chrome.windows.getLastFocused({ windowTypes: ["normal"] });
    if (Number.isInteger(focused && focused.id)) {
      previousWindowId = focused.id;
    }
  } catch {
    previousWindowId = null;
  }

  try {
    await chrome.tabs.update(tabId, { active: true });
  } catch {
    return;
  }

  let clicked = false;
  let responded = false;
  let focusedByUs = false;

  try {
    await delay(WATCHDOG_FALLBACK_ACTIVATION_DELAY_MS);
    let outcome = await waitForFallbackScan(tabId);

    if (
      outcome.kind !== "response" &&
      previousWindowId !== null &&
      previousWindowId !== windowId &&
      (await isAutoApprovalActiveNow())
    ) {
      try {
        await chrome.windows.update(windowId, { focused: true });
        focusedByUs = true;
        await delay(200);
        outcome = await waitForFallbackScan(tabId, 1200);
      } catch {
        focusedByUs = false;
      }
    }

    responded = outcome.kind === "response";
    clicked =
      responded &&
      outcome.result !== null &&
      outcome.result.status === "clicked";

    if (clicked) {
      await delay(250);
    }
  } finally {
    if (previousActiveId !== null) {
      try {
        const activeTabs = await chrome.tabs.query({ windowId, active: true });
        if (
          Array.isArray(activeTabs) &&
          activeTabs.length === 1 &&
          activeTabs[0].id === tabId
        ) {
          await chrome.tabs.update(previousActiveId, { active: true });
        }
      } catch {
        // The user may have closed or changed the tab while the fallback ran.
      }
    }

    if (
      focusedByUs &&
      previousWindowId !== null &&
      previousWindowId !== windowId
    ) {
      try {
        const focused = await chrome.windows.getLastFocused({ windowTypes: ["normal"] });
        if (focused && focused.id === windowId) {
          await chrome.windows.update(previousWindowId, { focused: true });
        }
      } catch {
        // Do not override focus if the user already changed windows.
      }
    }
  }

  if (responded) {
    await updateFallbackAttempt(tabId, null);
  }
}

function scanNeedsFallback(scan) {
  if (scan.kind === "timeout") {
    return true;
  }

  if (scan.kind !== "response" || !scan.result) {
    return false;
  }

  const pendingMs = scan.result.pendingRafForMs;
  if (Number.isFinite(pendingMs) && pendingMs >= WATCHDOG_PENDING_RAF_MS) {
    return true;
  }

  return (
    scan.result.promptCandidate === true &&
    (scan.result.status === "idle" ||
      scan.result.status === "none" ||
      scan.result.status === "not_ready" ||
      scan.result.status === "revealing" ||
      scan.result.status === "ambiguous")
  );
}

async function reloadGeminiTabs() {
  await initializationTask;
  const state = await getState();
  if (toPublicState(state).effective.autoApprovalActive !== true) {
    await syncRepeatingAlarm(
      GEMINI_RELOAD_ALARM_NAME,
      GEMINI_RELOAD_PERIOD_MINUTES,
      false
    );
    return;
  }

  let tabs;
  try {
    tabs = await chrome.tabs.query({ url: GEMINI_MATCH_PATTERN });
  } catch (error) {
    console.warn("Gemini Permission Helper: Gemini reload lookup failed.", error);
    return;
  }

  if (!Array.isArray(tabs)) {
    return;
  }

  for (const tab of tabs) {
    if (
      !Number.isInteger(tab.id) ||
      tab.id < 0 ||
      tab.discarded === true ||
      typeof tab.url !== "string" ||
      !tab.url.startsWith("https://gemini.google.com/")
    ) {
      continue;
    }

    try {
      await chrome.tabs.reload(tab.id);
    } catch (error) {
      console.warn(
        "Gemini Permission Helper: Gemini tab reload failed.",
        error
      );
    }
  }
}

let reloadTask = null;

function requestGeminiReload() {
  if (!reloadTask) {
    reloadTask = reloadGeminiTabs()
      .catch((error) => {
        console.warn("Gemini Permission Helper: Gemini reload task failed.", error);
      })
      .finally(() => {
        reloadTask = null;
      });
  }
  return reloadTask;
}

async function performWatchdog() {
  await initializationTask;
  const state = await getState();
  if (toPublicState(state).effective.autoApprovalActive !== true) {
    await syncBackgroundAlarmsFromState(state);
    return;
  }

  let tabs;
  try {
    tabs = await chrome.tabs.query({ url: GEMINI_MATCH_PATTERN });
  } catch (error) {
    console.warn("Gemini Permission Helper: watchdog tab lookup failed.", error);
    return;
  }

  if (!Array.isArray(tabs)) {
    return;
  }

  for (const tab of tabs) {
    if (!Number.isInteger(tab.id) || tab.id < 0) {
      continue;
    }

    const scan = await sendWatchdogScan(tab.id);
    if (!scanNeedsFallback(scan)) {
      continue;
    }

    if (
      tab.active !== false ||
      tab.status !== "complete" ||
      tab.discarded === true ||
      !Number.isInteger(tab.windowId)
    ) {
      continue;
    }

    let latest;
    try {
      latest = await chrome.tabs.get(tab.id);
    } catch {
      continue;
    }

    if (
      !latest ||
      latest.active !== false ||
      latest.status !== "complete" ||
      latest.discarded === true
    ) {
      continue;
    }

    const attempts = await readFallbackAttempts();
    const attemptedAt = attempts[String(tab.id)];
    if (
      Number.isSafeInteger(attemptedAt) &&
      attemptedAt > 0 &&
      Date.now() - attemptedAt < WATCHDOG_FALLBACK_BACKOFF_MS
    ) {
      continue;
    }

    await attemptTabFallback(latest);
  }
}

let watchdogTask = null;

function requestWatchdogRun() {
  if (!watchdogTask) {
    watchdogTask = performWatchdog()
      .catch((error) => {
        console.warn("Gemini Permission Helper: background watchdog failed.", error);
      })
      .finally(() => {
        watchdogTask = null;
      });
  }
  return watchdogTask;
}

async function getConnectionStatus() {
  try {
    const tabs = await chrome.tabs.query({ url: GEMINI_MATCH_PATTERN });
    const geminiTabs = Array.isArray(tabs) ? tabs : [];
    const versions = [];
    let connectedTabs = 0;

    await Promise.all(
      geminiTabs.map(async (tab) => {
        if (!Number.isInteger(tab.id)) {
          return;
        }

        const response = await sendTabMessage(tab.id, {
          type: MESSAGE_TYPES.CONTENT_PING
        });

        if (response && response.ok === true) {
          connectedTabs += 1;
          if (typeof response.version === "string") {
            versions.push(response.version);
          }
        }
      })
    );

    return {
      checked: true,
      geminiTabs: geminiTabs.length,
      connectedTabs,
      versions,
      guardedAutoApproval: true
    };
  } catch (error) {
    console.warn("Gemini Permission Helper: connection check failed.", error);
    return {
      checked: false,
      geminiTabs: 0,
      connectedTabs: 0,
      versions: [],
      guardedAutoApproval: true
    };
  }
}

async function broadcastContentState(state) {
  try {
    const tabs = await chrome.tabs.query({ url: GEMINI_MATCH_PATTERN });
    const geminiTabs = Array.isArray(tabs) ? tabs : [];
    const message = {
      type: MESSAGE_TYPES.CONTENT_STATE,
      state: toContentState(state)
    };

    await Promise.all(
      geminiTabs.map((tab) =>
        Number.isInteger(tab.id)
          ? sendTabMessage(tab.id, message, 800)
          : Promise.resolve(null)
      )
    );
  } catch (error) {
    console.warn("Gemini Permission Helper: state broadcast failed.", error);
  }
}

async function buildSnapshot() {
  await initializationTask;
  const [state, connection] = await Promise.all([
    getState(),
    getConnectionStatus()
  ]);

  return success({
    state: toPublicState(state),
    connection
  });
}

async function commitUiChange(transform) {
  await initializationTask;
  const nextState = await commitState(transform);
  void broadcastContentState(nextState);
  await syncBackgroundAlarmsFromState(nextState);
  const connection = await getConnectionStatus();

  return success({
    state: toPublicState(nextState),
    connection
  });
}

async function handleUiMessage(message) {
  switch (message.type) {
    case MESSAGE_TYPES.UI_GET_SNAPSHOT:
      return buildSnapshot();

    case MESSAGE_TYPES.UI_SET_MONITORING:
      return commitUiChange((state) =>
        setMonitoringPreference(state, message.enabled)
      );

    case MESSAGE_TYPES.UI_SET_AUTO_APPROVE:
      return commitUiChange((state) =>
        setAutoApprovePreference(state, message.enabled)
      );

    case MESSAGE_TYPES.UI_EMERGENCY_STOP:
      return commitUiChange((state) => activateEmergencyStop(state));

    case MESSAGE_TYPES.UI_RESET_EMERGENCY_STOP:
      return commitUiChange((state) => resetEmergencyStop(state));

    default:
      return failure("unsupported_message", "That control request is not supported.");
  }
}

async function handleContentMessage(message) {
  if (message.type === MESSAGE_TYPES.CONTENT_READY) {
    await initializationTask;
    const state = await getState();
    return success({
      state: toContentState(state)
    });
  }

  if (message.type === MESSAGE_TYPES.CONTENT_EVENT) {
    await initializationTask;
    const nextState = await commitState((state) =>
      recordContentEvent(state, {
        kind: message.kind,
        id: crypto.randomUUID(),
        at: Date.now()
      })
    );

    return success({
      state: toContentState(nextState)
    });
  }

  return failure("unsupported_message", "That observer message is not supported.");
}

async function routeMessage(message, sender) {
  if (
    isAllowedUiSender(sender, chrome.runtime.id, ALLOWED_UI_PAGES)
  ) {
    const parsed = parseUiMessage(message);
    if (!parsed) {
      return failure(
        "invalid_message",
        "That control request is not valid."
      );
    }
    return handleUiMessage(parsed);
  }

  if (isAllowedContentSender(sender, chrome.runtime.id)) {
    const parsed = parseContentMessage(message);
    if (!parsed) {
      return failure(
        "invalid_message",
        "That observer message is not valid."
      );
    }
    return handleContentMessage(parsed);
  }

  return failure("forbidden", "This sender is not allowed to use the extension.");
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  routeMessage(message, sender)
    .then((response) => {
      try {
        sendResponse(response);
      } catch {
        sendResponse(
          failure("internal_error", "The extension could not send a response.")
        );
      }
    })
    .catch((error) => {
      if (error instanceof StorageRuleError) {
        sendResponse(failure(error.code, error.message));
        return;
      }

      console.error("Gemini Permission Helper: request failed.", error);
      sendResponse(
        failure(
          "internal_error",
          "The extension could not complete that request. Please try again."
        )
      );
    });

  return true;
});
