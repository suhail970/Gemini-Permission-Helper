import test from "node:test";
import assert from "node:assert/strict";

import {
  HISTORY_LIMIT,
  RULE_LIMIT,
  SCHEMA_VERSION,
  StorageRuleError,
  activateEmergencyStop,
  createDefaultState,
  normalizeState,
  recordContentEvent,
  resetEmergencyStop,
  setAutoApprovePreference,
  setMonitoringPreference,
  toContentState,
  toPublicState
} from "../storage.js";

test("new installs start with safe Stage 2 defaults and automatic approval off", () => {
  const state = createDefaultState();

  assert.deepEqual(state, {
    schemaVersion: SCHEMA_VERSION,
    settings: {
      monitoringEnabled: true,
      autoApproveEnabled: false
    },
    guard: {
      emergencyStop: false
    },
    stats: {
      totalDetected: 0,
      autoHandled: 0,
      needsReview: 0,
      blocked: 0
    },
    rules: {
      version: 1,
      items: []
    },
    activity: []
  });

  state.settings.monitoringEnabled = false;
  assert.equal(createDefaultState().settings.monitoringEnabled, true);
});

test("normalization repairs malformed values and enforces emergency-stop safety", () => {
  const state = normalizeState({
    settings: {
      monitoringEnabled: "not-a-boolean",
      autoApproveEnabled: true
    },
    guard: {
      emergencyStop: true
    },
    stats: {
      totalDetected: -4,
      autoHandled: "7",
      needsReview: 2.5,
      blocked: 1.5
    },
    rules: {
      items: "not-an-array"
    },
    activity: "not-an-array"
  });

  assert.equal(state.settings.monitoringEnabled, true);
  assert.equal(state.settings.autoApproveEnabled, false);
  assert.equal(state.guard.emergencyStop, true);
  assert.deepEqual(state.stats, {
    totalDetected: 0,
    autoHandled: 0,
    needsReview: 0,
    blocked: 0
  });
  assert.deepEqual(state.rules, { version: 1, items: [] });
  assert.deepEqual(state.activity, []);
});

test("normalization repairs non-object state and caps stored collections", () => {
  assert.deepEqual(normalizeState(null), createDefaultState());
  assert.deepEqual(normalizeState("broken"), createDefaultState());

  const rules = Array.from({ length: RULE_LIMIT + 15 }, (_, index) => ({
    id: `rule-${index}`
  }));
  const activity = Array.from({ length: HISTORY_LIMIT + 25 }, (_, index) => ({
    id: `event-${index}`
  }));

  const state = normalizeState({
    rules: { items: rules },
    activity
  });

  assert.equal(state.rules.items.length, RULE_LIMIT);
  assert.equal(state.activity.length, HISTORY_LIMIT);
  assert.equal(state.stats.totalDetected, 0);
});

test("monitoring preference changes are validated and blocked during emergency stop", () => {
  const initial = createDefaultState();
  const turnedOff = setMonitoringPreference(initial, false);

  assert.equal(turnedOff.settings.monitoringEnabled, false);
  assert.equal(initial.settings.monitoringEnabled, true);
  assert.equal(
    setMonitoringPreference(turnedOff, true).settings.monitoringEnabled,
    true
  );

  assert.throws(
    () => setMonitoringPreference(initial, "false"),
    (error) =>
      error instanceof StorageRuleError && error.code === "invalid_enabled"
  );

  const stopped = activateEmergencyStop(initial);
  assert.throws(
    () => setMonitoringPreference(stopped, false),
    (error) =>
      error instanceof StorageRuleError &&
      error.code === "emergency_stop_active"
  );
});

test("emergency stop latches, disables automatic approval, and reset keeps it off", () => {
  const armed = createDefaultState();
  armed.settings.autoApproveEnabled = true;

  const stopped = activateEmergencyStop(armed);
  assert.equal(stopped.guard.emergencyStop, true);
  assert.equal(stopped.settings.autoApproveEnabled, false);
  assert.equal(stopped.settings.monitoringEnabled, true);
  assert.equal(armed.guard.emergencyStop, false);

  const reset = resetEmergencyStop(stopped);
  assert.equal(reset.guard.emergencyStop, false);
  assert.equal(reset.settings.autoApproveEnabled, false);
  assert.equal(reset.settings.monitoringEnabled, true);

  const monitoringOff = setMonitoringPreference(createDefaultState(), false);
  const stoppedWhileOff = activateEmergencyStop(monitoringOff);
  const resetWhileOff = resetEmergencyStop(stoppedWhileOff);
  assert.equal(resetWhileOff.settings.monitoringEnabled, false);
  assert.equal(resetWhileOff.settings.autoApproveEnabled, false);
});

test("automatic approval preference is validated and blocked during emergency stop", () => {
  const initial = createDefaultState();
  const enabled = setAutoApprovePreference(initial, true);

  assert.equal(enabled.settings.autoApproveEnabled, true);
  assert.equal(initial.settings.autoApproveEnabled, false);
  assert.equal(
    setAutoApprovePreference(enabled, false).settings.autoApproveEnabled,
    false
  );

  assert.throws(
    () => setAutoApprovePreference(initial, "true"),
    (error) =>
      error instanceof StorageRuleError && error.code === "invalid_enabled"
  );

  const stopped = activateEmergencyStop(enabled);
  assert.throws(
    () => setAutoApprovePreference(stopped, true),
    (error) =>
      error instanceof StorageRuleError &&
      error.code === "emergency_stop_active"
  );
});

test("public state reports effective values for Stage 2 guarded approval", () => {
  const normal = toPublicState(createDefaultState());
  assert.equal(normal.stage, "stage-2");
  assert.deepEqual(normal.capabilities, {
    detection: true,
    automaticApproval: true,
    history: true
  });
  assert.deepEqual(normal.effective, {
    monitoringActive: true,
    autoApprovalActive: false
  });

  const armed = toPublicState(clientAutoOn());
  assert.equal(armed.settings.autoApproveEnabled, true);
  assert.equal(armed.effective.autoApprovalActive, true);

  const monitoringOff = toPublicState(
    setMonitoringPreference(createDefaultState(), false)
  );
  assert.equal(monitoringOff.settings.monitoringEnabled, false);
  assert.equal(monitoringOff.effective.monitoringActive, false);

  const waiting = toPublicState({
    ...createDefaultState(),
    settings: { monitoringEnabled: false, autoApproveEnabled: true }
  });
  assert.equal(waiting.settings.autoApproveEnabled, true);
  assert.equal(waiting.effective.autoApprovalActive, false);

  const stopped = toPublicState(activateEmergencyStop(clientAutoOn()));
  assert.equal(stopped.guard.emergencyStop, true);
  assert.equal(stopped.settings.monitoringEnabled, true);
  assert.equal(stopped.settings.autoApproveEnabled, false);
  assert.equal(stopped.effective.monitoringActive, false);
  assert.equal(stopped.effective.autoApprovalActive, false);
});

test("content state exposes only narrow approval fields", () => {
  const content = toContentState(createDefaultState());

  assert.deepEqual(content, {
    settings: {
      monitoringEnabled: true,
      autoApproveEnabled: false
    },
    guard: {
      emergencyStop: false
    },
    effective: {
      monitoringActive: true,
      autoApprovalActive: false
    }
  });

  assert.equal("rules" in content, false);
  assert.equal("activity" in content, false);
  assert.equal("stats" in content, false);

  const armed = toContentState(clientAutoOn());
  assert.equal(armed.effective.autoApprovalActive, true);

  const stopped = toContentState(activateEmergencyStop(clientAutoOn()));
  assert.equal(stopped.effective.monitoringActive, false);
  assert.equal(stopped.effective.autoApprovalActive, false);
  assert.equal(stopped.guard.emergencyStop, true);
});

test("content events update counters and safe activity copy without storing prompt text", () => {
  let state = createDefaultState();

  state = recordContentEvent(state, {
    kind: "detected",
    id: "event-1",
    at: 100
  });
  state = recordContentEvent(state, {
    kind: "approved",
    id: "event-2",
    at: 200
  });
  state = recordContentEvent(state, {
    kind: "unresolved",
    id: "event-3",
    at: 300
  });

  assert.deepEqual(state.stats, {
    totalDetected: 1,
    autoHandled: 1,
    needsReview: 1,
    blocked: 0
  });
  assert.equal(state.activity.length, 2);
  assert.equal(state.activity[0].kind, "unresolved");
  assert.equal(state.activity[0].outcome, "needs_review");
  assert.equal(state.activity[1].kind, "approved");
  assert.equal(state.activity[1].outcome, "approved");
  assert.equal(JSON.stringify(state.activity).includes("event-1"), false);

  const safeState = recordContentEvent(state, {
    kind: "suppressed",
    id: "event-4",
    at: 400
  });
  assert.equal(safeState.stats.needsReview, 2);
  assert.equal(safeState.stats.totalDetected, 1);
  assert.equal(state.activity.length, 2);

  const invalidEvents = [
    null,
    {},
    { kind: "unknown", id: "event-5", at: 500 },
    { kind: "approved", id: "", at: 500 },
    { kind: "approved", id: "has space", at: 500 },
    { kind: "approved", id: "event-5", at: -1 },
    { kind: "approved", id: "event-5", at: 1.5 },
    { kind: "approved", id: "event-5", at: 500, title: "injected" }
  ];

  for (const event of invalidEvents) {
    assert.throws(
      () => recordContentEvent(state, event),
      (error) =>
        error instanceof StorageRuleError && error.code === "invalid_event",
      JSON.stringify(event)
    );
  }
});

test("activity history stays capped when events arrive", () => {
  let state = createDefaultState();

  for (let index = 0; index < HISTORY_LIMIT + 5; index += 1) {
    state = recordContentEvent(state, {
      kind: "approved",
      id: `event-${index}`,
      at: index
    });
  }

  assert.equal(state.activity.length, HISTORY_LIMIT);
  assert.equal(state.stats.autoHandled, HISTORY_LIMIT + 5);
  assert.equal(state.activity[0].id, `event-${HISTORY_LIMIT + 4}`);
});

function clientAutoOn() {
  return setAutoApprovePreference(createDefaultState(), true);
}
