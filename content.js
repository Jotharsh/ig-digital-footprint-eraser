(() => {
  'use strict';

  const INTERACTIONS_PATH_PREFIX = '/your_activity/interactions/';
  const INTERACTION_TABS = {
    likes: { label: 'Likes', actions: ['unlike'] },
    comments: { label: 'Comments', actions: ['delete'] },
    reposts: { label: 'Reposts', actions: ['delete', 'remove'] },
    story_replies: { label: 'Story Replies', actions: ['delete'] },
    reviews: { label: 'Reviews', actions: ['delete'] },
  };
  const STORAGE_KEYS = {
    SETTINGS: 'igmu_settings',
    STATE: 'igmu_state',
    LOGS: 'igmu_logs',
  };

  /**
   * SELECTOR & UI TEXT CONFIGURATION
   * ---------------------------------------------------------------------------
   * Instagram frequently obfuscates CSS class names. This engine avoids class
   * names and instead matches semantic attributes (role, aria-label, href) and
   * visible button labels.
   *
   * Update the arrays below if Instagram changes its UI copy in the future:
   * - buttonText.*: Exact/case-insensitive visible text on action buttons.
   * - warningPhrases: Substrings that trigger immediate safety auto-pause.
   * - checkboxSelectors: Semantic selectors for selectable post checkboxes.
   * - postLinkSelectors: Anchors inside post tiles used for CSV log links.
   */
  const SELECTORS = {
    buttonText: {
      select: ['select'],
      cancel: ['cancel'],
      actionFallback: ['unlike', 'delete', 'remove'],
      confirmAction: ['unlike', 'delete', 'remove', 'confirm'],
    },
    dialog: '[role="dialog"], [role="alertdialog"], [aria-modal="true"]',
    checkboxSelectors: [
      'input[type="checkbox"]',
      '[role="checkbox"]',
      '[aria-label*="checkbox" i]',
      '[aria-label*="select" i]',
    ],
    postLinkSelectors: [
      'a[href*="/p/"]',
      'a[href*="/reel/"]',
      'a[href*="/tv/"]',
    ],
    warningPhrases: [
      'try again later',
      'action blocked',
      'we restrict certain activity',
      'something went wrong',
      'verify you are human',
      'suspicious activity',
    ],
  };

  let state = {
    status: 'idle', // 'idle' | 'running' | 'paused' | 'rate_limited' | 'stopped'
    unlikedCount: 0,
    statusMessage: 'Ready on Likes page.',
  };

  let settings = {
    batchSize: 20,
    minDelay: 4,
    maxDelay: 9,
    maxLimit: 100,
  };

  let runToken = 0;
  let activeSleepTimer = null;
  let activeSleepResolve = null;
  let safetyObserver = null;
  let loopRunning = false;

  function getActiveTabInfo() {
    const path = window.location.pathname;
    if (!path.startsWith(INTERACTIONS_PATH_PREFIX)) return null;
    const slug = path.slice(INTERACTIONS_PATH_PREFIX.length).split('/')[0] || 'likes';
    return INTERACTION_TABS[slug] || { label: 'Interactions', actions: SELECTORS.buttonText.actionFallback };
  }

  function isInteractionsPage() {
    return window.location.pathname.startsWith(INTERACTIONS_PATH_PREFIX);
  }

  function randomInt(min, max) {
    return Math.floor(Math.random() * (max - min + 1)) + min;
  }

  function normalizeText(el) {
    return (el?.innerText || el?.textContent || '').replace(/\s+/g, ' ').trim().toLowerCase();
  }

  function isElementVisible(el) {
    if (!el || !el.isConnected) return false;
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') {
      return false;
    }
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }

  function isElementDisabled(el) {
    return Boolean(el.disabled) || el.getAttribute('aria-disabled') === 'true';
  }

  async function persistState(partial = {}) {
    state = { ...state, ...partial };
    await chrome.storage.local.set({ [STORAGE_KEYS.STATE]: state });
  }

  async function appendSessionLog(batchCount, totalUnliked, links) {
    const data = await chrome.storage.local.get([STORAGE_KEYS.LOGS]);
    const logs = Array.isArray(data[STORAGE_KEYS.LOGS]) ? data[STORAGE_KEYS.LOGS] : [];
    logs.push({
      timestamp: new Date().toISOString(),
      batchCount,
      totalUnliked,
      links,
    });
    await chrome.storage.local.set({ [STORAGE_KEYS.LOGS]: logs });
  }

  function clearActiveSleep() {
    if (activeSleepTimer !== null) {
      clearTimeout(activeSleepTimer);
      activeSleepTimer = null;
    }
    if (activeSleepResolve) {
      const resolve = activeSleepResolve;
      activeSleepResolve = null;
      resolve(false);
    }
  }

  function abortableSleep(ms, token) {
    return new Promise((resolve) => {
      if (token !== runToken || state.status !== 'running') {
        resolve(false);
        return;
      }
      activeSleepResolve = resolve;
      activeSleepTimer = setTimeout(() => {
        activeSleepTimer = null;
        activeSleepResolve = null;
        resolve(token === runToken && state.status === 'running');
      }, ms);
    });
  }

  /**
   * Dispatch a realistic pointer + mouse + click sequence.
   * Targets the innermost matching text child when present so React onClick
   * handlers fire whether attached to an inner <span> or an outer <div>/<button>.
   */
  function clickElementDeep(el) {
    if (!el || !el.isConnected) return;

    const targetText = normalizeText(el);
    let target = el;
    if (targetText) {
      const descendants = el.querySelectorAll('span, div, a, button');
      for (const child of descendants) {
        if (isElementVisible(child) && normalizeText(child) === targetText) {
          target = child;
        }
      }
    }

    const rect = target.getBoundingClientRect();
    const clientX = rect.left + rect.width / 2;
    const clientY = rect.top + rect.height / 2;
    const opts = {
      bubbles: true,
      cancelable: true,
      view: window,
      clientX,
      clientY,
      button: 0,
    };

    try {
      el.focus?.({ preventScroll: true });
    } catch {
      // Ignore non-focusable elements
    }

    target.dispatchEvent(new PointerEvent('pointerdown', { ...opts, pointerId: 1, pointerType: 'mouse', isPrimary: true, buttons: 1 }));
    target.dispatchEvent(new MouseEvent('mousedown', { ...opts, buttons: 1 }));
    target.dispatchEvent(new PointerEvent('pointerup', { ...opts, pointerId: 1, pointerType: 'mouse', isPrimary: true, buttons: 0 }));
    target.dispatchEvent(new MouseEvent('mouseup', { ...opts, buttons: 0 }));

    if (typeof target.click === 'function') {
      target.click();
    } else {
      target.dispatchEvent(new MouseEvent('click', opts));
    }
  }

  function matchesLabel(el, labels) {
    const text = normalizeText(el);
    const aria = (el.getAttribute('aria-label') || '').trim().toLowerCase();
    return labels.some(
      (label) =>
        text === label ||
        aria === label ||
        text.startsWith(`${label} (`) ||
        aria.startsWith(`${label} (`)
    );
  }

  /**
   * Find a visible, enabled action element by visible text or aria-label.
   * Checks semantic buttons first, then falls back to any clickable/leaf element
   * (handles Instagram's <span> / <div> action buttons without role="button").
   */
  function findActionElement(
    labels,
    { root = document, excludeDialog = false, excludeEl = null, preferLast = false } = {}
  ) {
    const semanticEls = Array.from(
      root.querySelectorAll('button, [role="button"], a[role="button"], [tabindex="0"]')
    );
    const leafEls = Array.from(root.querySelectorAll('span, div, a, p'));
    const allGroups = [semanticEls, leafEls];

    for (const group of allGroups) {
      const matches = [];
      for (const el of group) {
        if (!isElementVisible(el) || isElementDisabled(el)) continue;
        if (excludeDialog && el.closest(SELECTORS.dialog)) continue;
        if (excludeEl && (el === excludeEl || el.contains(excludeEl) || excludeEl.contains(el))) {
          continue;
        }
        // For generic non-button elements, only match leaf/near-leaf nodes
        if (group === leafEls && el.children.length > 2) continue;

        if (matchesLabel(el, labels)) {
          matches.push(el);
        }
      }
      if (matches.length > 0) {
        return preferLast ? matches[matches.length - 1] : matches[0];
      }
    }

    return null;
  }

  function detectSafetyIssue() {
    const path = window.location.pathname;
    if (path.startsWith('/accounts/login') || path.startsWith('/challenge')) {
      return 'Redirected to login or security challenge.';
    }

    const captchaFrame = document.querySelector(
      'iframe[src*="captcha" i], iframe[src*="recaptcha" i], iframe[src*="arkose" i]'
    );
    if (captchaFrame && isElementVisible(captchaFrame)) {
      return 'CAPTCHA detected. Automation paused.';
    }

    const containers = [
      ...document.querySelectorAll(SELECTORS.dialog),
      document.querySelector('main') || document.body,
    ];

    for (const container of containers) {
      if (!container) continue;
      const text = normalizeText(container);
      if (!text) continue;
      for (const phrase of SELECTORS.warningPhrases) {
        if (text.includes(phrase)) {
          return `Instagram warning detected: "${phrase}".`;
        }
      }
    }

    return null;
  }

  async function triggerSafetyPause(reason) {
    runToken += 1;
    clearActiveSleep();
    stopSafetyObserver();
    await persistState({
      status: 'rate_limited',
      statusMessage: reason,
    });
  }

  function startSafetyObserver() {
    stopSafetyObserver();
    safetyObserver = new MutationObserver(() => {
      if (state.status !== 'running') return;
      const issue = detectSafetyIssue();
      if (issue) {
        triggerSafetyPause(issue);
      }
    });
    safetyObserver.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
    });
  }

  function stopSafetyObserver() {
    if (safetyObserver) {
      safetyObserver.disconnect();
      safetyObserver = null;
    }
  }

  function getSelectableCheckboxes() {
    const selector = SELECTORS.checkboxSelectors.join(', ');
    const raw = Array.from(document.querySelectorAll(selector));
    const unique = [];
    const seen = new Set();

    for (const el of raw) {
      if (!isElementVisible(el)) continue;
      if (el.closest(SELECTORS.dialog)) continue;
      if (seen.has(el)) continue;
      seen.add(el);
      unique.push(el);
    }

    return unique;
  }

  function isCheckboxSelected(el) {
    if (el.matches('input[type="checkbox"]')) {
      return Boolean(el.checked);
    }
    if (el.getAttribute('aria-checked') === 'true') return true;
    const nestedInput = el.querySelector('input[type="checkbox"]');
    return Boolean(nestedInput?.checked);
  }

  function extractPostLink(checkboxEl) {
    let node = checkboxEl;
    for (let depth = 0; depth < 6 && node; depth += 1) {
      for (const linkSel of SELECTORS.postLinkSelectors) {
        const anchor = node.querySelector(linkSel);
        if (anchor?.href) return anchor.href;
      }
      if (node.matches?.('a') && node.href) return node.href;
      node = node.parentElement;
    }
    return null;
  }

  async function ensureSelectionMode(token) {
    const cancelBtn = findActionElement(SELECTORS.buttonText.cancel, { excludeDialog: true });
    if (cancelBtn || getSelectableCheckboxes().length > 0) {
      return true;
    }

    const selectBtn = findActionElement(SELECTORS.buttonText.select, { excludeDialog: true });
    if (!selectBtn) {
      return false;
    }

    clickElementDeep(selectBtn);
    return abortableSleep(randomInt(450, 750), token);
  }

  async function loadEnoughItems(targetCount, token) {
    let attempts = 0;
    let lastCount = -1;
    let stagnantRounds = 0;

    while (attempts < 8) {
      if (token !== runToken || state.status !== 'running') return false;

      const unselected = getSelectableCheckboxes().filter((el) => !isCheckboxSelected(el));
      if (unselected.length >= targetCount) return true;

      if (unselected.length === lastCount) {
        stagnantRounds += 1;
        if (stagnantRounds >= 2) break;
      } else {
        stagnantRounds = 0;
      }
      lastCount = unselected.length;

      window.scrollBy({
        top: Math.round(window.innerHeight * 0.8),
        behavior: 'smooth',
      });
      attempts += 1;

      const ok = await abortableSleep(randomInt(900, 1400), token);
      if (!ok) return false;
    }

    return true;
  }

  async function waitForDialogAndConfirm(token, triggerBtn, actionLabels) {
    const start = Date.now();
    const deadline = start + 9000;
    let retriedClick = false;
    const confirmLabels = [...new Set([...actionLabels, ...SELECTORS.buttonText.confirmAction])];

    while (Date.now() < deadline) {
      if (token !== runToken || state.status !== 'running') return false;

      const issue = detectSafetyIssue();
      if (issue) {
        await triggerSafetyPause(issue);
        return false;
      }

      // 1. Search inside accessible dialog containers first
      const dialogs = document.querySelectorAll(SELECTORS.dialog);
      for (const dialog of dialogs) {
        const confirmBtn = findActionElement(confirmLabels, {
          root: dialog,
          preferLast: true,
        });
        if (confirmBtn) {
          clickElementDeep(confirmBtn);
          await abortableSleep(randomInt(900, 1400), token);
          return true;
        }
      }

      // 2. Fallback: modal rendered without role="dialog" (second action button in DOM)
      const fallbackConfirm = findActionElement(confirmLabels, {
        root: document,
        excludeEl: triggerBtn,
        preferLast: true,
      });
      if (fallbackConfirm) {
        clickElementDeep(fallbackConfirm);
        await abortableSleep(randomInt(900, 1400), token);
        return true;
      }

      // 3. Retry clicking the bottom-bar action button once if modal hasn't opened
      if (!retriedClick && Date.now() - start > 1500 && triggerBtn?.isConnected) {
        retriedClick = true;
        const freshAction = findActionElement(actionLabels, {
          excludeDialog: true,
          preferLast: true,
        });
        clickElementDeep(freshAction || triggerBtn);
      }

      const ok = await abortableSleep(250, token);
      if (!ok) return false;
    }

    return false;
  }

  async function runAutomationLoop(token) {
    if (loopRunning) return;
    loopRunning = true;
    startSafetyObserver();

    try {
      while (token === runToken && state.status === 'running') {
        const tabInfo = getActiveTabInfo();
        if (!tabInfo) {
          await triggerSafetyPause('Navigated away from Instagram Your Activity -> Interactions.');
          break;
        }

        const safetyIssue = detectSafetyIssue();
        if (safetyIssue) {
          await triggerSafetyPause(safetyIssue);
          break;
        }

        const remaining =
          settings.maxLimit > 0
            ? Math.max(0, settings.maxLimit - state.unlikedCount)
            : settings.batchSize;

        if (settings.maxLimit > 0 && remaining === 0) {
          await persistState({
            status: 'stopped',
            statusMessage: `Session limit reached (${state.unlikedCount}).`,
          });
          break;
        }

        const targetBatch = Math.min(settings.batchSize, remaining);
        await persistState({ statusMessage: 'Entering selection mode...' });

        const inSelectMode = await ensureSelectionMode(token);
        if (!inSelectMode) {
          if (token !== runToken || state.status !== 'running') break;
          await persistState({
            status: 'stopped',
            statusMessage: 'No "Select" button or likes found on page.',
          });
          break;
        }

        await persistState({ statusMessage: `Loading posts (target batch: ${targetBatch})...` });
        await loadEnoughItems(targetBatch, token);
        if (token !== runToken || state.status !== 'running') break;

        const candidates = getSelectableCheckboxes().filter((el) => !isCheckboxSelected(el));
        if (candidates.length === 0) {
          await persistState({
            status: 'stopped',
            statusMessage: 'No more liked posts found.',
          });
          break;
        }

        const toSelect = candidates.slice(0, targetBatch);
        const batchLinks = [];
        let selectedCount = 0;

        for (let i = 0; i < toSelect.length; i += 1) {
          if (token !== runToken || state.status !== 'running') break;

          const item = toSelect[i];
          item.scrollIntoView({ block: 'center', behavior: 'smooth' });

          const link = extractPostLink(item);
          if (link) batchLinks.push(link);

          item.click();
          selectedCount += 1;

          await persistState({
            statusMessage: `Selecting posts (${selectedCount}/${toSelect.length})...`,
          });

          const ok = await abortableSleep(randomInt(150, 400), token);
          if (!ok) break;
        }

        if (token !== runToken || state.status !== 'running') break;
        if (selectedCount === 0) continue;

        // Allow bottom action bar to render/enable after final checkbox click
        const ready = await abortableSleep(350, token);
        if (!ready) break;

        const actionBtn = findActionElement(tabInfo.actions, {
          excludeDialog: true,
          preferLast: true,
        });
        if (!actionBtn) {
          await triggerSafetyPause(`Could not locate action button (${tabInfo.actions.join('/')}).`);
          break;
        }

        await persistState({ statusMessage: `Removing ${selectedCount} ${tabInfo.label.toLowerCase()}...` });
        clickElementDeep(actionBtn);

        const confirmed = await waitForDialogAndConfirm(token, actionBtn, tabInfo.actions);
        if (!confirmed) {
          if (token !== runToken || state.status !== 'running') break;
          await triggerSafetyPause('Confirmation dialog did not appear or timed out.');
          break;
        }

        const newTotal = state.unlikedCount + selectedCount;
        await appendSessionLog(selectedCount, newTotal, batchLinks);
        await persistState({
          unlikedCount: newTotal,
          statusMessage: `Removed batch of ${selectedCount} (${tabInfo.label}).`,
        });

        if (settings.maxLimit > 0 && newTotal >= settings.maxLimit) {
          await persistState({
            status: 'stopped',
            statusMessage: `Session limit reached (${newTotal} / ${settings.maxLimit}).`,
          });
          break;
        }

        const delaySeconds = randomInt(settings.minDelay, settings.maxDelay);
        await persistState({
          statusMessage: `Waiting ${delaySeconds}s before next batch...`,
        });

        const waited = await abortableSleep(delaySeconds * 1000, token);
        if (!waited) break;
      }
    } finally {
      loopRunning = false;
      if (state.status !== 'running') {
        stopSafetyObserver();
      }
    }
  }

  async function loadInitialState() {
    const stored = await chrome.storage.local.get([
      STORAGE_KEYS.SETTINGS,
      STORAGE_KEYS.STATE,
    ]);
    if (stored[STORAGE_KEYS.SETTINGS]) {
      settings = { ...settings, ...stored[STORAGE_KEYS.SETTINGS] };
    }
    if (stored[STORAGE_KEYS.STATE]) {
      state = { ...state, ...stored[STORAGE_KEYS.STATE] };
      if (state.status === 'running') {
        await persistState({
          status: 'paused',
          statusMessage: 'Paused after page reload. Click Resume to continue.',
        });
      }
    }
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || typeof msg !== 'object') return false;

    if (msg.type === 'IGMU_PING') {
      const tabInfo = getActiveTabInfo();
      sendResponse({
        ok: true,
        isInteractionsPage: Boolean(tabInfo),
        tabLabel: tabInfo?.label || null,
        state,
      });
      return false;
    }

    if (msg.type === 'IGMU_START') {
      if (!isInteractionsPage()) {
        sendResponse({ ok: false, error: 'Open an Instagram Interactions tab (Likes, Comments, Reposts, Story Replies, or Reviews).' });
        return false;
      }
      if (msg.settings) settings = { ...settings, ...msg.settings };
      runToken += 1;
      const token = runToken;
      persistState({
        status: 'running',
        statusMessage: 'Starting batch...',
      }).then(() => {
        runAutomationLoop(token);
      });
      sendResponse({ ok: true });
      return false;
    }

    if (msg.type === 'IGMU_PAUSE') {
      runToken += 1;
      clearActiveSleep();
      stopSafetyObserver();
      persistState({
        status: 'paused',
        statusMessage: 'Paused by user.',
      });
      sendResponse({ ok: true });
      return false;
    }

    if (msg.type === 'IGMU_RESUME') {
      if (!isInteractionsPage()) {
        sendResponse({ ok: false, error: 'Open an Instagram Interactions tab first.' });
        return false;
      }
      if (msg.settings) settings = { ...settings, ...msg.settings };
      runToken += 1;
      const token = runToken;
      persistState({
        status: 'running',
        statusMessage: 'Resuming...',
      }).then(() => {
        runAutomationLoop(token);
      });
      sendResponse({ ok: true });
      return false;
    }

    if (msg.type === 'IGMU_STOP') {
      runToken += 1;
      clearActiveSleep();
      stopSafetyObserver();
      persistState({
        status: 'stopped',
        statusMessage: 'Stopped by user.',
      });
      sendResponse({ ok: true });
      return false;
    }

    return false;
  });

  loadInitialState();
})();
