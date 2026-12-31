import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";

import { GEMINI_MATCH_PATTERN } from "../validation.js";

function readProjectFile(relativePath) {
  return readFileSync(new URL(`../${relativePath}`, import.meta.url), "utf8");
}

function projectFileExists(relativePath) {
  return existsSync(new URL(`../${relativePath}`, import.meta.url));
}

const manifest = JSON.parse(readProjectFile("manifest.json"));

test("manifest uses MV3 with minimal permissions and Gemini-only access", () => {
  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.name, "Gemini Permission Helper");
  assert.equal(manifest.version, "0.2.8");
  assert.equal(manifest.minimum_chrome_version, "120");
  assert.equal(
    manifest.version,
    JSON.parse(readProjectFile("package.json")).version
  );

  assert.deepEqual(manifest.permissions, ["storage", "alarms"]);
  assert.deepEqual(manifest.host_permissions, ["https://gemini.google.com/*"]);

  assert.equal(manifest.background.type, "module");
  assert.equal(manifest.background.service_worker, "background.js");

  assert.equal(manifest.content_scripts.length, 2);
  assert.deepEqual(manifest.content_scripts[0].matches, [GEMINI_MATCH_PATTERN]);
  assert.deepEqual(manifest.content_scripts[0].js, ["background-assist.js"]);
  assert.equal(manifest.content_scripts[0].run_at, "document_start");
  assert.equal(manifest.content_scripts[0].world, "MAIN");
  assert.equal(manifest.content_scripts[0].all_frames, undefined);
  assert.deepEqual(manifest.content_scripts[1].matches, [GEMINI_MATCH_PATTERN]);
  assert.deepEqual(manifest.content_scripts[1].js, [
    "prompt-detector.js",
    "prompt-controller.js",
    "content.js"
  ]);
  assert.equal(manifest.content_scripts[1].run_at, "document_idle");
  assert.equal(manifest.content_scripts[1].world, undefined);
  assert.equal(manifest.content_scripts[1].all_frames, undefined);

  assert.equal(
    manifest.content_security_policy.extension_pages,
    "script-src 'self'; object-src 'self'"
  );

  const serialized = JSON.stringify(manifest);
  assert.equal(serialized.includes("<all_urls>"), false);
  assert.equal(serialized.includes("debugger"), false);
  assert.equal(serialized.includes("webRequest"), false);
  assert.equal(serialized.includes("scripting"), false);
});

test("background uses 2-minute watchdog and 1-minute Gemini-only reload alarms", () => {
  const source = readProjectFile("background.js");

  assert.match(source, /const WATCHDOG_PERIOD_MINUTES = 2;/);
  assert.match(source, /const GEMINI_RELOAD_PERIOD_MINUTES = 1;/);
  assert.match(source, /const GEMINI_RELOAD_ALARM_NAME = "gph-gemini-page-reload";/);
  assert.match(source, /chrome\.tabs\.reload\(tab\.id\)/);
});

test("background scans hidden Gemini tabs without activating tabs or focusing windows", () => {
  const source = readProjectFile("background.js");

  assert.match(source, /await sendWatchdogScan\(tab\.id\);/);
  assert.doesNotMatch(source, /chrome\.tabs\.update\s*\(/);
  assert.doesNotMatch(source, /chrome\.windows\.update\s*\(/);
  assert.doesNotMatch(source, /active:\s*true/);
  assert.doesNotMatch(source, /WATCHDOG_FALLBACK/);
});

test("content sends a pointer and mouse sequence before clicking Allow", () => {
  const source = readProjectFile("content.js");

  assert.doesNotMatch(source, /controller\.(arm|disarm)\(/);
  assert.match(source, /dispatch\("PointerEvent", "pointerdown", 1/);
  assert.match(source, /dispatch\("MouseEvent", "mousedown", 1\)/);
  assert.match(source, /dispatch\("PointerEvent", "pointerup", 0/);
  assert.match(source, /dispatch\("MouseEvent", "mouseup", 0\)/);
  assert.match(source, /button\.click\(\)/);
});

test("prompt detector matches Browser prompts by structure across wording changes", () => {
  const source = readProjectFile("prompt-detector.js");

  assert.match(
    source,
    /const BANNER_SELECTOR = "section\.gem-banner-container";/
  );
  assert.doesNotMatch(source, /remy-confirmation-card-v2|variant-overlay/);
  assert.doesNotMatch(source, /Let Gemini take this action/);
  assert.match(
    source,
    /normalizeText\(promptParagraphs\[0\]\.textContent\)\.length === 0/
  );
  assert.match(source, /normalizeText\(titleNodes\[0\]\.textContent\) !== TITLE_TEXT/);
  assert.match(source, /normalizeText\(denyButton\.textContent\) !== DENY_TEXT/);
  assert.match(source, /normalizeText\(allowButton\.textContent\) !== ALLOW_TEXT/);
});

test("every manifest file reference exists and icons are real PNG files", () => {
  const references = new Set([
    manifest.background.service_worker,
    ...manifest.content_scripts.flatMap((entry) => entry.js),
    manifest.action.default_popup,
    ...Object.values(manifest.action.default_icon),
    ...Object.values(manifest.icons)
  ]);

  for (const relativePath of references) {
    assert.equal(projectFileExists(relativePath), true, relativePath);
  }

  for (const [size, relativePath] of Object.entries(manifest.icons)) {
    const bytes = readFileSync(new URL(`../${relativePath}`, import.meta.url));
    assert.deepEqual(
      [...bytes.subarray(0, 8)],
      [137, 80, 78, 71, 13, 10, 26, 10],
      `${relativePath} is not a PNG`
    );
    assert.equal(bytes.readUInt32BE(16), Number(size), `${relativePath} width`);
    assert.equal(bytes.readUInt32BE(20), Number(size), `${relativePath} height`);
  }
});

test("extension pages avoid inline scripts, inline handlers, and remote assets", () => {
  for (const page of ["popup.html", "dashboard.html"]) {
    const html = readProjectFile(page);

    assert.doesNotMatch(
      html,
      /<script(?![^>]*\bsrc=)[^>]*>/i,
      `${page} contains an inline script`
    );
    assert.doesNotMatch(html, /\son[a-z]+\s*=/i, `${page} has an inline handler`);
    assert.doesNotMatch(html, /\sstyle\s*=/i, `${page} has an inline style`);

    const references = [...html.matchAll(/(?:src|href)="([^"]+)"/g)]
      .map((match) => match[1])
      .filter((reference) => !reference.startsWith("#"));

    for (const reference of references) {
      assert.doesNotMatch(reference, /^(?:https?:)?\/\//i, `${page}: ${reference}`);
      assert.equal(projectFileExists(reference), true, `${page}: ${reference}`);
    }
  }
});

test("runtime code contains no remote loading, eval, or HTML injection sinks", () => {
  const runtimeFiles = [
    "background.js",
    "background-assist.js",
    "content.js",
    "prompt-detector.js",
    "prompt-controller.js",
    "storage.js",
    "validation.js",
    "ui-common.js",
    "popup.js",
    "dashboard.js"
  ];

  for (const file of runtimeFiles) {
    const source = readProjectFile(file);

    assert.doesNotMatch(source, /\beval\s*\(/, `${file} uses eval`);
    assert.doesNotMatch(source, /\bnew\s+Function\s*\(/, `${file} uses Function`);
    assert.doesNotMatch(
      source,
      /\b(?:fetch|XMLHttpRequest|WebSocket|EventSource)\b/,
      `${file} uses network APIs`
    );
    assert.doesNotMatch(source, /\.innerHTML\b|\.outerHTML\b|insertAdjacentHTML/, `${file} injects HTML`);
    assert.doesNotMatch(source, /document\.write\s*\(/, `${file} uses document.write`);
  }
});

test("all required runtime files are present", () => {
  const requiredFiles = [
    "manifest.json",
    "background.js",
    "background-assist.js",
    "content.js",
    "prompt-detector.js",
    "prompt-controller.js",
    "storage.js",
    "validation.js",
    "ui-common.js",
    "popup.html",
    "popup.css",
    "popup.js",
    "dashboard.html",
    "dashboard.css",
    "dashboard.js",
    "icons/icon16.png",
    "icons/icon32.png",
    "icons/icon48.png",
    "icons/icon128.png"
  ];

  for (const file of requiredFiles) {
    assert.equal(projectFileExists(file), true, file);
  }
});
