(() => {
  "use strict";

  const DEFAULT_VERIFY_DELAY_MS = 2200;

  function createPromptController(options = {}) {
    const {
      getState,
      findPrompt,
      clickAllow,
      report,
      revealPrompt = null,
      now = () => Date.now(),
      verifyDelayMs = DEFAULT_VERIFY_DELAY_MS
    } = options;

    if (
      typeof getState !== "function" ||
      typeof findPrompt !== "function" ||
      typeof clickAllow !== "function" ||
      typeof report !== "function"
    ) {
      throw new TypeError("Prompt controller callbacks are required.");
    }

    if (!Number.isFinite(verifyDelayMs) || verifyDelayMs < 0) {
      throw new TypeError("Verification delay must be a non-negative number.");
    }

    if (revealPrompt !== null && typeof revealPrompt !== "function") {
      throw new TypeError("Reveal callback must be a function when provided.");
    }

    const promptStates = new Map();
    let verification = null;
    let autoArmed = false;

    function stateFor(token) {
      let promptState = promptStates.get(token);
      if (!promptState) {
        promptState = {
          detected: false,
          revealed: false,
          attempted: false,
          held: false
        };
        promptStates.set(token, promptState);
      }
      return promptState;
    }

    function emit(kind) {
      try {
        report(kind);
      } catch {
        return;
      }
    }

    function lookupPrompt() {
      try {
        const result = findPrompt();
        if (!result || typeof result !== "object" || typeof result.status !== "string") {
          return { status: "unavailable", prompt: null };
        }
        return result;
      } catch {
        return { status: "unavailable", prompt: null };
      }
    }

    function arm() {
      const state = getState() || {};
      if (state.monitoringActive === true && state.autoApprovalActive === true) {
        autoArmed = true;
        return true;
      }
      return false;
    }

    function disarm() {
      autoArmed = false;
      return false;
    }

    function scan() {
      const currentTime = Number(now());
      const state = getState() || {};
      const monitoring = state.monitoringActive === true;
      const autoActive = monitoring && state.autoApprovalActive === true;

      const result =
        monitoring || verification
          ? lookupPrompt()
          : { status: "none", prompt: null, tokens: [] };
      const prompt =
        result.status === "matched" &&
        result.prompt &&
        typeof result.prompt.token === "string"
          ? result.prompt
          : null;
      const status = prompt ? "matched" : result.status;
      const knownTokens = Array.isArray(result.tokens)
        ? result.tokens.filter(
            (token) => typeof token === "string" && token.length > 0
          )
        : null;

      if (verification) {
        if (knownTokens !== null) {
          if (!knownTokens.includes(verification.token)) {
            verification.vanished = true;
          }
        } else if (
          status === "none" ||
          (status === "matched" &&
            prompt &&
            prompt.token !== verification.token)
        ) {
          verification.vanished = true;
        }

        if (currentTime >= verification.deadline) {
          const stillSame =
            knownTokens !== null
              ? knownTokens.includes(verification.token)
              : status === "matched" &&
                prompt !== null &&
                prompt.token === verification.token;
          const outcome =
            verification.vanished && !stillSame ? "approved" : "unresolved";
          verification = null;
          emit(outcome);
        }
      }

      if (!monitoring) {
        autoArmed = false;
        return { status: "paused", token: null };
      }

      if (!autoActive) {
        autoArmed = false;
      }

      if (status === "none") {
        if (autoActive) {
          autoArmed = true;
        }
        return { status: "idle", token: null };
      }

      if (!prompt) {
        if (status !== "ambiguous") {
          autoArmed = false;
        }
        return { status, token: null };
      }

      const promptState = stateFor(prompt.token);
      if (!promptState.detected) {
        promptState.detected = true;
        emit("detected");
      }

      if (verification || promptState.attempted || promptState.held) {
        return { status: "waiting", token: prompt.token };
      }

      if (!autoActive) {
        return { status: "observed", token: prompt.token };
      }

      if (!autoArmed) {
        promptState.held = true;
        emit("suppressed");
        return { status: "suppressed", token: prompt.token };
      }

      if (!prompt.ready) {
        if (
          prompt.needsScroll === true &&
          !promptState.revealed &&
          typeof revealPrompt === "function"
        ) {
          promptState.revealed = true;
          let revealed = false;
          try {
            revealed = revealPrompt(prompt) === true;
          } catch {
            revealed = false;
          }
          if (revealed) {
            return { status: "revealing", token: prompt.token };
          }
        }
        return { status: "not_ready", token: prompt.token };
      }

      let clicked = false;
      try {
        clicked = clickAllow(prompt) === true;
      } catch {
        clicked = false;
      }

      promptState.attempted = true;
      if (!clicked) {
        promptState.held = true;
        emit("click_failed");
        return { status: "click_failed", token: prompt.token };
      }

      verification = {
        token: prompt.token,
        deadline: currentTime + verifyDelayMs,
        vanished: false
      };

      return { status: "clicked", token: prompt.token };
    }

    return Object.freeze({ arm, disarm, scan });
  }

  globalThis.GPHPromptController = Object.freeze({
    createPromptController,
    DEFAULT_VERIFY_DELAY_MS
  });
})();
