import { MESSAGE_TYPES } from "./validation.js";
import {
  getView,
  getUserMessage,
  loadSnapshot,
  sendUiCommand
} from "./ui-common.js";

const POLL_INTERVAL_MS = 4000;

const elements = {
  versionLabel: document.getElementById("versionLabel"),
  emergencyBanner: document.getElementById("emergencyBanner"),
  errorBanner: document.getElementById("errorBanner"),
  connectionState: document.getElementById("connectionState"),
  connectionDot: document.getElementById("connectionDot"),
  connectionTitle: document.getElementById("connectionTitle"),
  connectionDetail: document.getElementById("connectionDetail"),
  checkAgain: document.getElementById("checkAgain"),
  monitoringSwitch: document.getElementById("monitoringSwitch"),
  monitoringState: document.getElementById("monitoringState"),
  monitoringDescription: document.getElementById("monitoringDescription"),
  autoApproveSwitch: document.getElementById("autoApproveSwitch"),
  autoApproveState: document.getElementById("autoApproveState"),
  autoApproveDescription: document.getElementById("autoApproveDescription"),
  emergencyHelp: document.getElementById("emergencyHelp"),
  emergencyButton: document.getElementById("emergencyButton"),
  emergencyButtonLabel: document.getElementById("emergencyButtonLabel"),
  feedback: document.getElementById("feedback"),
  statusObserver: document.getElementById("statusObserver"),
  statusObserverDetail: document.getElementById("statusObserverDetail"),
  statTotal: document.getElementById("statTotal"),
  statAuto: document.getElementById("statAuto"),
  statReview: document.getElementById("statReview"),
  statBlocked: document.getElementById("statBlocked"),
  activityList: document.getElementById("activityList"),
  activityEmpty: document.getElementById("activityEmpty")
};

const observerStatus = {
  connected: { label: "Connected", className: "pill pill-success" },
  reload: { label: "Reload needed", className: "pill pill-warning" },
  no_tabs: { label: "Waiting", className: "pill pill-neutral" },
  unavailable: { label: "Check failed", className: "pill pill-warning" }
};

let snapshot = null;
let view = null;
let busy = false;
let refreshing = false;
let requestToken = 0;
let feedbackTimer = 0;

function setError(message) {
  elements.errorBanner.textContent = message || "";
  elements.errorBanner.hidden = !message;
}

function hideFeedback() {
  clearTimeout(feedbackTimer);
  feedbackTimer = 0;
  elements.feedback.hidden = true;
  elements.feedback.textContent = "";
}

function showFeedback(message, tone = "success") {
  clearTimeout(feedbackTimer);
  elements.feedback.textContent = message;
  elements.feedback.dataset.tone = tone;
  elements.feedback.hidden = false;
  feedbackTimer = setTimeout(() => {
    elements.feedback.hidden = true;
  }, 6000);
}

function renderConnection() {
  if (!view) {
    return;
  }

  const connection = view.connection;
  elements.connectionTitle.textContent = connection.title;
  elements.connectionDetail.textContent = connection.detail;
  elements.connectionDot.className = `status-dot tone-${connection.tone}`;
  elements.connectionState.dataset.tone = connection.tone;

  const stageStatus = observerStatus[connection.code] || observerStatus.unavailable;
  elements.statusObserver.textContent = stageStatus.label;
  elements.statusObserver.className = stageStatus.className;
  elements.statusObserverDetail.textContent = connection.detail;
}

function renderControls() {
  const emergency = view?.emergencyStop === true;
  document.body.classList.toggle("has-emergency", emergency);
  elements.emergencyBanner.hidden = !emergency;
  elements.checkAgain.disabled = busy || refreshing;

  if (!view) {
    elements.monitoringSwitch.setAttribute("aria-checked", "false");
    elements.monitoringSwitch.disabled = true;
    elements.emergencyButton.disabled = true;
    return;
  }

  elements.monitoringSwitch.setAttribute(
    "aria-checked",
    String(view.monitoringActive)
  );
  elements.monitoringSwitch.disabled = busy || !view.canChangeMonitoring;
  elements.monitoringState.textContent = emergency
    ? "Paused"
    : view.monitoringActive
      ? "On"
      : "Off";
  elements.monitoringState.dataset.state = emergency
    ? "paused"
    : view.monitoringActive
      ? "on"
      : "off";
  elements.monitoringDescription.textContent = emergency
    ? "Paused by emergency stop. Reset it before changing this switch."
    : "Keeps the prompt watcher ready in your open Gemini tab.";

  elements.autoApproveSwitch.setAttribute(
    "aria-checked",
    String(view.autoApprovalEnabled)
  );
  elements.autoApproveSwitch.disabled = busy || !view.canChangeAutoApproval;

  if (emergency) {
    elements.autoApproveState.textContent = "Off";
    elements.autoApproveState.dataset.state = "off";
    elements.autoApproveDescription.textContent =
      "Automatic approval is switched off by emergency stop.";
  } else if (view.autoApprovalEnabled && view.autoApprovalActive) {
    elements.autoApproveState.textContent = "On";
    elements.autoApproveState.dataset.state = "on";
    elements.autoApproveDescription.textContent =
      "Clicks only the verified Allow button for Gemini's Browser request, once per prompt. Prompts already open when enabled are left for you.";
  } else if (view.autoApprovalEnabled) {
    elements.autoApproveState.textContent = "Waiting";
    elements.autoApproveState.dataset.state = "waiting";
    elements.autoApproveDescription.textContent =
      "Monitoring is off. Automatic approval will not click while monitoring is paused.";
  } else {
    elements.autoApproveState.textContent = "Off";
    elements.autoApproveState.dataset.state = "off";
    elements.autoApproveDescription.textContent = view.monitoringActive
      ? "Clicks only the verified Allow button for Gemini's Browser request, once per prompt. Prompts already open when enabled are left for you."
      : "Turn monitoring on before changing automatic approval.";
  }

  elements.emergencyButton.disabled = busy;
  elements.emergencyButton.classList.toggle("is-reset", emergency);
  elements.emergencyButtonLabel.textContent = emergency
    ? "Reset emergency stop"
    : "Emergency stop";
  elements.emergencyHelp.textContent = emergency
    ? "Monitoring resumes after an explicit reset. Automatic approval stays off until you turn it on later."
    : "Immediately pause all extension activity. Your Gemini tabs are left untouched.";
}

function safeCount(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

function renderStats() {
  const stats = snapshot?.state?.stats || {};
  elements.statTotal.textContent = String(safeCount(stats.totalDetected));
  elements.statAuto.textContent = String(safeCount(stats.autoHandled));
  elements.statReview.textContent = String(safeCount(stats.needsReview));
  elements.statBlocked.textContent = String(safeCount(stats.blocked));
}

function formatActivityTime(value) {
  if (!Number.isSafeInteger(value) || value < 0) {
    return "Unknown time";
  }

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return "Unknown time";
  }

  try {
    return new Intl.DateTimeFormat(undefined, {
      dateStyle: "medium",
      timeStyle: "short"
    }).format(date);
  } catch {
    return date.toLocaleString();
  }
}

function activityOutcome(entry) {
  if (entry?.outcome === "approved") {
    return { key: "approved", label: "Approved" };
  }

  if (entry?.outcome === "blocked") {
    return { key: "blocked", label: "Blocked" };
  }

  return { key: "manual", label: "Needs review" };
}

function renderActivity() {
  const entries = Array.isArray(snapshot?.state?.activity)
    ? snapshot.state.activity.slice(0, 20)
    : [];

  elements.activityList.replaceChildren();
  elements.activityList.hidden = entries.length === 0;
  elements.activityEmpty.hidden = entries.length > 0;

  for (const entry of entries) {
    if (!entry || typeof entry !== "object") {
      continue;
    }

    const outcome = activityOutcome(entry);
    const item = document.createElement("article");
    item.className = `activity-item is-${outcome.key}`;

    const marker = document.createElement("span");
    marker.className = "activity-marker";
    marker.setAttribute("aria-hidden", "true");

    const copy = document.createElement("div");
    copy.className = "activity-copy";

    const heading = document.createElement("div");
    heading.className = "activity-heading";

    const title = document.createElement("strong");
    title.textContent =
      typeof entry.title === "string" && entry.title.length > 0
        ? entry.title.slice(0, 140)
        : "Prompt activity";

    const time = document.createElement("time");
    time.textContent = formatActivityTime(entry.at);
    if (Number.isSafeInteger(entry.at) && entry.at >= 0) {
      const parsed = new Date(entry.at);
      if (!Number.isNaN(parsed.getTime())) {
        time.dateTime = parsed.toISOString();
      }
    }

    const detail = document.createElement("p");
    detail.textContent =
      typeof entry.detail === "string" && entry.detail.length > 0
        ? entry.detail.slice(0, 320)
        : "No further details are available.";

    const badge = document.createElement("span");
    badge.className = "activity-badge";
    badge.textContent = outcome.label;

    heading.append(title, time);
    copy.append(heading, detail);
    item.append(marker, copy, badge);
    elements.activityList.append(item);
  }
}

function render() {
  renderConnection();
  renderControls();
  renderStats();
  renderActivity();
}

async function refresh({ quiet = false } = {}) {
  if (busy) {
    return;
  }

  const token = ++requestToken;
  if (!quiet) {
    refreshing = true;
    render();
  }

  try {
    const next = await loadSnapshot();
    if (token !== requestToken) {
      return;
    }

    snapshot = next;
    view = getView(next);
    setError("");
  } catch (error) {
    if (token !== requestToken) {
      return;
    }

    if (!snapshot) {
      elements.connectionTitle.textContent = "Extension unavailable";
      elements.connectionDetail.textContent =
        "Reload the extension from chrome://extensions, then reopen this dashboard.";
      elements.connectionDot.className = "status-dot tone-warning";
      elements.connectionState.dataset.tone = "warning";
      elements.statusObserver.textContent = "Unavailable";
      elements.statusObserver.className = "pill pill-warning";
      elements.statusObserverDetail.textContent =
        "The dashboard could not reach the extension service.";
      elements.monitoringState.textContent = "Unavailable";
    }

    setError(getUserMessage(error));
  } finally {
    if (token === requestToken) {
      refreshing = false;
      render();
    }
  }
}

async function runCommand(command, successMessage) {
  if (busy) {
    return;
  }

  busy = true;
  refreshing = false;
  requestToken += 1;
  hideFeedback();
  setError("");
  render();

  try {
    const next = await command();
    snapshot = next;
    view = getView(next);
    showFeedback(successMessage);
  } catch (error) {
    setError(getUserMessage(error));
  } finally {
    busy = false;
    render();
  }
}

async function toggleMonitoring() {
  if (!view || busy || !view.canChangeMonitoring) {
    return;
  }

  const enabled = !view.monitoringActive;
  await runCommand(
    () =>
      sendUiCommand(MESSAGE_TYPES.UI_SET_MONITORING, {
        enabled
      }),
    enabled ? "Monitoring is on." : "Monitoring is off."
  );
}

async function toggleAutoApproval() {
  if (!view || busy || !view.canChangeAutoApproval) {
    return;
  }

  const enabled = !view.autoApprovalEnabled;
  await runCommand(
    () =>
      sendUiCommand(MESSAGE_TYPES.UI_SET_AUTO_APPROVE, {
        enabled
      }),
    enabled
      ? "Automatic approval is on for future Browser prompts. A prompt already open is left for you."
      : "Automatic approval is off."
  );
}

async function handleEmergencyAction() {
  if (!view || busy) {
    return;
  }

  const stopping = !view.emergencyStop;
  await runCommand(
    () =>
      sendUiCommand(
        stopping
          ? MESSAGE_TYPES.UI_EMERGENCY_STOP
          : MESSAGE_TYPES.UI_RESET_EMERGENCY_STOP
      ),
    stopping
      ? "Emergency stop activated. All extension activity is paused."
      : "Emergency stop cleared. Monitoring resumed; automatic approval stays off."
  );
}

elements.monitoringSwitch.addEventListener("click", () => {
  void toggleMonitoring();
});

elements.autoApproveSwitch.addEventListener("click", () => {
  void toggleAutoApproval();
});

elements.emergencyButton.addEventListener("click", () => {
  void handleEmergencyAction();
});

elements.checkAgain.addEventListener("click", () => {
  void refresh();
});

setInterval(() => {
  if (!document.hidden && !busy) {
    void refresh({ quiet: true });
  }
}, POLL_INTERVAL_MS);

document.addEventListener("visibilitychange", () => {
  if (!document.hidden && !busy) {
    void refresh({ quiet: true });
  }
});

elements.versionLabel.textContent = chrome.runtime.getManifest().version;
render();
void refresh();
