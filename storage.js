export const STORAGE_KEY = "gphState";
export const SCHEMA_VERSION = 2;
export const HISTORY_LIMIT = 200;
export const RULE_LIMIT = 100;

const EVENT_KINDS = new Set([
  "detected",
  "approved",
  "unresolved",
  "click_failed",
  "suppressed"
]);
const ACTIVITY_ID_PATTERN = /^[A-Za-z0-9_-]{1,80}$/;

export const DEFAULT_SETTINGS = Object.freeze({
  monitoringEnabled: true,
  autoApproveEnabled: false
});

export const DEFAULT_GUARD = Object.freeze({
  emergencyStop: false
});

export const DEFAULT_STATS = Object.freeze({
  totalDetected: 0,
  autoHandled: 0,
  needsReview: 0,
  blocked: 0
});

export class StorageRuleError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "StorageRuleError";
    this.code = code;
  }
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function nonNegativeInteger(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

function normalizeSettings(value) {
  const source = Object.prototype.toString.call(value) === "[object Object]"
    ? value
    : {};

  return {
    monitoringEnabled:
      typeof source.monitoringEnabled === "boolean"
        ? source.monitoringEnabled
        : DEFAULT_SETTINGS.monitoringEnabled,
    autoApproveEnabled:
      typeof source.autoApproveEnabled === "boolean"
        ? source.autoApproveEnabled
        : DEFAULT_SETTINGS.autoApproveEnabled
  };
}

function normalizeGuard(value) {
  const source = Object.prototype.toString.call(value) === "[object Object]"
    ? value
    : {};

  return {
    emergencyStop: source.emergencyStop === true
  };
}

function normalizeStats(value) {
  const source = Object.prototype.toString.call(value) === "[object Object]"
    ? value
    : {};

  return {
    totalDetected: nonNegativeInteger(source.totalDetected),
    autoHandled: nonNegativeInteger(source.autoHandled),
    needsReview: nonNegativeInteger(source.needsReview),
    blocked: nonNegativeInteger(source.blocked)
  };
}

function normalizeRules(value) {
  const source = Object.prototype.toString.call(value) === "[object Object]"
    ? value
    : {};

  if (!Array.isArray(source.items)) {
    return { version: 1, items: [] };
  }

  return {
    version: 1,
    items: source.items
      .filter((item) => Object.prototype.toString.call(item) === "[object Object]")
      .slice(0, RULE_LIMIT)
      .map((item) => clone(item))
  };
}

function normalizeActivity(value) {
  if (!Array.isArray(value)) {
    return [];
  }

  return value
    .filter((item) => Object.prototype.toString.call(item) === "[object Object]")
    .slice(0, HISTORY_LIMIT)
    .map((item) => clone(item));
}

export function createDefaultState() {
  return {
    schemaVersion: SCHEMA_VERSION,
    settings: { ...DEFAULT_SETTINGS },
    guard: { ...DEFAULT_GUARD },
    stats: { ...DEFAULT_STATS },
    rules: { version: 1, items: [] },
    activity: []
  };
}

export function normalizeState(value) {
  const source = Object.prototype.toString.call(value) === "[object Object]"
    ? value
    : {};

  const settings = normalizeSettings(source.settings);
  const guard = normalizeGuard(source.guard);

  if (guard.emergencyStop) {
    settings.autoApproveEnabled = false;
  }

  return {
    schemaVersion: SCHEMA_VERSION,
    settings,
    guard,
    stats: normalizeStats(source.stats),
    rules: normalizeRules(source.rules),
    activity: normalizeActivity(source.activity)
  };
}

export function setMonitoringPreference(state, enabled) {
  if (typeof enabled !== "boolean") {
    throw new StorageRuleError(
      "invalid_enabled",
      "The monitoring setting must be true or false."
    );
  }

  const next = normalizeState(state);

  if (next.guard.emergencyStop) {
    throw new StorageRuleError(
      "emergency_stop_active",
      "Reset emergency stop before changing monitoring."
    );
  }

  next.settings.monitoringEnabled = enabled;
  return next;
}

export function setAutoApprovePreference(state, enabled) {
  if (typeof enabled !== "boolean") {
    throw new StorageRuleError(
      "invalid_enabled",
      "The automatic approval setting must be true or false."
    );
  }

  const next = normalizeState(state);

  if (next.guard.emergencyStop) {
    throw new StorageRuleError(
      "emergency_stop_active",
      "Reset emergency stop before changing automatic approval."
    );
  }

  next.settings.autoApproveEnabled = enabled;
  return next;
}

export function activateEmergencyStop(state) {
  const next = normalizeState(state);
  next.guard.emergencyStop = true;
  next.settings.autoApproveEnabled = false;
  return next;
}

export function resetEmergencyStop(state) {
  const next = normalizeState(state);
  next.guard.emergencyStop = false;
  next.settings.autoApproveEnabled = false;
  return next;
}

export function toPublicState(state) {
  const normalized = normalizeState(state);
  const monitoringActive =
    normalized.settings.monitoringEnabled &&
    !normalized.guard.emergencyStop;
  const autoApprovalActive =
    monitoringActive && normalized.settings.autoApproveEnabled;

  return {
    schemaVersion: normalized.schemaVersion,
    stage: "stage-2",
    capabilities: {
      detection: true,
      automaticApproval: true,
      history: true
    },
    settings: { ...normalized.settings },
    guard: { ...normalized.guard },
    effective: {
      monitoringActive,
      autoApprovalActive
    },
    stats: { ...normalized.stats },
    activity: normalized.activity.map((entry) => clone(entry))
  };
}

export function toContentState(state) {
  const normalized = normalizeState(state);
  const monitoringActive =
    normalized.settings.monitoringEnabled &&
    !normalized.guard.emergencyStop;

  return {
    settings: {
      monitoringEnabled: normalized.settings.monitoringEnabled,
      autoApproveEnabled: normalized.settings.autoApproveEnabled
    },
    guard: {
      emergencyStop: normalized.guard.emergencyStop
    },
    effective: {
      monitoringActive,
      autoApprovalActive:
        monitoringActive && normalized.settings.autoApproveEnabled
    }
  };
}

const ACTIVITY_COPY = Object.freeze({
  approved: Object.freeze({
    outcome: "approved",
    title: "Allow clicked automatically",
    detail: "Allow was clicked and the verified Gemini Browser prompt closed."
  }),
  unresolved: Object.freeze({
    outcome: "needs_review",
    title: "Prompt still showing - retrying",
    detail:
      "Allow was clicked several times, but the prompt has not closed yet. Automatic approval will keep trying. You can also check Gemini manually."
  }),
  click_failed: Object.freeze({
    outcome: "needs_review",
    title: "Allow was not clicked",
    detail:
      "The prompt changed or was not ready at the last check. Automatic approval will try again."
  }),
  suppressed: Object.freeze({
    outcome: "needs_review",
    title: "Prompt left for you",
    detail:
      "A prompt was already showing when automatic approval became active, so it was not clicked."
  })
});

function incrementStat(value) {
  return value < Number.MAX_SAFE_INTEGER ? value + 1 : value;
}

export function recordContentEvent(state, event) {
  const next = normalizeState(state);
  const keys =
    event && Object.prototype.toString.call(event) === "[object Object]"
      ? Object.keys(event)
      : [];

  if (
    keys.length !== 3 ||
    !keys.includes("kind") ||
    !keys.includes("id") ||
    !keys.includes("at") ||
    typeof event.kind !== "string" ||
    !EVENT_KINDS.has(event.kind) ||
    typeof event.id !== "string" ||
    !ACTIVITY_ID_PATTERN.test(event.id) ||
    !Number.isSafeInteger(event.at) ||
    event.at < 0
  ) {
    throw new StorageRuleError(
      "invalid_event",
      "The prompt event is not valid."
    );
  }

  if (event.kind === "detected") {
    next.stats.totalDetected = incrementStat(next.stats.totalDetected);
    return next;
  }

  if (event.kind === "approved") {
    next.stats.autoHandled = incrementStat(next.stats.autoHandled);
  } else {
    next.stats.needsReview = incrementStat(next.stats.needsReview);
  }

  const copy = ACTIVITY_COPY[event.kind];
  next.activity = [
    {
      id: event.id,
      at: event.at,
      kind: event.kind,
      outcome: copy.outcome,
      title: copy.title,
      detail: copy.detail
    },
    ...next.activity
  ].slice(0, HISTORY_LIMIT);

  return next;
}

async function readRawState() {
  const stored = await chrome.storage.local.get(STORAGE_KEY);
  return stored[STORAGE_KEY];
}

let writeQueue = Promise.resolve();

function enqueueWrite(task) {
  const run = writeQueue.then(task);
  writeQueue = run.catch(() => {});
  return run;
}

export async function initializeState() {
  return enqueueWrite(async () => {
    const raw = await readRawState();
    const normalized = normalizeState(raw);

    if (JSON.stringify(raw) !== JSON.stringify(normalized)) {
      await chrome.storage.local.set({ [STORAGE_KEY]: normalized });
    }

    return normalized;
  });
}

export async function getState() {
  return normalizeState(await readRawState());
}

export async function commitState(transform) {
  if (typeof transform !== "function") {
    throw new StorageRuleError(
      "invalid_transform",
      "A state update function is required."
    );
  }

  return enqueueWrite(async () => {
    const raw = await readRawState();
    const current = normalizeState(raw);
    const transformed = transform(clone(current));
    const next = normalizeState(transformed);

    if (JSON.stringify(next) !== JSON.stringify(current)) {
      await chrome.storage.local.set({ [STORAGE_KEY]: next });
    }

    return next;
  });
}
