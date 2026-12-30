import { MESSAGE_TYPES } from "./validation.js";
import {
  getView,
  getUserMessage,
  loadSnapshot,
  openDashboardPage,
  sendUiCommand
} from "./ui-common.js";

const elements = {
  versionLabel: document.getElementById("versionLabel"),
  emergencyBanner: document.getElementById("emergencyBanner"),
  errorBanner: document.getElementById("errorBanner"),
  connectionCard: document.getElementById("connectionCard"),
  connectionDot: document.getElementById("connectionDot"),
  connectionTitle: document.getElementById("connectionTitle"),
  connectionDetail: document.getElementById("connectionDetail"),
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
  openDashboard: document.getElementById("openDashboard")
};

let snapshot = null;
let view = null;
let busy = false;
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
  }, 5000);
}

function renderConnection() {
  if (!view) {
    return;
  }

  const connection = view.connection;
  elements.connectionTitle.textContent = connection.title;
  elements.connectionDetail.textContent = connection.detail;
  elements.connectionDot.className = `status-dot tone-${connection.tone}`;
  elements.connectionCard.dataset.tone = connection.tone;
}

function renderControls() {
  const emergency = view?.emergencyStop === true;
  document.body.classList.toggle("has-emergency", emergency);
  elements.emergencyBanner.hidden = !emergency;

  if (!view) {
    elements.monitoringSwitch.setAttribute("aria-checked", "false");
    elements.monitoringSwitch.disabled = true;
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
    : "Watches for Gemini's Browser confirmation prompt.";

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
      "Clicks the verified Allow button for Gemini's Browser request, including prompts already open.";
  } else if (view.autoApprovalEnabled) {
    elements.autoApproveState.textContent = "Waiting";
    elements.autoApproveState.dataset.state = "waiting";
    elements.autoApproveDescription.textContent =
      "Monitoring is off. Automatic approval will not click while monitoring is paused.";
  } else {
    elements.autoApproveState.textContent = "Off";
    elements.autoApproveState.dataset.state = "off";
    elements.autoApproveDescription.textContent = view.monitoringActive
      ? "Clicks the verified Allow button for Gemini's Browser request, including prompts already open."
      : "Turn monitoring on to change automatic approval.";
  }

  elements.emergencyButton.disabled = busy;
  elements.emergencyButton.classList.toggle("is-reset", emergency);
  elements.emergencyButtonLabel.textContent = emergency
    ? "Reset emergency stop"
    : "Emergency stop";
  elements.emergencyHelp.textContent = emergency
    ? "Reset to resume monitoring. Automatic approval stays off."
    : "Pause all extension activity immediately. Resetting never turns automatic approval back on.";
}

function render() {
  renderConnection();
  renderControls();
}

async function refresh() {
  const token = ++requestToken;

  try {
    const next = await loadSnapshot();
    if (token !== requestToken) {
      return;
    }

    snapshot = next;
    view = getView(next);
    setError("");
    render();
  } catch (error) {
    if (token !== requestToken) {
      return;
    }

    if (!snapshot) {
      elements.connectionTitle.textContent = "Extension unavailable";
      elements.connectionDetail.textContent =
        "Close and reopen this popup. If it still fails, reload the extension.";
      elements.connectionDot.className = "status-dot tone-warning";
      elements.connectionCard.dataset.tone = "warning";
      elements.monitoringState.textContent = "Unavailable";
    }

    setError(getUserMessage(error));
    render();
  }
}

async function runCommand(command, successMessage) {
  if (busy) {
    return;
  }

  busy = true;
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
      ? "Automatic approval is on for future Browser prompts."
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

async function handleOpenDashboard() {
  setError("");
  try {
    await openDashboardPage();
  } catch (error) {
    setError(getUserMessage(error));
  }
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

elements.openDashboard.addEventListener("click", () => {
  void handleOpenDashboard();
});

elements.versionLabel.textContent = chrome.runtime.getManifest().version;
render();
void refresh();
