(() => {
  "use strict";

  const DEFAULT_VERIFY_DELAY_MS = 2200;
  const RETRY_BASE_DELAY_MS = 1000;
  const RETRY_MAX_DELAY_MS = 10000;
  const REVIEW_AFTER_ATTEMPTS = 3;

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
        if (
          !result ||
          typeof result !== "object" ||
          typeof result.status !== "string"
        ) {
          return { status: "unavailable", prompt: null, tokens: null };
        }
        return result;
      } catch {
        return { status: "unavailable", prompt: null, tokens: null };
      }
    }

    function stateFor(token) {
      let promptState = promptStates.get(token);
      if (!promptState) {
        promptState = {
          detected: false,
          revealed: false,
          attempts: 0,
          nextAttemptAt: 0,
          reviewReported: false
        };
        promptStates.set(token, promptState);
      }
      return promptState;
    }

    function retryDelay(attempts) {
      const exponent = Math.max(0, Math.min(4, attempts - 1));
      return Math.min(
        RETRY_MAX_DELAY_MS,
        RETRY_BASE_DELAY_MS * Math.pow(2, exponent)
      );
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
          const gone = verification.vanished && !stillSame;
          const promptState = stateFor(verification.token);
          verification = null;

          if (gone) {
            emit("approved");
          } else {
            promptState.nextAttemptAt =
              currentTime + retryDelay(promptState.attempts);
            if (
              !promptState.reviewReported &&
              promptState.attempts >= REVIEW_AFTER_ATTEMPTS
            ) {
              promptState.reviewReported = true;
              emit("unresolved");
            }
          }
        }
      }

      if (!monitoring) {
        return { status: "paused", token: null };
      }

      if (status === "none") {
        return { status: "idle", token: null };
      }

      if (!prompt) {
        return { status, token: null };
      }

      const promptState = stateFor(prompt.token);
      if (!promptState.detected) {
        promptState.detected = true;
        emit("detected");
      }

      if (verification) {
        return { status: "waiting", token: prompt.token };
      }

      if (!autoActive) {
        promptState.nextAttemptAt = 0;
        return { status: "observed", token: prompt.token };
      }

      if (currentTime < promptState.nextAttemptAt) {
        return { status: "waiting", token: prompt.token };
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

      if (!clicked) {
        promptState.nextAttemptAt = currentTime + RETRY_BASE_DELAY_MS;
        return { status: "click_failed", token: prompt.token };
      }

      promptState.attempts += 1;
      promptState.nextAttemptAt = 0;
      verification = {
        token: prompt.token,
        deadline: currentTime + verifyDelayMs,
        vanished: false
      };

      return { status: "clicked", token: prompt.token };
    }

    return Object.freeze({ scan });
  }

  globalThis.GPHPromptController = Object.freeze({
    createPromptController,
    DEFAULT_VERIFY_DELAY_MS
  });
})();
