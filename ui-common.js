import { MESSAGE_TYPES } from "./validation.js";

export class UiError extends Error {
  constructor(message, code = "ui_error") {
    super(message);
    this.name = "UiError";
    this.code = code;
  }
}

export function sendRuntimeMessage(message) {
  return new Promise((resolve, reject) => {
    if (!chrome.runtime || !chrome.runtime.id) {
      reject(
        new UiError(
          "The extension is not available. Reload it from chrome://extensions.",
          "runtime_unavailable"
        )
      );
      return;
    }

    try {
      chrome.runtime.sendMessage(message, (response) => {
        if (chrome.runtime.lastError) {
          reject(
            new UiError(
              "The extension service is unavailable. Reload the extension, then try again.",
              "runtime_unavailable"
            )
          );
          return;
        }
        resolve(response ?? null);
      });
    } catch {
      reject(
        new UiError(
          "This page is out of date. Close and reopen it, then try again.",
          "runtime_unavailable"
        )
      );
    }
  });
}

function unwrapSnapshotResponse(response) {
  if (!response || response.ok !== true) {
    const message =
      typeof response?.error?.message === "string" &&
      response.error.message.length > 0 &&
      response.error.message.length <= 300
        ? response.error.message
        : "The extension could not complete that request. Please try again.";

    throw new UiError(message, response?.error?.code || "request_failed");
  }

  if (
    !response.state ||
    typeof response.state !== "object" ||
    !response.connection ||
    typeof response.connection !== "object"
  ) {
    throw new UiError(
      "The extension returned an incomplete response. Reopen this window.",
      "invalid_response"
    );
  }

  return {
    state: response.state,
    connection: response.connection
  };
}

export async function loadSnapshot() {
  const response = await sendRuntimeMessage({
    type: MESSAGE_TYPES.UI_GET_SNAPSHOT
  });
  return unwrapSnapshotResponse(response);
}

export async function sendUiCommand(type, payload = {}) {
  const response = await sendRuntimeMessage({ ...payload, type });
  return unwrapSnapshotResponse(response);
}

export function openDashboardPage() {
  return new Promise((resolve, reject) => {
    try {
      chrome.tabs.create(
        { url: chrome.runtime.getURL("dashboard.html") },
        () => {
          if (chrome.runtime.lastError) {
            reject(
              new UiError(
                "Chrome could not open the dashboard. Please try again.",
                "open_failed"
              )
            );
            return;
          }
          resolve();
        }
      );
    } catch {
      reject(
        new UiError(
          "Chrome could not open the dashboard. Please try again.",
          "open_failed"
        )
      );
    }
  });
}

function pluralizeTabs(count) {
  return count === 1 ? "tab" : "tabs";
}

export function describeConnection(connection) {
  if (!connection || connection.checked !== true) {
    return {
      code: "unavailable",
      tone: "warning",
      title: "Connection status unavailable",
      detail: "The extension could not check open Gemini tabs. Try again in a moment."
    };
  }

  const geminiTabs = Number.isInteger(connection.geminiTabs)
    ? connection.geminiTabs
    : 0;
  const connectedTabs = Number.isInteger(connection.connectedTabs)
    ? connection.connectedTabs
    : 0;

  if (connectedTabs > 0) {
    return {
      code: "connected",
      tone: "success",
      title: "Gemini connected",
      detail:
        geminiTabs === connectedTabs && connectedTabs === 1
          ? "The helper script is active in your open Gemini tab."
          : `${connectedTabs} of ${geminiTabs} open Gemini ${pluralizeTabs(geminiTabs)} connected.`
    };
  }

  if (geminiTabs > 0) {
    return {
      code: "reload",
      tone: "warning",
      title: "Reload the Gemini tab",
      detail:
        "A Gemini tab is open, but the observer is not connected. Reload the tab, then check again."
    };
  }

  return {
    code: "no_tabs",
    tone: "neutral",
    title: "No Gemini tab connected",
    detail: "Open gemini.google.com in Chrome to start observing."
  };
}

export function getView(snapshot) {
  const state = snapshot?.state;
  const emergencyStop = state?.guard?.emergencyStop === true;
  const monitoringActive = state?.effective?.monitoringActive === true;
  const autoApprovalEnabled = state?.settings?.autoApproveEnabled === true;
  const autoApprovalActive = state?.effective?.autoApprovalActive === true;

  return {
    emergencyStop,
    monitoringActive,
    autoApprovalEnabled,
    autoApprovalActive,
    canChangeMonitoring: !emergencyStop,
    canChangeAutoApproval: !emergencyStop && monitoringActive,
    connection: describeConnection(snapshot?.connection)
  };
}

export function getUserMessage(error) {
  if (error instanceof UiError) {
    return error.message;
  }

  return "The extension could not complete that request. Please try again.";
}
