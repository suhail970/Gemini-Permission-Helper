import test from "node:test";
import assert from "node:assert/strict";

import { describeConnection, getView } from "../ui-common.js";

test("connection descriptions explain connected, stale, missing and unknown states", () => {
  assert.deepEqual(
    describeConnection({
      checked: true,
      geminiTabs: 1,
      connectedTabs: 1,
      observeOnly: true
    }),
    {
      code: "connected",
      tone: "success",
      title: "Gemini connected",
      detail: "The helper script is active in your open Gemini tab."
    }
  );

  const partial = describeConnection({
    checked: true,
    geminiTabs: 3,
    connectedTabs: 2
  });
  assert.equal(partial.code, "connected");
  assert.equal(partial.tone, "success");
  assert.equal(partial.detail, "2 of 3 open Gemini tabs connected.");

  const reload = describeConnection({
    checked: true,
    geminiTabs: 1,
    connectedTabs: 0
  });
  assert.equal(reload.code, "reload");
  assert.equal(reload.tone, "warning");
  assert.equal(reload.title, "Reload the Gemini tab");

  const noTabs = describeConnection({
    checked: true,
    geminiTabs: 0,
    connectedTabs: 0
  });
  assert.equal(noTabs.code, "no_tabs");
  assert.equal(noTabs.tone, "neutral");
  assert.equal(noTabs.title, "No Gemini tab connected");

  const unavailable = describeConnection({ checked: false });
  assert.equal(unavailable.code, "unavailable");
  assert.equal(unavailable.tone, "warning");
  assert.equal(unavailable.title, "Connection status unavailable");
});

test("view model derives monitoring and emergency controls from effective state", () => {
  const connection = {
    checked: true,
    geminiTabs: 1,
    connectedTabs: 1
  };

  const normal = getView({
    state: {
      guard: { emergencyStop: false },
      effective: { monitoringActive: true }
    },
    connection
  });
  assert.equal(normal.emergencyStop, false);
  assert.equal(normal.monitoringActive, true);
  assert.equal(normal.autoApprovalEnabled, false);
  assert.equal(normal.autoApprovalActive, false);
  assert.equal(normal.canChangeMonitoring, true);
  assert.equal(normal.canChangeAutoApproval, true);
  assert.equal(normal.connection.code, "connected");

  const stopped = getView({
    state: {
      guard: { emergencyStop: true },
      effective: { monitoringActive: false, autoApprovalActive: false }
    },
    connection
  });
  assert.equal(stopped.emergencyStop, true);
  assert.equal(stopped.monitoringActive, false);
  assert.equal(stopped.canChangeMonitoring, false);
  assert.equal(stopped.canChangeAutoApproval, false);

  const inactive = getView({
    state: {
      guard: { emergencyStop: false },
      effective: { monitoringActive: false, autoApprovalActive: false }
    },
    connection
  });
  assert.equal(inactive.emergencyStop, false);
  assert.equal(inactive.monitoringActive, false);
  assert.equal(inactive.canChangeMonitoring, true);
  assert.equal(inactive.canChangeAutoApproval, false);
});

test("view model reports automatic approval on and waiting states", () => {
  const connection = {
    checked: true,
    geminiTabs: 1,
    connectedTabs: 1
  };

  const active = getView({
    state: {
      settings: { autoApproveEnabled: true },
      guard: { emergencyStop: false },
      effective: { monitoringActive: true, autoApprovalActive: true }
    },
    connection
  });
  assert.equal(active.autoApprovalEnabled, true);
  assert.equal(active.autoApprovalActive, true);
  assert.equal(active.canChangeAutoApproval, true);

  const waiting = getView({
    state: {
      settings: { autoApproveEnabled: true },
      guard: { emergencyStop: false },
      effective: { monitoringActive: false, autoApprovalActive: false }
    },
    connection
  });
  assert.equal(waiting.autoApprovalEnabled, true);
  assert.equal(waiting.autoApprovalActive, false);
  assert.equal(waiting.canChangeAutoApproval, false);

  const stopped = getView({
    state: {
      settings: { autoApproveEnabled: true },
      guard: { emergencyStop: true },
      effective: { monitoringActive: false, autoApprovalActive: false }
    },
    connection
  });
  assert.equal(stopped.autoApprovalEnabled, true);
  assert.equal(stopped.autoApprovalActive, false);
  assert.equal(stopped.canChangeAutoApproval, false);
});
