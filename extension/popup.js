const CONTENT_SCRIPT_FILE = 'content.js';
const DEFAULT_KITTEN_VOICE = 'Bella';
const KITTEN_VOICES = ['Bella', 'Jasper', 'Luna', 'Bruno', 'Rosie', 'Hugo', 'Kiki', 'Leo'];

const readButton = document.getElementById('read');
const pauseButton = document.getElementById('pause');
const nextButton = document.getElementById('next');
const resumeButton = document.getElementById('resume');
const stopButton = document.getElementById('stop');
const voiceSelect = document.getElementById('voice-select');
const speedControl = document.getElementById('speed-control');
const speedValue = document.getElementById('speed-value');
const highlightToggle = document.getElementById('highlight-toggle');
const status = document.getElementById('status');
const result = document.getElementById('result');
const contentType = document.getElementById('content-type');
const pageTitle = document.getElementById('page-title');
const selectedText = document.getElementById('selected-text');
const pagePreview = document.getElementById('page-preview');
const segmentCount = document.getElementById('segment-count');
const backendPill = document.getElementById('backend-pill');
const engineHint = document.getElementById('engine-hint');

const appState = {
  restrictedPage: false,
  kittenRuntime: {
    state: 'idle',
    device: 'webgpu',
    error: null,
    warmupDone: false
  },
  preferences: {
    kittenVoiceName: DEFAULT_KITTEN_VOICE,
    speed: 1,
    highlight: true
  }
};

initializePopup();

readButton.addEventListener('click', async () => {
  setStatus('Preparing this page for listening...');
  result.hidden = true;

  try {
    const tabId = await getActiveTabId();
    const summary = await runReaderAction(tabId, 'summary');

    if (!summary || !summary.supported) {
      result.hidden = true;
      throw new Error(summary?.message || 'This page is not a supported article-style page.');
    }

    if (!summary.textFound) {
      throw new Error('No readable article content found on this page.');
    }

    updatePreview(summary);

    const readingResult = await runReaderAction(tabId, 'start', {
      engine: 'kitten',
      voiceName: voiceSelect.value,
      rate: Number(speedControl.value),
      shouldHighlight: highlightToggle.checked
    });

    if (!readingResult?.ok) {
      throw new Error(readingResult?.message || 'Could not start reading.');
    }

    setStatus(readingResult.message || 'Reading started.');
    await refreshRuntimeState();
  } catch (error) {
    setStatus(`Could not start reading: ${error.message}`);
  }
});

pauseButton.addEventListener('click', () => handlePlayerAction('pause', 'Pausing playback...', 'Playback paused.'));
resumeButton.addEventListener('click', () => handlePlayerAction('resume', 'Resuming playback...', 'Playback resumed.'));
nextButton.addEventListener('click', () => handlePlayerAction('next', 'Skipping the current segment...', 'Skipped the current segment.'));
stopButton.addEventListener('click', () => handlePlayerAction('stop', 'Stopping playback...', 'Playback stopped.'));

voiceSelect.addEventListener('change', persistPreferences);
speedControl.addEventListener('input', async () => {
  updateSpeedLabel();
  await persistPreferences();
});
highlightToggle.addEventListener('change', persistPreferences);

async function initializePopup() {
  updateSpeedLabel();
  await restorePreferences();
  populateVoiceOptions();
  updateVoiceAvailability(false);
  await refreshRuntimeState();
  updateRuntimePill();
  updateHint();

  readButton.disabled = !appState.restrictedPage && !appState.kittenRuntime.warmupDone;
  setStatus(
    appState.restrictedPage
      ? 'Open a regular article page to use ReadIt.'
      : appState.kittenRuntime.warmupDone
        ? 'Kitten TTS is warmed up and ready to read.'
        : 'Loading Kitten in the background for a faster first read...'
  );

  void preloadKittenInBackground();
}

async function handlePlayerAction(action, pendingMessage, successMessage) {
  setStatus(pendingMessage);

  try {
    const tabId = await getActiveTabId();
    const response = await runReaderAction(tabId, action, {
      engine: 'kitten',
      voiceName: voiceSelect.value,
      rate: Number(speedControl.value),
      shouldHighlight: highlightToggle.checked
    });
    setStatus(response?.message || successMessage);
  } catch (error) {
    setStatus(`Could not ${action} playback: ${error.message}`);
  }
}

function setStatus(message) {
  status.innerHTML = `<span class="status-label">Status</span>${message}`;
}

function updatePreview(summary) {
  contentType.textContent = summary.contentTypeLabel || 'Article';
  pageTitle.textContent = summary.title || 'No title found';
  selectedText.textContent = summary.selection || 'No selected text';
  pagePreview.textContent = summary.preview || 'No readable paragraph found';
  segmentCount.textContent = String(summary.segmentCount || 0);
  result.hidden = false;
}

function updateSpeedLabel() {
  speedValue.textContent = `${Number(speedControl.value).toFixed(1)}x`;
}

function populateVoiceOptions() {
  voiceSelect.innerHTML = '';
  KITTEN_VOICES.forEach((voiceName) => appendOption(voiceSelect, voiceName, voiceName));

  if (appState.preferences.kittenVoiceName && KITTEN_VOICES.includes(appState.preferences.kittenVoiceName)) {
    voiceSelect.value = appState.preferences.kittenVoiceName;
  } else {
    voiceSelect.value = KITTEN_VOICES[0];
  }
}

function updateVoiceAvailability(disabled) {
  voiceSelect.disabled = disabled;
}

function updateRuntimePill() {
  if (appState.restrictedPage) {
    backendPill.textContent = 'Unsupported Tab';
    backendPill.className = 'pill warm';
    return;
  }

  if (appState.kittenRuntime.state === 'ready') {
    backendPill.textContent = appState.kittenRuntime.warmupDone
      ? `Kitten Ready - ${appState.kittenRuntime.device.toUpperCase()}`
      : `Kitten Loaded - ${appState.kittenRuntime.device.toUpperCase()}`;
    backendPill.className = 'pill online';
    return;
  }

  if (appState.kittenRuntime.state === 'loading') {
    backendPill.textContent = 'Warming Up';
    backendPill.className = 'pill warm';
    return;
  }

  if (appState.kittenRuntime.state === 'error') {
    backendPill.textContent = 'Kitten Error';
    backendPill.className = 'pill warm';
    return;
  }

  backendPill.textContent = 'Kitten Standby';
  backendPill.className = 'pill warm';
}

function updateHint() {
  if (appState.restrictedPage) {
    engineHint.textContent = 'ReadIt works on normal web pages like blogs, articles, and news stories, not browser internal pages.';
    return;
  }

  if (appState.kittenRuntime.state === 'error') {
    engineHint.textContent = 'Kitten hit a loading problem on this page. Refresh the tab and reopen the popup to retry.';
    return;
  }

  engineHint.textContent = 'Kitten TTS runs inside the extension using ONNX Runtime. Voices are available immediately, and ReadIt warms the model up in the background.';
}

async function restorePreferences() {
  try {
    const stored = await chrome.storage.local.get({
      kittenVoiceName: DEFAULT_KITTEN_VOICE,
      speed: 1,
      highlight: true
    });

    appState.preferences = {
      kittenVoiceName: stored.kittenVoiceName || DEFAULT_KITTEN_VOICE,
      speed: Number(stored.speed ?? 1),
      highlight: Boolean(stored.highlight)
    };

    speedControl.value = String(appState.preferences.speed);
    highlightToggle.checked = appState.preferences.highlight;
    updateSpeedLabel();
  } catch (error) {
    // Ignore preference restore failures.
  }
}

async function persistPreferences() {
  appState.preferences.kittenVoiceName = voiceSelect.value;
  appState.preferences.speed = Number(speedControl.value);
  appState.preferences.highlight = highlightToggle.checked;

  try {
    await chrome.storage.local.set(appState.preferences);
  } catch (error) {
    // Ignore preference save failures.
  }
}

async function refreshRuntimeState() {
  appState.restrictedPage = false;

  try {
    const tabId = await getActiveTabId();
    const statusPayload = await runReaderAction(tabId, 'kitten-status');
    appState.kittenRuntime = { ...appState.kittenRuntime, ...(statusPayload?.runtime || {}) };
  } catch (error) {
    if (String(error.message || '').includes('Cannot access')) {
      appState.restrictedPage = true;
    } else {
      appState.kittenRuntime.state = 'error';
      appState.kittenRuntime.error = error.message;
    }
  }

  readButton.disabled = !appState.restrictedPage && !appState.kittenRuntime.warmupDone;
}

function appendOption(select, value, label) {
  const option = document.createElement('option');
  option.value = value;
  option.textContent = label;
  select.appendChild(option);
}

async function getActiveTabId() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });

  if (!tab || !tab.id) {
    throw new Error('No active tab found.');
  }

  return tab.id;
}

async function ensureReaderAvailable(tabId) {
  try {
    await chrome.tabs.sendMessage(tabId, { type: 'readit', action: 'ping' });
    return;
  } catch (error) {
    const message = String(error?.message || '');
    if (!message.includes('Receiving end does not exist')) {
      throw error;
    }
  }

  await chrome.scripting.executeScript({
    target: { tabId },
    files: [CONTENT_SCRIPT_FILE]
  });
}

async function runReaderAction(tabId, action, settings = {}) {
  await ensureReaderAvailable(tabId);
  return chrome.tabs.sendMessage(tabId, { type: 'readit', action, settings });
}

async function preloadKittenInBackground() {
  if (appState.restrictedPage || appState.kittenRuntime.warmupDone) {
    return;
  }

  try {
    const tabId = await getActiveTabId();
    appState.kittenRuntime.state = 'loading';
    updateRuntimePill();
    updateVoiceAvailability(true);

    const response = await runReaderAction(tabId, 'preload');
    appState.kittenRuntime = { ...appState.kittenRuntime, ...(response?.runtime || {}) };

    updateRuntimePill();
    updateHint();
    updateVoiceAvailability(false);
    readButton.disabled = !appState.kittenRuntime.warmupDone;

    if (appState.kittenRuntime.warmupDone) {
      setStatus('Kitten TTS is warmed up and ready.');
    }
  } catch (error) {
    appState.kittenRuntime.state = 'error';
    appState.kittenRuntime.error = error.message;
    updateRuntimePill();
    updateHint();
    updateVoiceAvailability(false);
    setStatus(`Kitten warm-up failed: ${error.message}`);
  }
}








