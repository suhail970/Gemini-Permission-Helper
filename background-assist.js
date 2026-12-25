(() => {
  "use strict";

  const ASSIST_ATTRIBUTE = "data-gph-background-assist";
  const RAF_SINCE_ATTRIBUTE = "data-gph-bg-raf-since";
  const visibilityDescriptor = Object.getOwnPropertyDescriptor(
    Document.prototype,
    "visibilityState"
  );
  const hiddenDescriptor = Object.getOwnPropertyDescriptor(
    Document.prototype,
    "hidden"
  );
  const nativeRequestAnimationFrame =
    typeof globalThis.requestAnimationFrame === "function"
      ? globalThis.requestAnimationFrame.bind(globalThis)
      : null;
  const nativeCancelAnimationFrame =
    typeof globalThis.cancelAnimationFrame === "function"
      ? globalThis.cancelAnimationFrame.bind(globalThis)
      : null;
  const nativeHasFocus =
    typeof Document.prototype.hasFocus === "function"
      ? Document.prototype.hasFocus
      : null;
  const hasFocusDescriptor = Object.getOwnPropertyDescriptor(
    Document.prototype,
    "hasFocus"
  );
  const nativeRequestIdleCallback =
    typeof globalThis.requestIdleCallback === "function"
      ? globalThis.requestIdleCallback.bind(globalThis)
      : null;
  const nativeCancelIdleCallback =
    typeof globalThis.cancelIdleCallback === "function"
      ? globalThis.cancelIdleCallback.bind(globalThis)
      : null;

  function assistEnabled() {
    const root = document.documentElement;
    return (
      !!root &&
      root.getAttribute(ASSIST_ATTRIBUTE) === "1"
    );
  }

  function actuallyHidden() {
    try {
      if (hiddenDescriptor && typeof hiddenDescriptor.get === "function") {
        return hiddenDescriptor.get.call(document) === true;
      }
      if (
        visibilityDescriptor &&
        typeof visibilityDescriptor.get === "function"
      ) {
        return visibilityDescriptor.get.call(document) === "hidden";
      }
    } catch {
      return false;
    }
    return false;
  }

  function overrideVisibilityProperty(name, descriptor, whenHidden) {
    if (
      !descriptor ||
      typeof descriptor.get !== "function" ||
      descriptor.configurable !== true
    ) {
      return;
    }

    Object.defineProperty(Document.prototype, name, {
      configurable: true,
      enumerable: descriptor.enumerable,
      get() {
        const value = descriptor.get.call(this);
        if (value !== whenHidden || !assistEnabled()) {
          return value;
        }
        return name === "hidden" ? false : "visible";
      }
    });
  }

  overrideVisibilityProperty("visibilityState", visibilityDescriptor, "hidden");
  overrideVisibilityProperty("hidden", hiddenDescriptor, true);

  if (
    nativeHasFocus &&
    (!hasFocusDescriptor || hasFocusDescriptor.configurable === true)
  ) {
    Object.defineProperty(Document.prototype, "hasFocus", {
      configurable: true,
      enumerable: hasFocusDescriptor ? hasFocusDescriptor.enumerable : false,
      writable: hasFocusDescriptor ? hasFocusDescriptor.writable : true,
      value: function hasFocus() {
        if (assistEnabled() && actuallyHidden()) {
          return true;
        }
        return nativeHasFocus.call(this);
      }
    });
  }

  let assistWasEnabled = assistEnabled();

  function dispatchAssistTransition(enabled) {
    if (!actuallyHidden()) {
      return;
    }

    queueMicrotask(() => {
      if (!actuallyHidden() || assistEnabled() !== enabled) {
        return;
      }

      if (enabled) {
        document.dispatchEvent(new Event("visibilitychange"));
        window.dispatchEvent(new Event("focus"));
      } else {
        window.dispatchEvent(new Event("blur"));
        document.dispatchEvent(new Event("visibilitychange"));
      }
    });
  }

  function handleAssistAttributeChange() {
    const enabled = assistEnabled();
    if (enabled === assistWasEnabled) {
      return;
    }

    assistWasEnabled = enabled;
    dispatchAssistTransition(enabled);
  }

  function observeAssistAttribute() {
    const root = document.documentElement;
    if (!root) {
      return false;
    }

    const observer = new MutationObserver(handleAssistAttributeChange);
    observer.observe(root, {
      attributes: true,
      attributeFilter: [ASSIST_ATTRIBUTE]
    });
    assistWasEnabled = assistEnabled();
    return true;
  }

  if (!observeAssistAttribute()) {
    const rootObserver = new MutationObserver(() => {
      if (observeAssistAttribute()) {
        rootObserver.disconnect();
      }
    });
    rootObserver.observe(document, { childList: true });
  }

  if (nativeRequestAnimationFrame || nativeRequestIdleCallback) {
    let pendingCount = 0;
    let pendingSince = 0;
    let nextShimId = 2147480000;
    const shimTimers = new Map();

    function syncPendingAttribute() {
      const root = document.documentElement;
      if (!root) {
        return;
      }
      if (pendingCount > 0 && assistEnabled()) {
        root.setAttribute(RAF_SINCE_ATTRIBUTE, String(pendingSince));
      } else {
        root.removeAttribute(RAF_SINCE_ATTRIBUTE);
      }
    }

    function addPending() {
      if (pendingCount === 0) {
        pendingSince = Date.now();
      }
      pendingCount += 1;
      syncPendingAttribute();
    }

    function settlePending() {
      pendingCount = Math.max(0, pendingCount - 1);
      if (pendingCount === 0) {
        pendingSince = 0;
      }
      syncPendingAttribute();
    }

    function scheduleShim(callback, delay) {
      const id = nextShimId;
      nextShimId = nextShimId >= 2147483000 ? 2147480000 : nextShimId + 1;
      addPending();
      const timer = setTimeout(() => {
        shimTimers.delete(id);
        settlePending();
        callback();
      }, delay);
      shimTimers.set(id, timer);
      return id;
    }

    function cancelShim(id) {
      if (!shimTimers.has(id)) {
        return false;
      }

      const timer = shimTimers.get(id);
      shimTimers.delete(id);
      clearTimeout(timer);
      settlePending();
      return true;
    }

    if (nativeRequestAnimationFrame) {
      globalThis.requestAnimationFrame = function requestAnimationFrame(callback) {
        if (typeof callback !== "function") {
          return nativeRequestAnimationFrame(callback);
        }

        if (assistEnabled() && actuallyHidden()) {
          return scheduleShim(() => callback(performance.now()), 16);
        }

        return nativeRequestAnimationFrame(callback);
      };

      if (nativeCancelAnimationFrame) {
        globalThis.cancelAnimationFrame = function cancelAnimationFrame(id) {
          if (!cancelShim(id)) {
            nativeCancelAnimationFrame(id);
          }
        };
      }
    }

    if (nativeRequestIdleCallback) {
      globalThis.requestIdleCallback = function requestIdleCallback(
        callback,
        options
      ) {
        if (typeof callback !== "function") {
          return nativeRequestIdleCallback(callback, options);
        }

        if (assistEnabled() && actuallyHidden()) {
          const timeout =
            options &&
            Number.isFinite(options.timeout) &&
            options.timeout >= 0
              ? Math.min(50, options.timeout)
              : 1;
          return scheduleShim(
            () =>
              callback({
                didTimeout: true,
                timeRemaining: () => 50
              }),
            timeout
          );
        }

        return nativeRequestIdleCallback(callback, options);
      };

      if (nativeCancelIdleCallback) {
        globalThis.cancelIdleCallback = function cancelIdleCallback(id) {
          if (!cancelShim(id)) {
            nativeCancelIdleCallback(id);
          }
        };
      }
    }
  }
})();
