import test from "node:test";
import assert from "node:assert/strict";

import {
  CONTENT_EVENT_KINDS,
  GEMINI_ORIGIN,
  MESSAGE_TYPES,
  isAllowedContentSender,
  isAllowedUiSender,
  isGeminiUrl,
  parseContentMessage,
  parseUiMessage
} from "../validation.js";

const EXTENSION_ID = "abcdefghijklmnopabcdefghijklmnop";
const UI_PAGES = new Set(["popup.html", "dashboard.html"]);

test("only the exact Gemini HTTPS origin is accepted", () => {
  const valid = [
    "https://gemini.google.com/",
    "https://gemini.google.com/app",
    "https://gemini.google.com/u/1/app/a97ee1be5ee1b7f1?pageId=none",
    "https://gemini.google.com:443/app"
  ];

  for (const url of valid) {
    assert.equal(isGeminiUrl(url), true, url);
  }

  const invalid = [
    "http://gemini.google.com/app",
    "https://gemini.google.com.evil.example/app",
    "https://evilgemini.google.com/app",
    "https://gemini.google.com@evil.example/app",
    "https://gemini.google.com:444/app",
    "https://gemini.google.com./app",
    "javascript:alert(1)",
    "chrome-extension://abcdefghijklmnopabcdefghijklmnop/popup.html",
    ""
  ];

  for (const url of invalid) {
    assert.equal(isGeminiUrl(url), false, url);
  }

  assert.equal(isGeminiUrl(null), false);
});

test("UI messages use a strict allowlist and reject extra fields", () => {
  assert.deepEqual(
    parseUiMessage({ type: MESSAGE_TYPES.UI_GET_SNAPSHOT }),
    { type: MESSAGE_TYPES.UI_GET_SNAPSHOT }
  );
  assert.deepEqual(
    parseUiMessage({ type: MESSAGE_TYPES.UI_EMERGENCY_STOP }),
    { type: MESSAGE_TYPES.UI_EMERGENCY_STOP }
  );
  assert.deepEqual(
    parseUiMessage({ type: MESSAGE_TYPES.UI_RESET_EMERGENCY_STOP }),
    { type: MESSAGE_TYPES.UI_RESET_EMERGENCY_STOP }
  );
  assert.deepEqual(
    parseUiMessage({ type: MESSAGE_TYPES.UI_SET_MONITORING, enabled: true }),
    { type: MESSAGE_TYPES.UI_SET_MONITORING, enabled: true }
  );
  assert.deepEqual(
    parseUiMessage({ type: MESSAGE_TYPES.UI_SET_MONITORING, enabled: false }),
    { type: MESSAGE_TYPES.UI_SET_MONITORING, enabled: false }
  );
  assert.deepEqual(
    parseUiMessage({ type: MESSAGE_TYPES.UI_SET_AUTO_APPROVE, enabled: true }),
    { type: MESSAGE_TYPES.UI_SET_AUTO_APPROVE, enabled: true }
  );
  assert.deepEqual(
    parseUiMessage({ type: MESSAGE_TYPES.UI_SET_AUTO_APPROVE, enabled: false }),
    { type: MESSAGE_TYPES.UI_SET_AUTO_APPROVE, enabled: false }
  );

  const invalid = [
    null,
    [],
    "ui:getSnapshot",
    {},
    { type: "ui:unknown" },
    { type: MESSAGE_TYPES.CONTENT_READY, version: "0.1.0" },
    { type: MESSAGE_TYPES.CONTENT_PING },
    { type: MESSAGE_TYPES.UI_GET_SNAPSHOT, extra: true },
    { type: MESSAGE_TYPES.UI_SET_MONITORING },
    { type: MESSAGE_TYPES.UI_SET_MONITORING, enabled: "true" },
    { type: MESSAGE_TYPES.UI_SET_MONITORING, enabled: 1 },
    {
      type: MESSAGE_TYPES.UI_SET_MONITORING,
      enabled: true,
      extra: true
    },
    { type: MESSAGE_TYPES.UI_SET_AUTO_APPROVE },
    { type: MESSAGE_TYPES.UI_SET_AUTO_APPROVE, enabled: "true" },
    { type: MESSAGE_TYPES.UI_SET_AUTO_APPROVE, enabled: 1 },
    {
      type: MESSAGE_TYPES.UI_SET_AUTO_APPROVE,
      enabled: true,
      extra: true
    },
    { type: MESSAGE_TYPES.UI_EMERGENCY_STOP, extra: true },
    { type: 42 }
  ];

  for (const message of invalid) {
    assert.equal(parseUiMessage(message), null, JSON.stringify(message));
  }
});

test("content messages allow only versioned ready and allowlisted event kinds", () => {
  assert.deepEqual(
    parseContentMessage({
      type: MESSAGE_TYPES.CONTENT_READY,
      version: "0.2.0"
    }),
    { type: MESSAGE_TYPES.CONTENT_READY, version: "0.2.0" }
  );

  assert.deepEqual(CONTENT_EVENT_KINDS, [
    "detected",
    "approved",
    "unresolved",
    "click_failed",
    "suppressed"
  ]);

  for (const kind of CONTENT_EVENT_KINDS) {
    assert.deepEqual(
      parseContentMessage({ type: MESSAGE_TYPES.CONTENT_EVENT, kind }),
      { type: MESSAGE_TYPES.CONTENT_EVENT, kind }
    );
  }

  const invalid = [
    null,
    [],
    {},
    { type: MESSAGE_TYPES.CONTENT_READY },
    { type: MESSAGE_TYPES.CONTENT_READY, version: "" },
    { type: MESSAGE_TYPES.CONTENT_READY, version: "0.1" },
    { type: MESSAGE_TYPES.CONTENT_READY, version: "../0.1.0" },
    { type: MESSAGE_TYPES.CONTENT_READY, version: "0.1.0", extra: true },
    { type: MESSAGE_TYPES.CONTENT_READY, version: "0.1.0", url: "x" },
    { type: MESSAGE_TYPES.CONTENT_PING },
    { type: MESSAGE_TYPES.CONTENT_STATE, state: {} },
    { type: MESSAGE_TYPES.CONTENT_SCAN },
    { type: MESSAGE_TYPES.CONTENT_EVENT },
    { type: MESSAGE_TYPES.CONTENT_EVENT, kind: "unknown" },
    { type: MESSAGE_TYPES.CONTENT_EVENT, kind: "approved", id: "x" },
    { type: MESSAGE_TYPES.CONTENT_EVENT, kind: "approved", extra: true },
    { type: "content:unknown", version: "0.1.0" }
  ];

  for (const message of invalid) {
    assert.equal(parseContentMessage(message), null, JSON.stringify(message));
  }
});

test("UI senders must be this extension's allowed pages", () => {
  const popupSender = {
    id: EXTENSION_ID,
    url: `chrome-extension://${EXTENSION_ID}/popup.html`
  };
  const dashboardSender = {
    id: EXTENSION_ID,
    url: `chrome-extension://${EXTENSION_ID}/dashboard.html`
  };
  const dashboardTabSender = {
    ...dashboardSender,
    tab: { id: 4 }
  };

  assert.equal(isAllowedUiSender(popupSender, EXTENSION_ID, UI_PAGES), true);
  assert.equal(isAllowedUiSender(dashboardSender, EXTENSION_ID, UI_PAGES), true);
  assert.equal(
    isAllowedUiSender(dashboardTabSender, EXTENSION_ID, UI_PAGES),
    true
  );

  const invalid = [
    null,
    { id: EXTENSION_ID, url: "https://gemini.google.com/app" },
    {
      id: "ponmlkjihgfedcbaponmlkjihgfedcba",
      url: `chrome-extension://ponmlkjihgfedcbaponmlkjihgfedcba/popup.html`
    },
    {
      id: EXTENSION_ID,
      url: `chrome-extension://${EXTENSION_ID}/background.js`
    },
    {
      id: EXTENSION_ID,
      url: `chrome-extension://${EXTENSION_ID}/nested/popup.html`
    },
    {
      id: EXTENSION_ID,
      url: `chrome-extension://${EXTENSION_ID}/popup.html.evil`
    },
    {
      id: EXTENSION_ID,
      url: `https://${EXTENSION_ID}.example/popup.html`
    },
    { id: EXTENSION_ID }
  ];

  for (const sender of invalid) {
    assert.equal(
      isAllowedUiSender(sender, EXTENSION_ID, UI_PAGES),
      false,
      JSON.stringify(sender)
    );
  }

  assert.equal(
    isAllowedUiSender(popupSender, EXTENSION_ID, new Set(["other.html"])),
    false
  );
});

test("content senders must be a top-level Gemini page from this extension", () => {
  const valid = {
    id: EXTENSION_ID,
    origin: GEMINI_ORIGIN,
    url: "https://gemini.google.com/u/1/app/a97ee1be5ee1b7f1?pageId=none",
    tab: { id: 12 }
  };

  assert.equal(isAllowedContentSender(valid, EXTENSION_ID), true);

  const invalid = [
    null,
    { ...valid, id: "ponmlkjihgfedcbaponmlkjihgfedcba" },
    { ...valid, origin: undefined },
    { ...valid, origin: "http://gemini.google.com" },
    { ...valid, origin: "https://gemini.google.com.evil.example" },
    { ...valid, url: "https://gemini.google.com.evil.example/app" },
    { ...valid, url: "http://gemini.google.com/app" },
    { ...valid, tab: undefined },
    { ...valid, tab: {} },
    { ...valid, tab: { id: "12" } },
    { ...valid, tab: { id: -1 } }
  ];

  for (const sender of invalid) {
    assert.equal(
      isAllowedContentSender(sender, EXTENSION_ID),
      false,
      JSON.stringify(sender)
    );
  }
});
