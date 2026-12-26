(() => {
  "use strict";

  const BANNER_SELECTOR = "gem-banner.remy-confirmation-card-v2.variant-overlay";
  const TITLE_TEXT = "Browser";
  const PROMPT_TEXT = "Let Gemini take this action to complete your task?";
  const DISCLAIMER_TEXT =
    "Review actions and info you may consider sensitive. Review risks";
  const DENY_TEXT = "Don't allow";
  const ALLOW_TEXT = "Allow";
  const RISK_LINK_HOST = "support.google.com";
  const RISK_LINK_PATH = "/gemini";
  const RISK_LINK_PARAM = "lm_agent_risks";

  const promptIds = new WeakMap();
  let nextPromptId = 1;

  function normalizeText(value) {
    return String(value ?? "")
      .replace(/\u00a0/g, " ")
      .replace(/[\u2018\u2019]/g, "'")
      .replace(/\s+/g, " ")
      .trim();
  }

  function tokenFor(element) {
    if (!promptIds.has(element)) {
      promptIds.set(element, `prompt-${nextPromptId}`);
      nextPromptId += 1;
    }
    return promptIds.get(element);
  }

  function isElementRendered(element) {
    if (!element || !element.isConnected) {
      return false;
    }

    if (element.closest('[hidden], [aria-hidden="true"], [inert]')) {
      return false;
    }

    const view = element.ownerDocument.defaultView;
    if (!view) {
      return false;
    }

    const style = view.getComputedStyle(element);
    if (
      style.display === "none" ||
      style.visibility === "hidden" ||
      style.visibility === "collapse" ||
      Number.parseFloat(style.opacity) === 0
    ) {
      return false;
    }

    const rect = element.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }

  function isElementVisible(element) {
    if (!isElementRendered(element)) {
      return false;
    }

    const view = element.ownerDocument.defaultView;
    const rect = element.getBoundingClientRect();

    return (
      rect.bottom > 0 &&
      rect.right > 0 &&
      rect.top < view.innerHeight &&
      rect.left < view.innerWidth
    );
  }

  function isButtonEnabled(host, button) {
    if (!host || !button) {
      return false;
    }

    if (button.disabled === true || button.hasAttribute("disabled")) {
      return false;
    }

    if (button.getAttribute("aria-disabled") === "true") {
      return false;
    }

    if (host.getAttribute("aria-disabled") === "true") {
      return false;
    }

    if (
      host.classList.contains("gem-button-disabled") ||
      button.classList.contains("mat-mdc-button-disabled")
    ) {
      return false;
    }

    return !button.closest('[hidden], [aria-hidden="true"], [inert]');
  }

  function isTopmostClickable(button) {
    if (!button || !button.isConnected) {
      return false;
    }

    const view = button.ownerDocument.defaultView;
    if (!view) {
      return false;
    }

    const rect = button.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) {
      return false;
    }

    const x = rect.left + rect.width / 2;
    const y = rect.top + rect.height / 2;
    if (x < 0 || y < 0 || x >= view.innerWidth || y >= view.innerHeight) {
      return false;
    }

    const hit = button.ownerDocument.elementFromPoint(x, y);
    return hit === button || button.contains(hit);
  }

  function hasValidRiskLink(disclaimer) {
    const links = disclaimer.querySelectorAll("a.traceable-link");
    if (links.length !== 1) {
      return false;
    }

    const link = links[0];
    if (normalizeText(link.textContent) !== "Review risks") {
      return false;
    }

    try {
      const url = new URL(link.href);
      return (
        url.protocol === "https:" &&
        url.hostname === RISK_LINK_HOST &&
        url.pathname === RISK_LINK_PATH &&
        url.searchParams.get("p") === RISK_LINK_PARAM
      );
    } catch {
      return false;
    }
  }

  function singleButtonInHost(host) {
    const buttons = host.querySelectorAll("button");
    if (buttons.length !== 1) {
      return null;
    }

    const button = buttons[0];
    return button.closest("gem-button") === host ? button : null;
  }

  function inspectBanner(banner, options = {}) {
    const requireVisible = !options || options.requireVisible !== false;

    if (
      !banner ||
      banner.localName !== "gem-banner" ||
      !banner.classList.contains("remy-confirmation-card-v2") ||
      !banner.classList.contains("variant-overlay")
    ) {
      return null;
    }

    const variant = banner.getAttribute("variant");
    if (typeof variant !== "string" || variant.toLowerCase() !== "overlay") {
      return null;
    }

    if (requireVisible && !isElementVisible(banner)) {
      return null;
    }

    const containers = banner.querySelectorAll("section.gem-banner-container");
    if (containers.length !== 1) {
      return null;
    }

    const titleNodes = banner.querySelectorAll(
      '[data-test-id="gem-banner-title-slot"] .header-text'
    );
    if (
      titleNodes.length !== 1 ||
      normalizeText(titleNodes[0].textContent) !== TITLE_TEXT
    ) {
      return null;
    }

    const descriptionSlots = banner.querySelectorAll(
      '[data-test-id="gem-banner-description-slot"]'
    );
    if (descriptionSlots.length !== 1) {
      return null;
    }

    const contentNodes = descriptionSlots[0].querySelectorAll(".v2-body-content");
    if (contentNodes.length !== 1) {
      return null;
    }
    const content = contentNodes[0];

    const bodyRows = content.querySelectorAll(".body-row");
    if (bodyRows.length !== 1) {
      return null;
    }
    const promptParagraphs = bodyRows[0].querySelectorAll(".body-text p");
    if (
      promptParagraphs.length !== 1 ||
      normalizeText(promptParagraphs[0].textContent) !== PROMPT_TEXT
    ) {
      return null;
    }

    const disclaimers = content.querySelectorAll(".disclaimer-text");
    if (
      disclaimers.length !== 1 ||
      normalizeText(disclaimers[0].textContent) !== DISCLAIMER_TEXT ||
      !hasValidRiskLink(disclaimers[0])
    ) {
      return null;
    }

    const buttonRows = content.querySelectorAll(".button-row");
    if (buttonRows.length !== 1) {
      return null;
    }
    const buttonRow = buttonRows[0];

    const buttonGroups = buttonRow.querySelectorAll(".button-group");
    if (
      buttonGroups.length !== 1 ||
      buttonGroups[0].parentElement !== buttonRow
    ) {
      return null;
    }
    const buttonGroup = buttonGroups[0];

    const groupChildren = Array.from(buttonGroup.children);
    if (
      groupChildren.length !== 2 ||
      !groupChildren.every((child) => child.localName === "gem-button") ||
      buttonRow.querySelectorAll("button").length !== 2 ||
      buttonRow.querySelectorAll("gem-button").length !== 2
    ) {
      return null;
    }

    const secondaryButtons = groupChildren.filter((child) =>
      child.classList.contains("secondary-button")
    );
    const primaryButtons = groupChildren.filter((child) =>
      child.classList.contains("primary-button")
    );
    if (secondaryButtons.length !== 1 || primaryButtons.length !== 1) {
      return null;
    }

    const denyHost = secondaryButtons[0];
    const allowHost = primaryButtons[0];
    if (
      allowHost.classList.contains("secondary-button") ||
      denyHost.classList.contains("primary-button")
    ) {
      return null;
    }

    const denyButton = singleButtonInHost(denyHost);
    const allowButton = singleButtonInHost(allowHost);
    if (!denyButton || !allowButton) {
      return null;
    }

    if (
      normalizeText(denyButton.textContent) !== DENY_TEXT ||
      normalizeText(allowButton.textContent) !== ALLOW_TEXT
    ) {
      return null;
    }

    const denyEnabled = isButtonEnabled(denyHost, denyButton);
    const allowEnabled = isButtonEnabled(allowHost, allowButton);
    const controlsEnabled = denyEnabled && allowEnabled;
    const allowTopmost = isTopmostClickable(allowButton);

    return Object.freeze({
      token: tokenFor(banner),
      banner,
      buttonGroup,
      denyButton,
      allowButton,
      denyEnabled,
      allowEnabled,
      needsScroll: !allowTopmost,
      ready: controlsEnabled && allowTopmost
    });
  }

  function findActivePrompt(doc = document) {
    if (!doc || typeof doc.querySelectorAll !== "function") {
      return { status: "unavailable", prompt: null, tokens: null };
    }

    let banners;
    try {
      banners = Array.from(doc.querySelectorAll(BANNER_SELECTOR));
    } catch {
      return { status: "unavailable", prompt: null, tokens: null };
    }

    const matches = [];
    for (const banner of banners) {
      const prompt = inspectBanner(banner);
      if (prompt) {
        matches.push(prompt);
      }
    }

    if (matches.length === 0) {
      return { status: "none", prompt: null, tokens: [] };
    }

    if (matches.length > 1) {
      return {
        status: "ambiguous",
        prompt: null,
        tokens: matches.map((match) => match.token)
      };
    }

    return {
      status: "matched",
      prompt: matches[0],
      tokens: [matches[0].token]
    };
  }

  function hasPromptCandidate(doc = document) {
    if (!doc || typeof doc.querySelectorAll !== "function") {
      return false;
    }

    let banners;
    try {
      banners = Array.from(doc.querySelectorAll(BANNER_SELECTOR));
    } catch {
      return false;
    }

    for (const banner of banners) {
      try {
        if (inspectBanner(banner, { requireVisible: false })) {
          return true;
        }
      } catch {
        // A malformed or re-rendering banner cannot count as a candidate.
      }
    }

    return false;
  }

  globalThis.GPHPromptDetector = Object.freeze({
    findActivePrompt,
    hasPromptCandidate,
    inspectBanner,
    isButtonEnabled,
    isElementRendered,
    isElementVisible,
    isTopmostClickable,
    normalizeText
  });
})();
