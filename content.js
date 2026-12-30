(() => {
  "use strict";

  const CONTENT_VERSION = "0.2.7";
  const STORAGE_KEY = "gphState";
  const SCAN_DEBOUNCE_MS = 120;
  const SAFETY_SCAN_INTERVAL_MS = 750;
  const MAIN_ASSIST_ATTRIBUTE = "data-gph-background-assist";
  const MAIN_RAF_SINCE_ATTRIBUTE = "data-gph-bg-raf-since";

  const detector = globalThis.GPHPromptDetector;
  const controllerFactory = globalThis.GPHPromptController;
  if (!detector || !controllerFactory) {
    console.error("Gemini Permission Helper: prompt modules did not load.");
    return;
  }

  const localState = {
    monitoringEnabled: false,
    autoApproveEnabled: false,
    emergencyStop: false,
    monitoringActive: false,
    autoApprovalActive: false
  };

  let scanTimer = 0;
  let scanInterval = 0;
  let immediateScanQueued = false;

  function sendToBackground(message) {
    return new Promise((resolve) => {
      if (!chrome.runtime || !chrome.runtime.id) {
        resolve(null);
        return;
      }

      try {
        chrome.runtime.sendMessage(message, (response) => {
          if (chrome.runtime.lastError) {
            resolve(null);
            return;
          }
          resolve(response ?? null);
        });
      } catch {
        resolve(null);
      }
    });
  }

  function queueImmediateScan() {
    if (immediateScanQueued) {
      return;
    }

    immediateScanQueued = true;
    queueMicrotask(() => {
      immediateScanQueued = false;
      controller.scan();
    });
  }

  function scheduleScan(delay = SCAN_DEBOUNCE_MS) {
    if (document.visibilityState === "hidden") {
      if (scanTimer) {
        clearTimeout(scanTimer);
        scanTimer = 0;
      }
      queueImmediateScan();
      return;
    }

    if (scanTimer) {
      return;
    }

    scanTimer = setTimeout(() => {
      scanTimer = 0;
      controller.scan();
    }, delay);
  }

  function applyState(value) {
    if (!value || typeof value !== "object") {
      return;
    }

    const state = value.state && typeof value.state === "object" ? value.state : value;
    const settings = state.settings;
    const guard = state.guard;

    if (!settings || typeof settings !== "object" || !guard || typeof guard !== "object") {
      return;
    }

    localState.monitoringEnabled = settings.monitoringEnabled === true;
    localState.autoApproveEnabled = settings.autoApproveEnabled === true;
    localState.emergencyStop = guard.emergencyStop === true;

    const effective =
      state.effective && typeof state.effective === "object" ? state.effective : null;
    const fallbackMonitoring =
      localState.monitoringEnabled && !localState.emergencyStop;

    localState.monitoringActive =
      effective && typeof effective.monitoringActive === "boolean"
        ? effective.monitoringActive && !localState.emergencyStop
        : fallbackMonitoring;
    localState.autoApprovalActive =
      effective && typeof effective.autoApprovalActive === "boolean"
        ? effective.autoApprovalActive &&
          localState.monitoringActive &&
          localState.autoApproveEnabled &&
          !localState.emergencyStop
        : localState.monitoringActive && localState.autoApproveEnabled;

    syncBackgroundAssist();
    scheduleScan(0);
  }

  function syncBackgroundAssist() {
    const root = document.documentElement;
    if (!root) {
      return;
    }

    const active =
      localState.monitoringActive &&
      localState.autoApprovalActive &&
      !localState.emergencyStop;

    if (active) {
      root.setAttribute(MAIN_ASSIST_ATTRIBUTE, "1");
    } else {
      root.removeAttribute(MAIN_ASSIST_ATTRIBUTE);
      root.removeAttribute(MAIN_RAF_SINCE_ATTRIBUTE);
    }
  }

  function reportEvent(kind) {
    void sendToBackground({
      type: "content:event",
      kind
    }).then((response) => {
      if (!response || response.ok !== true) {
        console.warn("Gemini Permission Helper: event was not recorded.");
      }
    });
  }

  function centerInScrollableAncestors(button) {
    const doc = button.ownerDocument;
    const view = doc.defaultView;
    if (!view) {
      return false;
    }

    let moved = false;
    let node = button.parentElement;

    while (node && node !== doc.body && node !== doc.documentElement) {
      const style = view.getComputedStyle(node);
      const scrollableY = /^(auto|scroll|overlay|hidden)$/.test(style.overflowY);
      if (scrollableY && node.scrollHeight > node.clientHeight + 1) {
        const ancestorRect = node.getBoundingClientRect();
        const buttonRect = button.getBoundingClientRect();
        const targetY = ancestorRect.top + ancestorRect.height * 0.42;
        const buttonY = buttonRect.top + buttonRect.height / 2;
        const delta = buttonY - targetY;
        if (Math.abs(delta) >= 8) {
          const before = node.scrollTop;
          const max = Math.max(0, node.scrollHeight - node.clientHeight);
          node.scrollTop = Math.max(0, Math.min(max, before + delta));
          if (Math.abs(node.scrollTop - before) > 1) {
            moved = true;
          }
        }
      }
      node = node.parentElement;
    }

    return moved;
  }

  function revealVerifiedAllow(prompt) {
    if (
      !localState.monitoringActive ||
      !localState.autoApprovalActive ||
      localState.emergencyStop
    ) {
      return false;
    }

    const current = detector.findActivePrompt(document);
    if (
      current.status !== "matched" ||
      !current.prompt ||
      current.prompt.token !== prompt.token ||
      current.prompt.ready !== false ||
      current.prompt.needsScroll !== true
    ) {
      return false;
    }

    const button = current.prompt.allowButton;
    if (!button) {
      return false;
    }

    if (typeof button.scrollIntoView === "function") {
      button.scrollIntoView({
        behavior: "instant",
        block: "center",
        inline: "nearest"
      });
    }

    centerInScrollableAncestors(button);
    scheduleScan(0);
    return true;
  }

  function clickVerifiedAllow(prompt) {
    if (
      !localState.monitoringActive ||
      !localState.autoApprovalActive ||
      localState.emergencyStop
    ) {
      return false;
    }

    const current = detector.findActivePrompt(document);
    if (
      current.status !== "matched" ||
      !current.prompt ||
      current.prompt.token !== prompt.token ||
      current.prompt.ready !== true
    ) {
      return false;
    }

    const button = current.prompt.allowButton;
    if (typeof button.click !== "function") {
      return false;
    }

    const view = button.ownerDocument ? button.ownerDocument.defaultView : null;
    const rect =
      typeof button.getBoundingClientRect === "function"
        ? button.getBoundingClientRect()
        : { left: 0, top: 0, width: 0, height: 0 };
    const clientX = rect.left + rect.width / 2;
    const clientY = rect.top + rect.height / 2;
    const base = {
      bubbles: true,
      cancelable: true,
      composed: true,
      view: view || undefined,
      clientX,
      clientY,
      screenX: clientX,
      screenY: clientY,
      button: 0,
      detail: 1
    };

    if (typeof button.focus === "function") {
      try {
        button.focus({ preventScroll: true });
      } catch {
      }
    }

    const dispatch = (constructorName, type, buttons, extra = {}) => {
      if (!view || typeof view[constructorName] !== "function") {
        return false;
      }
      try {
        button.dispatchEvent(
          new view[constructorName](type, {
            ...base,
            buttons,
            ...extra
          })
        );
        return true;
      } catch {
        return false;
      }
    };

    dispatch("PointerEvent", "pointerdown", 1, {
      pointerId: 1,
      pointerType: "mouse",
      isPrimary: true,
      pressure: 0.5
    });
    dispatch("MouseEvent", "mousedown", 1);
    if (button.isConnected === false) {
      return true;
    }

    dispatch("PointerEvent", "pointerup", 0, {
      pointerId: 1,
      pointerType: "mouse",
      isPrimary: true,
      pressure: 0
    });
    dispatch("MouseEvent", "mouseup", 0);
    if (button.isConnected === false) {
      return true;
    }

    try {
      button.click();
    } catch {
      return false;
    }
    return true;
  }

  const controller = controllerFactory.createPromptController({
    getState: () => ({
      monitoringActive: localState.monitoringActive,
      autoApprovalActive: localState.autoApprovalActive
    }),
    findPrompt: () => detector.findActivePrompt(document),
    revealPrompt: (prompt) => revealVerifiedAllow(prompt),
    clickAllow: (prompt) => clickVerifiedAllow(prompt),
    report: (kind) => reportEvent(kind)
  });

  async function registerObserver() {
    const response = await sendToBackground({
      type: "content:ready",
      version: CONTENT_VERSION
    });

    if (!response || response.ok !== true) {
      return;
    }

    applyState(response.state);
  }

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (!sender || sender.id !== chrome.runtime.id || sender.tab) {
      return;
    }

    if (!message || typeof message !== "object") {
      return;
    }

    if (message.type === "content:ping") {
      sendResponse({
        ok: true,
        version: CONTENT_VERSION,
        guardedAutoApproval: true
      });
      return;
    }

    if (message.type === "content:scan") {
      const result = controller.scan();
      const root = document.documentElement;
      const sinceValue = root
        ? root.getAttribute(MAIN_RAF_SINCE_ATTRIBUTE)
        : null;
      const since =
        sinceValue && /^\d{1,16}$/.test(sinceValue) ? Number(sinceValue) : 0;
      sendResponse({
        ok: true,
        result:
          result && typeof result === "object"
            ? {
                status: typeof result.status === "string" ? result.status : "unknown",
                token: typeof result.token === "string" ? result.token : null,
                pendingRafForMs:
                  since > 0
                    ? Math.min(3600000, Math.max(0, Date.now() - since))
                    : 0,
                promptCandidate: detector.hasPromptCandidate(document) === true
              }
            : null
      });
      return;
    }

    if (message.type === "content:state") {
      applyState(message.state);
      sendResponse({ ok: true });
    }
  });

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== "local" || !changes[STORAGE_KEY]) {
      return;
    }

    const nextValue = changes[STORAGE_KEY].newValue;
    if (nextValue && typeof nextValue === "object") {
      applyState(nextValue);
    }
  });

  if (chrome.runtime && chrome.runtime.id) {
    const root = document.documentElement || document.body;
    if (root && typeof MutationObserver === "function") {
      const observer = new MutationObserver(() => {
        scheduleScan();
      });

      observer.observe(root, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: [
          "class",
          "disabled",
          "aria-disabled",
          "aria-hidden",
          "hidden",
          "inert",
          "style",
          "variant"
        ]
      });
    }

    scanInterval = setInterval(() => {
      controller.scan();
    }, SAFETY_SCAN_INTERVAL_MS);

    document.addEventListener("visibilitychange", () => {
      scheduleScan(0);
    });

    window.addEventListener("pageshow", () => {
      scheduleScan(0);
    });

    window.addEventListener(
      "scroll",
      () => {
        scheduleScan();
      },
      true
    );

    void registerObserver();
    console.info(
      "Gemini Permission Helper: guarded prompt observer connected."
    );
  }
})();
