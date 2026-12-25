const INTERACTIONS_URL_PREFIX = 'https://www.instagram.com/your_activity/interactions/';
const STORAGE_KEYS = {
  SETTINGS: 'igmu_settings',
  STATE: 'igmu_state',
  LOGS: 'igmu_logs',
};

const DEFAULT_SETTINGS = {
  batchSize: 20,
  minDelay: 4,
  maxDelay: 9,
  maxLimit: 100,
};

const DEFAULT_STATE = {
  status: 'idle', // 'idle' | 'running' | 'paused' | 'rate_limited' | 'stopped'
  unlikedCount: 0,
  statusMessage: 'Ready on Likes page.',
};

const els = {
  statusBadge: document.getElementById('statusBadge'),
  noticeBanner: document.getElementById('noticeBanner'),
  noticeText: document.getElementById('noticeText'),
  openLikesLink: document.getElementById('openLikesLink'),
  counterText: document.getElementById('counterText'),
  progressBar: document.getElementById('progressBar'),
  statusDetail: document.getElementById('statusDetail'),
  batchSize: document.getElementById('batchSize'),
  minDelay: document.getElementById('minDelay'),
  maxDelay: document.getElementById('maxDelay'),
  maxLimit: document.getElementById('maxLimit'),
  startBtn: document.getElementById('startBtn'),
  pauseBtn: document.getElementById('pauseBtn'),
  stopBtn: document.getElementById('stopBtn'),
  exportBtn: document.getElementById('exportBtn'),
  resetBtn: document.getElementById('resetBtn'),
};

let activeTabId = null;
let isOnLikesPage = false;
let isContentScriptReady = false;
let currentSettings = { ...DEFAULT_SETTINGS };
let currentState = { ...DEFAULT_STATE };

function clamp(value, min, max, fallback) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, Math.round(num)));
}

function readSettingsFromInputs() {
  const batchSize = clamp(els.batchSize.value, 5, 50, DEFAULT_SETTINGS.batchSize);
  let minDelay = clamp(els.minDelay.value, 1, 120, DEFAULT_SETTINGS.minDelay);
  let maxDelay = clamp(els.maxDelay.value, 1, 120, DEFAULT_SETTINGS.maxDelay);
  if (maxDelay < minDelay) {
    maxDelay = minDelay;
  }
  const maxLimit = clamp(els.maxLimit.value, 0, 10000, DEFAULT_SETTINGS.maxLimit);

  els.batchSize.value = batchSize;
  els.minDelay.value = minDelay;
  els.maxDelay.value = maxDelay;
  els.maxLimit.value = maxLimit;

  return { batchSize, minDelay, maxDelay, maxLimit };
}

async function saveSettings() {
  currentSettings = readSettingsFromInputs();
  await chrome.storage.local.set({ [STORAGE_KEYS.SETTINGS]: currentSettings });
  renderState();
}

function showNotice(message, { showLink = false, isError = false } = {}) {
  els.noticeText.textContent = message;
  els.noticeBanner.classList.remove('hidden', 'error');
  if (isError) {
    els.noticeBanner.classList.add('error');
  }
  els.openLikesLink.classList.toggle('hidden', !showLink);
}

function hideNotice() {
  els.noticeBanner.classList.add('hidden');
}

function renderState() {
  const { status, unlikedCount, statusMessage } = currentState;
  const maxLimit = currentSettings.maxLimit;

  // Status badge
  els.statusBadge.className = 'badge';
  if (status === 'running') {
    els.statusBadge.classList.add('badge-running');
    els.statusBadge.textContent = 'Running';
  } else if (status === 'paused') {
    els.statusBadge.classList.add('badge-paused');
    els.statusBadge.textContent = 'Paused';
  } else if (status === 'rate_limited') {
    els.statusBadge.classList.add('badge-stopped');
    els.statusBadge.textContent = 'Rate-limited / Stopped';
  } else if (status === 'stopped') {
    els.statusBadge.classList.add('badge-idle');
    els.statusBadge.textContent = 'Idle';
  } else {
    els.statusBadge.classList.add('badge-idle');
    els.statusBadge.textContent = 'Idle';
  }

  // Counter & progress bar
  const limitLabel = maxLimit > 0 ? maxLimit : '∞';
  els.counterText.textContent = `Removed: ${unlikedCount} / ${limitLabel}`;

  if (maxLimit > 0) {
    const pct = Math.min(100, Math.round((unlikedCount / maxLimit) * 100));
    els.progressBar.style.width = `${pct}%`;
  } else {
    els.progressBar.style.width = status === 'running' ? '100%' : '0%';
  }

  els.statusDetail.textContent = statusMessage || 'Ready.';

  // Controls & buttons
  const isRunning = status === 'running';
  const isPaused = status === 'paused';
  const isActive = isRunning || isPaused;

  els.batchSize.disabled = isActive;
  els.minDelay.disabled = isActive;
  els.maxDelay.disabled = isActive;
  els.maxLimit.disabled = isActive;

  const canControl = isOnLikesPage && isContentScriptReady;
  els.startBtn.disabled = !canControl || isActive;
  els.pauseBtn.disabled = !canControl || !isActive;
  els.pauseBtn.textContent = isPaused ? 'Resume' : 'Pause';
  els.stopBtn.disabled = !canControl || !isActive;
  els.resetBtn.disabled = isActive;
}

async function sendTabMessage(payload) {
  if (!activeTabId) return null;
  try {
    return await chrome.tabs.sendMessage(activeTabId, payload);
  } catch {
    return null;
  }
}

async function checkActiveTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  activeTabId = tab?.id ?? null;
  const url = tab?.url || '';

  isOnLikesPage = url.startsWith(INTERACTIONS_URL_PREFIX);

  if (!isOnLikesPage) {
    isContentScriptReady = false;
    showNotice(
      'Open Instagram "Your Activity -> Interactions" (Likes, Comments, Reposts, Story Replies, or Reviews) to start.',
      { showLink: true }
    );
    renderState();
    return;
  }

  const pong = await sendTabMessage({ type: 'IGMU_PING' });
  if (!pong?.ok) {
    isContentScriptReady = false;
    showNotice(
      'Extension loaded after page opened. Reload this Instagram tab once to connect.',
      { isError: true }
    );
    renderState();
    return;
  }

  isContentScriptReady = true;
  if (currentState.status === 'idle' && pong.tabLabel) {
    currentState.statusMessage = `Ready on ${pong.tabLabel} tab.`;
  }
  if (currentState.status === 'rate_limited') {
    showNotice(currentState.statusMessage || 'Auto-paused for safety.', { isError: true });
  } else {
    hideNotice();
  }
  renderState();
}

function escapeCsvCell(value) {
  const str = String(value ?? '');
  if (/[",\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

async function exportCsvLog() {
  const data = await chrome.storage.local.get([STORAGE_KEYS.LOGS]);
  const logs = Array.isArray(data[STORAGE_KEYS.LOGS]) ? data[STORAGE_KEYS.LOGS] : [];

  if (logs.length === 0) {
    showNotice('No unliked posts logged in this session yet.');
    return;
  }

  const header = ['timestamp', 'batch_unliked', 'total_unliked', 'post_links'];
  const rows = logs.map((entry) => [
    escapeCsvCell(entry.timestamp),
    escapeCsvCell(entry.batchCount),
    escapeCsvCell(entry.totalUnliked),
    escapeCsvCell((entry.links || []).join(' | ')),
  ]);

  const csvContent = [header.join(','), ...rows.map((r) => r.join(','))].join('\n');
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);

  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const a = document.createElement('a');
  a.href = url;
  a.download = `ig-digital-footprint-eraser-log-${stamp}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

async function init() {
  const stored = await chrome.storage.local.get([
    STORAGE_KEYS.SETTINGS,
    STORAGE_KEYS.STATE,
  ]);

  currentSettings = { ...DEFAULT_SETTINGS, ...(stored[STORAGE_KEYS.SETTINGS] || {}) };
  currentState = { ...DEFAULT_STATE, ...(stored[STORAGE_KEYS.STATE] || {}) };

  els.batchSize.value = currentSettings.batchSize;
  els.minDelay.value = currentSettings.minDelay;
  els.maxDelay.value = currentSettings.maxDelay;
  els.maxLimit.value = currentSettings.maxLimit;

  renderState();
  await checkActiveTab();

  // Keep popup synced with background content.js state updates
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (changes[STORAGE_KEYS.STATE]?.newValue) {
      currentState = { ...DEFAULT_STATE, ...changes[STORAGE_KEYS.STATE].newValue };
      if (currentState.status === 'rate_limited') {
        showNotice(currentState.statusMessage || 'Auto-paused for safety.', { isError: true });
      } else if (isOnLikesPage && isContentScriptReady) {
        hideNotice();
      }
      renderState();
    }
    if (changes[STORAGE_KEYS.SETTINGS]?.newValue) {
      currentSettings = { ...DEFAULT_SETTINGS, ...changes[STORAGE_KEYS.SETTINGS].newValue };
      renderState();
    }
  });

  for (const input of [els.batchSize, els.minDelay, els.maxDelay, els.maxLimit]) {
    input.addEventListener('change', saveSettings);
  }

  els.startBtn.addEventListener('click', async () => {
    await saveSettings();
    const res = await sendTabMessage({ type: 'IGMU_START', settings: currentSettings });
    if (!res?.ok) {
      showNotice(res?.error || 'Could not start automation on this tab.', { isError: true });
    }
  });

  els.pauseBtn.addEventListener('click', async () => {
    if (currentState.status === 'paused') {
      await saveSettings();
      await sendTabMessage({ type: 'IGMU_RESUME', settings: currentSettings });
    } else if (currentState.status === 'running') {
      await sendTabMessage({ type: 'IGMU_PAUSE' });
    }
  });

  els.stopBtn.addEventListener('click', async () => {
    await sendTabMessage({ type: 'IGMU_STOP' });
  });

  els.exportBtn.addEventListener('click', exportCsvLog);

  els.resetBtn.addEventListener('click', async () => {
    currentState = { ...DEFAULT_STATE };
    await chrome.storage.local.set({
      [STORAGE_KEYS.STATE]: currentState,
      [STORAGE_KEYS.LOGS]: [],
    });
    hideNotice();
    renderState();
  });
}

init();
