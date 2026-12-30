import test from "node:test";
import assert from "node:assert/strict";

import "../prompt-controller.js";

const { createPromptController, DEFAULT_VERIFY_DELAY_MS } =
  globalThis.GPHPromptController;

function matchedPrompt(token, ready = true, needsScroll = false) {
  return {
    status: "matched",
    tokens: [token],
    prompt: Object.freeze({
      token,
      ready,
      needsScroll,
      allowButton: Object.freeze({})
    })
  };
}

function ambiguousPrompts(...tokens) {
  return { status: "ambiguous", prompt: null, tokens };
}

function makeHarness(overrides = {}) {
  const calls = { find: 0, click: 0, reveal: 0, reports: [] };
  let clock = overrides.now ?? 1000;
  let state = {
    monitoringActive: true,
    autoApprovalActive: true,
    ...(overrides.state || {})
  };
  let result = overrides.result ?? { status: "none", prompt: null, tokens: [] };
  let clickResult = overrides.clickResult ?? true;
  let clickThrows = overrides.clickThrows === true;
  let findThrows = overrides.findThrows === true;
  let reportThrows = overrides.reportThrows === true;
  let revealResult = overrides.revealResult ?? true;
  let revealThrows = overrides.revealThrows === true;

  const controller = createPromptController({
    getState: () => state,
    findPrompt: () => {
      calls.find += 1;
      if (findThrows) {
        throw new Error("find failed");
      }
      return result;
    },
    revealPrompt: () => {
      calls.reveal += 1;
      if (revealThrows) {
        throw new Error("reveal failed");
      }
      return revealResult;
    },
    clickAllow: () => {
      calls.click += 1;
      if (clickThrows) {
        throw new Error("click failed");
      }
      return clickResult;
    },
    report: (kind) => {
      if (reportThrows) {
        throw new Error("report failed");
      }
      calls.reports.push(kind);
    },
    now: () => clock,
    verifyDelayMs: overrides.verifyDelayMs ?? 100
  });

  return {
    controller,
    calls,
    scan: () => controller.scan(),
    setState(patch) {
      state = { ...state, ...patch };
    },
    setResult(next) {
      result = next;
    },
    advance(ms) {
      clock += ms;
    },
    setClick(next) {
      clickResult = next;
      clickThrows = false;
    },
    setFindThrows(value) {
      findThrows = value;
    },
    setReportThrows(value) {
      reportThrows = value;
    }
  };
}

test("controller exposes its frozen API and validates callbacks", () => {
  assert.equal(DEFAULT_VERIFY_DELAY_MS, 2200);
  assert.equal(Object.isFrozen(globalThis.GPHPromptController), true);

  assert.throws(
    () => createPromptController({}),
    (error) => error instanceof TypeError
  );

  const callbacks = {
    getState: () => ({}),
    findPrompt: () => ({ status: "none", prompt: null, tokens: [] }),
    clickAllow: () => false,
    report: () => {}
  };

  for (const delay of [-1, NaN, Infinity, "100"]) {
    assert.throws(
      () => createPromptController({ ...callbacks, verifyDelayMs: delay }),
      (error) => error instanceof TypeError
    );
  }

  assert.throws(
    () => createPromptController({ ...callbacks, revealPrompt: "no" }),
    (error) => error instanceof TypeError
  );
});

test("controller clicks an already-visible exact prompt as soon as auto approval is active", () => {
  const harness = makeHarness({ result: matchedPrompt("prompt-1") });

  assert.deepEqual(harness.scan(), {
    status: "clicked",
    token: "prompt-1"
  });
  assert.equal(harness.calls.click, 1);
  assert.deepEqual(harness.calls.reports, ["detected"]);
});

test("controller observes while auto is off and clicks the same prompt when enabled", () => {
  const harness = makeHarness({
    state: { autoApprovalActive: false },
    result: matchedPrompt("prompt-1")
  });

  assert.deepEqual(harness.scan(), {
    status: "observed",
    token: "prompt-1"
  });
  assert.equal(harness.calls.click, 0);
  assert.deepEqual(harness.calls.reports, ["detected"]);

  harness.advance(50);
  assert.equal(harness.scan().status, "observed");
  assert.equal(harness.calls.click, 0);

  harness.setState({ autoApprovalActive: true });
  assert.deepEqual(harness.scan(), {
    status: "clicked",
    token: "prompt-1"
  });
  assert.equal(harness.calls.click, 1);
  assert.deepEqual(harness.calls.reports, ["detected"]);
});

test("controller clicks once and reports approval only after the prompt disappears", () => {
  const harness = makeHarness();

  assert.equal(harness.scan().status, "idle");
  harness.setResult(matchedPrompt("prompt-1"));

  assert.deepEqual(harness.scan(), {
    status: "clicked",
    token: "prompt-1"
  });
  assert.equal(harness.calls.click, 1);
  assert.deepEqual(harness.calls.reports, ["detected"]);

  assert.deepEqual(harness.scan(), {
    status: "waiting",
    token: "prompt-1"
  });
  assert.equal(harness.calls.click, 1);

  harness.advance(40);
  harness.setResult({ status: "none", prompt: null, tokens: [] });
  assert.equal(harness.scan().status, "idle");
  assert.equal(harness.calls.click, 1);
  assert.deepEqual(harness.calls.reports, ["detected"]);

  harness.advance(60);
  assert.equal(harness.scan().status, "idle");
  assert.equal(harness.calls.click, 1);
  assert.deepEqual(harness.calls.reports, ["detected", "approved"]);
});

test("controller retries the same prompt when it remains open and reports approval when it closes", () => {
  const harness = makeHarness();

  assert.equal(harness.scan().status, "idle");
  harness.setResult(matchedPrompt("prompt-1"));
  assert.equal(harness.scan().status, "clicked");
  assert.equal(harness.calls.click, 1);

  harness.advance(100);
  assert.deepEqual(harness.scan(), {
    status: "waiting",
    token: "prompt-1"
  });
  assert.equal(harness.calls.click, 1);
  assert.deepEqual(harness.calls.reports, ["detected"]);

  harness.advance(999);
  assert.equal(harness.scan().status, "waiting");
  assert.equal(harness.calls.click, 1);

  harness.advance(1);
  assert.deepEqual(harness.scan(), {
    status: "clicked",
    token: "prompt-1"
  });
  assert.equal(harness.calls.click, 2);

  harness.advance(100);
  assert.equal(harness.scan().status, "waiting");
  assert.equal(harness.calls.click, 2);

  harness.advance(2000);
  assert.equal(harness.scan().status, "clicked");
  assert.equal(harness.calls.click, 3);

  harness.advance(100);
  assert.equal(harness.scan().status, "waiting");
  assert.deepEqual(harness.calls.reports, ["detected", "unresolved"]);

  harness.advance(4000);
  assert.equal(harness.scan().status, "clicked");
  assert.equal(harness.calls.click, 4);

  harness.advance(100);
  assert.equal(harness.scan().status, "waiting");
  assert.deepEqual(harness.calls.reports, ["detected", "unresolved"]);

  harness.advance(8000);
  assert.equal(harness.scan().status, "clicked");
  assert.equal(harness.calls.click, 5);

  harness.setResult({ status: "none", prompt: null, tokens: [] });
  harness.advance(100);
  assert.equal(harness.scan().status, "idle");
  assert.equal(harness.calls.click, 5);
  assert.deepEqual(harness.calls.reports, [
    "detected",
    "unresolved",
    "approved"
  ]);
});

test("controller retries after a failed click callback", () => {
  const harness = makeHarness({ clickResult: false });

  assert.equal(harness.scan().status, "idle");
  harness.setResult(matchedPrompt("prompt-1"));
  assert.deepEqual(harness.scan(), {
    status: "click_failed",
    token: "prompt-1"
  });
  assert.equal(harness.calls.click, 1);
  assert.deepEqual(harness.calls.reports, ["detected"]);

  harness.setClick(true);
  assert.equal(harness.scan().status, "waiting");
  assert.equal(harness.calls.click, 1);

  harness.advance(1000);
  assert.deepEqual(harness.scan(), {
    status: "clicked",
    token: "prompt-1"
  });
  assert.equal(harness.calls.click, 2);

  harness.advance(100);
  harness.setResult({ status: "none", prompt: null, tokens: [] });
  assert.equal(harness.scan().status, "idle");
  assert.deepEqual(harness.calls.reports, ["detected", "approved"]);
});

test("controller treats a throwing click callback as a failed click and retries later", () => {
  const harness = makeHarness({ clickThrows: true });

  assert.equal(harness.scan().status, "idle");
  harness.setResult(matchedPrompt("prompt-1"));
  assert.equal(harness.scan().status, "click_failed");
  assert.equal(harness.calls.click, 1);

  harness.setClick(true);
  harness.advance(1000);
  assert.equal(harness.scan().status, "clicked");
  assert.equal(harness.calls.click, 2);
});

test("controller clicks a later distinct prompt after overlapping prompts clear", () => {
  const harness = makeHarness();

  assert.equal(harness.scan().status, "idle");
  harness.setResult(matchedPrompt("prompt-1"));
  assert.deepEqual(harness.scan(), {
    status: "clicked",
    token: "prompt-1"
  });
  assert.equal(harness.calls.click, 1);

  harness.setResult(ambiguousPrompts("prompt-1", "prompt-2"));
  assert.deepEqual(harness.scan(), { status: "ambiguous", token: null });

  harness.advance(100);
  assert.deepEqual(harness.scan(), { status: "ambiguous", token: null });
  assert.deepEqual(harness.calls.reports, ["detected"]);
  assert.equal(harness.calls.click, 1);

  harness.advance(1000);
  harness.setResult(matchedPrompt("prompt-2"));
  assert.deepEqual(harness.scan(), {
    status: "clicked",
    token: "prompt-2"
  });
  assert.equal(harness.calls.click, 2);
  assert.deepEqual(harness.calls.reports, ["detected", "detected"]);
});

test("controller verifies approval when the clicked token disappears during overlapping prompts", () => {
  const harness = makeHarness();

  assert.equal(harness.scan().status, "idle");
  harness.setResult(matchedPrompt("prompt-1"));
  assert.equal(harness.scan().status, "clicked");

  harness.advance(100);
  harness.setResult(ambiguousPrompts("prompt-2", "prompt-3"));
  assert.deepEqual(harness.scan(), { status: "ambiguous", token: null });
  assert.deepEqual(harness.calls.reports, ["detected", "approved"]);
  assert.equal(harness.calls.click, 1);

  harness.setResult(matchedPrompt("prompt-2"));
  assert.deepEqual(harness.scan(), {
    status: "clicked",
    token: "prompt-2"
  });
  assert.equal(harness.calls.click, 2);
});

test("controller tolerates unavailable scans and still clicks the next valid prompt", () => {
  const harness = makeHarness();

  assert.equal(harness.scan().status, "idle");
  harness.setResult({ status: "unavailable", prompt: null, tokens: null });
  assert.deepEqual(harness.scan(), { status: "unavailable", token: null });
  assert.equal(harness.calls.click, 0);

  harness.setFindThrows(true);
  assert.deepEqual(harness.scan(), { status: "unavailable", token: null });
  assert.equal(harness.calls.click, 0);

  harness.setFindThrows(false);
  harness.setResult(matchedPrompt("prompt-1"));
  assert.deepEqual(harness.scan(), {
    status: "clicked",
    token: "prompt-1"
  });
  assert.equal(harness.calls.click, 1);
  assert.deepEqual(harness.calls.reports, ["detected"]);
});

test("controller waits for a ready prompt before clicking", () => {
  const harness = makeHarness();

  assert.equal(harness.scan().status, "idle");
  harness.setResult(matchedPrompt("prompt-1", false));
  assert.deepEqual(harness.scan(), {
    status: "not_ready",
    token: "prompt-1"
  });
  assert.equal(harness.calls.click, 0);
  assert.deepEqual(harness.calls.reports, ["detected"]);

  assert.equal(harness.scan().status, "not_ready");
  assert.equal(harness.calls.click, 0);

  harness.setResult(matchedPrompt("prompt-1", true));
  assert.deepEqual(harness.scan(), {
    status: "clicked",
    token: "prompt-1"
  });
  assert.equal(harness.calls.click, 1);
});

test("controller reveals an offscreen prompt once before clicking", () => {
  const harness = makeHarness();

  assert.equal(harness.scan().status, "idle");
  harness.setResult(matchedPrompt("prompt-1", false, true));
  assert.deepEqual(harness.scan(), {
    status: "revealing",
    token: "prompt-1"
  });
  assert.equal(harness.calls.reveal, 1);
  assert.equal(harness.calls.click, 0);

  assert.deepEqual(harness.scan(), {
    status: "not_ready",
    token: "prompt-1"
  });
  assert.equal(harness.calls.reveal, 1);
  assert.equal(harness.calls.click, 0);

  harness.setResult(matchedPrompt("prompt-1", true));
  assert.deepEqual(harness.scan(), {
    status: "clicked",
    token: "prompt-1"
  });
  assert.equal(harness.calls.click, 1);
});

test("controller does not retry when revealing a prompt fails", () => {
  for (const [label, overrides] of [
    ["returns false", { revealResult: false }],
    ["throws", { revealThrows: true }]
  ]) {
    const harness = makeHarness(overrides);

    assert.equal(harness.scan().status, "idle", label);
    harness.setResult(matchedPrompt("prompt-1", false, true));
    assert.deepEqual(
      harness.scan(),
      { status: "not_ready", token: "prompt-1" },
      label
    );
    assert.equal(harness.calls.reveal, 1, label);
    assert.equal(harness.calls.click, 0, label);

    assert.deepEqual(
      harness.scan(),
      { status: "not_ready", token: "prompt-1" },
      label
    );
    assert.equal(harness.calls.reveal, 1, label);
    assert.equal(harness.calls.click, 0, label);
    assert.deepEqual(harness.calls.reports, ["detected"], label);

    harness.setResult(matchedPrompt("prompt-1", true));
    assert.equal(harness.scan().status, "clicked", label);
    assert.equal(harness.calls.click, 1, label);
  }
});

test("controller pauses without clicking while monitoring is off and clicks after it resumes", () => {
  const harness = makeHarness();

  assert.equal(harness.scan().status, "idle");
  assert.equal(harness.calls.find, 1);

  harness.setState({ monitoringActive: false });
  harness.setResult(matchedPrompt("prompt-1"));

  assert.deepEqual(harness.scan(), { status: "paused", token: null });
  assert.equal(harness.calls.find, 1);
  assert.equal(harness.calls.click, 0);
  assert.deepEqual(harness.calls.reports, []);

  harness.setState({ monitoringActive: true });
  assert.deepEqual(harness.scan(), {
    status: "clicked",
    token: "prompt-1"
  });
  assert.equal(harness.calls.click, 1);
  assert.deepEqual(harness.calls.reports, ["detected"]);
});

test("controller keeps working when the report callback throws", () => {
  const harness = makeHarness({ reportThrows: true });

  assert.equal(harness.scan().status, "idle");
  harness.setResult(matchedPrompt("prompt-1"));
  assert.equal(harness.scan().status, "clicked");
  assert.equal(harness.calls.click, 1);

  harness.advance(100);
  harness.setResult({ status: "none", prompt: null, tokens: [] });
  assert.equal(harness.scan().status, "idle");
  assert.equal(harness.calls.click, 1);
});
