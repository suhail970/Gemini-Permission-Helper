export const GEMINI_ORIGIN = "https://gemini.google.com";
export const GEMINI_MATCH_PATTERN = `${GEMINI_ORIGIN}/*`;

export const MESSAGE_TYPES = Object.freeze({
  UI_GET_SNAPSHOT: "ui:getSnapshot",
  UI_SET_MONITORING: "ui:setMonitoring",
  UI_SET_AUTO_APPROVE: "ui:setAutoApprove",
  UI_EMERGENCY_STOP: "ui:emergencyStop",
  UI_RESET_EMERGENCY_STOP: "ui:resetEmergencyStop",
  CONTENT_READY: "content:ready",
  CONTENT_PING: "content:ping",
  CONTENT_STATE: "content:state",
  CONTENT_SCAN: "content:scan",
  CONTENT_EVENT: "content:event"
});

export const CONTENT_EVENT_KINDS = Object.freeze([
  "detected",
  "approved",
  "unresolved",
  "click_failed",
  "suppressed"
]);

const CONTENT_VERSION_PATTERN = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/;

export function isPlainObject(value) {
  return Object.prototype.toString.call(value) === "[object Object]";
}

function hasOnlyKeys(value, allowedKeys) {
  return Object.keys(value).every((key) => allowedKeys.includes(key));
}

export function isGeminiUrl(value, geminiOrigin = GEMINI_ORIGIN) {
  if (typeof value !== "string" || value.length === 0 || value.length > 4096) {
    return false;
  }

  try {
    const url = new URL(value);
    const expected = new URL(geminiOrigin);
    return (
      url.protocol === "https:" &&
      url.origin === expected.origin &&
      url.username === "" &&
      url.password === ""
    );
  } catch {
    return false;
  }
}

export function parseUiMessage(message) {
  if (!isPlainObject(message) || typeof message.type !== "string") {
    return null;
  }

  switch (message.type) {
    case MESSAGE_TYPES.UI_GET_SNAPSHOT:
    case MESSAGE_TYPES.UI_EMERGENCY_STOP:
    case MESSAGE_TYPES.UI_RESET_EMERGENCY_STOP:
      return hasOnlyKeys(message, ["type"]) ? { type: message.type } : null;

    case MESSAGE_TYPES.UI_SET_MONITORING:
    case MESSAGE_TYPES.UI_SET_AUTO_APPROVE:
      if (
        hasOnlyKeys(message, ["type", "enabled"]) &&
        typeof message.enabled === "boolean"
      ) {
        return { type: message.type, enabled: message.enabled };
      }
      return null;

    default:
      return null;
  }
}

export function parseContentMessage(message) {
  if (!isPlainObject(message) || typeof message.type !== "string") {
    return null;
  }

  if (message.type === MESSAGE_TYPES.CONTENT_READY) {
    if (
      !hasOnlyKeys(message, ["type", "version"]) ||
      typeof message.version !== "string" ||
      message.version.length > 32 ||
      !CONTENT_VERSION_PATTERN.test(message.version)
    ) {
      return null;
    }

    return { type: message.type, version: message.version };
  }

  if (message.type === MESSAGE_TYPES.CONTENT_EVENT) {
    if (
      !hasOnlyKeys(message, ["type", "kind"]) ||
      typeof message.kind !== "string" ||
      !CONTENT_EVENT_KINDS.includes(message.kind)
    ) {
      return null;
    }

    return { type: message.type, kind: message.kind };
  }

  return null;
}

export function isAllowedUiSender(sender, extensionId, allowedPages) {
  if (
    typeof extensionId !== "string" ||
    extensionId.length === 0 ||
    !(allowedPages instanceof Set) ||
    !isPlainObject(sender) ||
    sender.id !== extensionId ||
    typeof sender.url !== "string"
  ) {
    return false;
  }

  let url;
  try {
    url = new URL(sender.url);
  } catch {
    return false;
  }

  if (
    url.protocol !== "chrome-extension:" ||
    url.hostname !== extensionId ||
    url.username !== "" ||
    url.password !== ""
  ) {
    return false;
  }

  const page = url.pathname.startsWith("/")
    ? url.pathname.slice(1)
    : url.pathname;

  return allowedPages.has(page);
}

export function isAllowedContentSender(
  sender,
  extensionId,
  geminiOrigin = GEMINI_ORIGIN
) {
  if (
    typeof extensionId !== "string" ||
    extensionId.length === 0 ||
    !isPlainObject(sender) ||
    sender.id !== extensionId ||
    !isPlainObject(sender.tab) ||
    !Number.isInteger(sender.tab.id) ||
    sender.tab.id < 0
  ) {
    return false;
  }

  if (sender.origin !== geminiOrigin) {
    return false;
  }

  return isGeminiUrl(sender.url, geminiOrigin);
}
