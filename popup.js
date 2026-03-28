const readButton = document.getElementById("read");
const pauseButton = document.getElementById("pause");
const nextButton = document.getElementById("next");
const resumeButton = document.getElementById("resume");
const stopButton = document.getElementById("stop");
const voiceSelect = document.getElementById("voice-select");
const speedControl = document.getElementById("speed-control");
const speedValue = document.getElementById("speed-value");
const highlightToggle = document.getElementById("highlight-toggle");
const status = document.getElementById("status");
const result = document.getElementById("result");
const pageTitle = document.getElementById("page-title");
const selectedText = document.getElementById("selected-text");
const pagePreview = document.getElementById("page-preview");
const segmentCount = document.getElementById("segment-count");

initializePopup();

readButton.addEventListener("click", async () => {
  status.textContent = "Preparing the page for reading...";
  result.hidden = true;

  try {
    const tabId = await getActiveTabId();
    const summary = await runReaderAction(tabId, "summary");

    if (!summary || !summary.textFound) {
      throw new Error("No readable text found on this page.");
    }

    pageTitle.textContent = summary.title || "No title found";
    selectedText.textContent = summary.selection || "No selected text";
    pagePreview.textContent = summary.preview || "No readable paragraph found";
    segmentCount.textContent = String(summary.segmentCount || 0);
    result.hidden = false;

    const readingResult = await runReaderAction(tabId, "start", {
      voiceName: voiceSelect.value,
      rate: Number(speedControl.value),
      shouldHighlight: highlightToggle.checked
    });

    status.textContent = readingResult?.message || "Reading started.";
  } catch (error) {
    status.textContent = `Could not start reading: ${error.message}`;
  }
});

pauseButton.addEventListener("click", async () => {
  status.textContent = "Pausing playback...";

  try {
    const tabId = await getActiveTabId();
    const response = await runReaderAction(tabId, "pause");
    status.textContent = response?.message || "Playback paused.";
  } catch (error) {
    status.textContent = `Could not pause playback: ${error.message}`;
  }
});

resumeButton.addEventListener("click", async () => {
  status.textContent = "Resuming playback...";

  try {
    const tabId = await getActiveTabId();
    const response = await runReaderAction(tabId, "resume");
    status.textContent = response?.message || "Playback resumed.";
  } catch (error) {
    status.textContent = `Could not resume playback: ${error.message}`;
  }
});

nextButton.addEventListener("click", async () => {
  status.textContent = "Skipping the current segment...";

  try {
    const tabId = await getActiveTabId();
    const response = await runReaderAction(tabId, "next");
    status.textContent = response?.message || "Skipped the current segment.";
  } catch (error) {
    status.textContent = `Could not skip the current segment: ${error.message}`;
  }
});

stopButton.addEventListener("click", async () => {
  status.textContent = "Stopping playback...";

  try {
    const tabId = await getActiveTabId();
    const response = await runReaderAction(tabId, "stop");
    status.textContent = response?.message || "Playback stopped.";
  } catch (error) {
    status.textContent = `Could not stop playback: ${error.message}`;
  }
});

function initializePopup() {
  loadVoices();
  window.speechSynthesis.addEventListener("voiceschanged", loadVoices);
  updateSpeedLabel();
  speedControl.addEventListener("input", updateSpeedLabel);
}

function updateSpeedLabel() {
  speedValue.textContent = `${Number(speedControl.value).toFixed(1)}x`;
}

function loadVoices() {
  const voices = window.speechSynthesis.getVoices();
  const previousValue = voiceSelect.value;

  voiceSelect.innerHTML = "";

  const defaultOption = document.createElement("option");
  defaultOption.value = "";
  defaultOption.textContent = "Default browser voice";
  voiceSelect.appendChild(defaultOption);

  voices
    .slice()
    .sort((firstVoice, secondVoice) => firstVoice.name.localeCompare(secondVoice.name))
    .forEach((voice) => {
      const option = document.createElement("option");
      option.value = voice.name;
      option.textContent = `${voice.name} (${voice.lang})`;
      voiceSelect.appendChild(option);
    });

  if (previousValue && voices.some((voice) => voice.name === previousValue)) {
    voiceSelect.value = previousValue;
  }
}

async function getActiveTabId() {
  const [tab] = await chrome.tabs.query({
    active: true,
    currentWindow: true
  });

  if (!tab || !tab.id) {
    throw new Error("No active tab found.");
  }

  return tab.id;
}

async function runReaderAction(tabId, action, settings = {}) {
  const [{ result: scriptResult }] = await chrome.scripting.executeScript({
    target: { tabId },
    func: runReaderActionOnPage,
    args: [action, settings]
  });

  return scriptResult;
}

function runReaderActionOnPage(action, settings) {
  function normalizeText(text) {
    return text.replace(/\s+/g, " ").trim();
  }

  function getContentRoot() {
    return (
      document.querySelector("article") ||
      document.querySelector("main") ||
      document.body
    );
  }

  function isIgnoredByContainer(element) {
    return Boolean(
      element.closest(
        "nav, header, footer, aside, form, button, dialog, [role='navigation'], [aria-hidden='true']"
      )
    );
  }

  function isStandaloneUrl(text) {
    return /^(https?:\/\/|www\.)\S+$/i.test(text);
  }

  function isHeadingElement(element) {
    return /^H[1-6]$/.test(element.tagName);
  }

  function isMetadataLine(text) {
    return (
      /^\d+\s+min\s+read$/i.test(text) ||
      /^(updated|published)\s+/i.test(text) ||
      /^\d{1,2}\s+[A-Za-z]{3,9}\s+\d{4}$/i.test(text)
    );
  }

  function isLikelyPromoOrShare(text) {
    return /^(share|tweet|post|follow|sign up|get started|powered by)\b/i.test(text);
  }

  function hasTooManyLinks(element, text) {
    const links = Array.from(element.querySelectorAll("a[href]"));

    if (!links.length) {
      return false;
    }

    const linkedText = normalizeText(
      links.map((link) => link.innerText || link.getAttribute("href") || "").join(" ")
    );

    return linkedText && linkedText.length >= text.length * 0.8;
  }

  function isProbablyJunkSegment(element, text) {
    if (!text) {
      return true;
    }

    if (isIgnoredByContainer(element)) {
      return true;
    }

    if (isMetadataLine(text) || isLikelyPromoOrShare(text)) {
      return true;
    }

    if (isStandaloneUrl(text)) {
      return true;
    }

    if (hasTooManyLinks(element, text) && text.split(" ").length < 16) {
      return true;
    }

    if (!isHeadingElement(element) && text.length < 40) {
      return true;
    }

    return false;
  }

  function collectReadableSegments() {
    const selection = window.getSelection().toString().trim();

    if (selection) {
      return [
        {
          text: selection.slice(0, 12000),
          element: null
        }
      ];
    }

    const root = getContentRoot();
    const candidateSelectors = [
      "h1",
      "h2",
      "h3",
      "p",
      "li",
      "blockquote"
    ].join(", ");

    const seenTexts = new Set();

    return Array.from(root.querySelectorAll(candidateSelectors))
      .map((element) => ({
        element,
        text: normalizeText(element.innerText)
      }))
      .filter((segment) => !isProbablyJunkSegment(segment.element, segment.text))
      .filter((segment) => {
        if (seenTexts.has(segment.text)) {
          return false;
        }

        seenTexts.add(segment.text);
        return true;
      })
      .slice(0, 60);
  }

  function ensureReadItState() {
    if (!window.__readItState) {
      window.__readItState = {
        sessionId: 0,
        segments: [],
        currentIndex: 0,
        isPaused: false,
        isStopped: false,
        voiceName: "",
        rate: 1,
        shouldHighlight: true,
        highlightedElement: null
      };
    }

    return window.__readItState;
  }

  function clearReadItHighlight(state) {
    if (state.highlightedElement) {
      state.highlightedElement.classList.remove("readit-reading-highlight");
      state.highlightedElement = null;
    }
  }

  function injectHighlightStyles() {
    if (document.getElementById("readit-highlight-style")) {
      return;
    }

    const style = document.createElement("style");
    style.id = "readit-highlight-style";
    style.textContent = `
      .readit-reading-highlight {
        background: linear-gradient(120deg, rgba(255, 233, 122, 0.55), rgba(255, 196, 61, 0.7));
        outline: 3px solid rgba(224, 143, 19, 0.9);
        outline-offset: 4px;
        border-radius: 6px;
        transition: background 0.25s ease, outline-color 0.25s ease;
      }
    `;

    document.head.appendChild(style);
  }

  function finishReading(sessionId) {
    const state = ensureReadItState();

    if (state.sessionId !== sessionId) {
      return;
    }

    clearReadItHighlight(state);
    state.segments = [];
    state.currentIndex = 0;
    state.isPaused = false;
    state.isStopped = true;
  }

  function speakCurrentSegment(sessionId) {
    const state = ensureReadItState();

    if (state.sessionId !== sessionId || state.isPaused || state.isStopped) {
      return;
    }

    if (state.currentIndex >= state.segments.length) {
      finishReading(sessionId);
      return;
    }

    const currentSegment = state.segments[state.currentIndex];

    clearReadItHighlight(state);

    if (state.shouldHighlight && currentSegment.element) {
      state.highlightedElement = currentSegment.element;
      currentSegment.element.classList.add("readit-reading-highlight");
      currentSegment.element.scrollIntoView({
        behavior: "smooth",
        block: "center"
      });
    }

    const utterance = new SpeechSynthesisUtterance(currentSegment.text);
    const matchingVoice = window.speechSynthesis
      .getVoices()
      .find((voice) => voice.name === state.voiceName);

    if (matchingVoice) {
      utterance.voice = matchingVoice;
    }

    utterance.rate = state.rate;
    utterance.pitch = 1;
    utterance.volume = 1;

    utterance.onend = () => {
      const latestState = ensureReadItState();

      if (latestState.sessionId !== sessionId || latestState.isPaused || latestState.isStopped) {
        return;
      }

      latestState.currentIndex += 1;
      speakCurrentSegment(sessionId);
    };

    utterance.onerror = () => {
      const latestState = ensureReadItState();

      if (latestState.sessionId !== sessionId || latestState.isStopped) {
        return;
      }

      latestState.currentIndex += 1;
      speakCurrentSegment(sessionId);
    };

    window.speechSynthesis.speak(utterance);
  }

  const state = ensureReadItState();

  if (action === "summary") {
    const segments = collectReadableSegments();
    const selection = window.getSelection().toString().trim();

    return {
      title: document.title.trim(),
      selection,
      preview: segments[0]?.text || document.body.innerText.trim().slice(0, 240),
      segmentCount: segments.length,
      textFound: segments.length > 0
    };
  }

  if (action === "start") {
    const segments = collectReadableSegments();

    if (!segments.length) {
      return { ok: false, message: "No readable text found on this page." };
    }

    injectHighlightStyles();
    clearReadItHighlight(state);
    window.speechSynthesis.cancel();

    state.sessionId += 1;
    state.segments = segments;
    state.currentIndex = 0;
    state.isPaused = false;
    state.isStopped = false;
    state.voiceName = settings.voiceName || "";
    state.rate = Number(settings.rate) || 1;
    state.shouldHighlight = Boolean(settings.shouldHighlight);

    speakCurrentSegment(state.sessionId);

    return {
      ok: true,
      message: `Reading ${segments.length} segment${segments.length === 1 ? "" : "s"} aloud.`
    };
  }

  if (action === "pause") {
    if (!window.speechSynthesis.speaking && !window.speechSynthesis.paused) {
      return { ok: false, message: "Nothing is currently playing." };
    }

    state.isPaused = true;
    state.isStopped = false;
    window.speechSynthesis.pause();
    return { ok: true, message: "Playback paused." };
  }

  if (action === "resume") {
    if (!state.segments.length) {
      return { ok: false, message: "Nothing is ready to resume." };
    }

    state.isPaused = false;
    state.isStopped = false;

    if (window.speechSynthesis.paused) {
      window.speechSynthesis.resume();
    } else if (!window.speechSynthesis.speaking) {
      speakCurrentSegment(state.sessionId);
    }

    return { ok: true, message: "Playback resumed." };
  }

  if (action === "next") {
    if (!state.segments.length) {
      return { ok: false, message: "Nothing is currently playing." };
    }

    state.currentIndex += 1;
    state.isPaused = false;
    state.isStopped = false;
    state.sessionId += 1;
    const nextSessionId = state.sessionId;
    clearReadItHighlight(state);
    window.speechSynthesis.cancel();

    if (state.currentIndex >= state.segments.length) {
      finishReading(nextSessionId);
      return { ok: true, message: "Reached the end of the readable content." };
    }

    window.setTimeout(() => {
      const latestState = ensureReadItState();

      if (
        latestState.isStopped ||
        latestState.isPaused ||
        latestState.sessionId !== nextSessionId
      ) {
        return;
      }

      speakCurrentSegment(nextSessionId);
    }, 0);

    return { ok: true, message: "Skipped the current segment." };
  }

  if (action === "stop") {
    state.sessionId += 1;
    state.segments = [];
    state.currentIndex = 0;
    state.isPaused = false;
    state.isStopped = true;

    clearReadItHighlight(state);
    window.speechSynthesis.cancel();

    return { ok: true, message: "Playback stopped." };
  }

  return { ok: false, message: "Unknown action." };
}
