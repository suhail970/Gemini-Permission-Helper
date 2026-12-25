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

  if (nativeRequestAnimationFrame) {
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

    globalThis.requestAnimationFrame = function requestAnimationFrame(callback) {
      if (typeof callback !== "function") {
        return nativeRequestAnimationFrame(callback);
      }

      if (assistEnabled() && actuallyHidden()) {
        const id = nextShimId;
        nextShimId = nextShimId >= 2147483000 ? 2147480000 : nextShimId + 1;
        addPending();
        const timer = setTimeout(() => {
          shimTimers.delete(id);
          settlePending();
          callback(performance.now());
        }, 16);
        shimTimers.set(id, timer);
        return id;
      }

      return nativeRequestAnimationFrame(callback);
    };

    if (nativeCancelAnimationFrame) {
      globalThis.cancelAnimationFrame = function cancelAnimationFrame(id) {
        if (shimTimers.has(id)) {
          const timer = shimTimers.get(id);
          shimTimers.delete(id);
          clearTimeout(timer);
          settlePending();
          return;
        }
        nativeCancelAnimationFrame(id);
      };
    }
  }
})();
