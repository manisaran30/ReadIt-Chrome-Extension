const KITTEN_TTS_API_BASE = "http://127.0.0.1:8005";
const FALLBACK_KITTEN_VOICES = [
  "Bella",
  "Jasper",
  "Luna",
  "Bruno",
  "Rosie",
  "Hugo",
  "Kiki",
  "Leo"
];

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
const contentType = document.getElementById("content-type");
const pageTitle = document.getElementById("page-title");
const selectedText = document.getElementById("selected-text");
const pagePreview = document.getElementById("page-preview");
const segmentCount = document.getElementById("segment-count");

initializePopup();

readButton.addEventListener("click", async () => {
  status.textContent = "Checking Kitten TTS and preparing the page...";
  result.hidden = true;

  try {
    await ensureBackendReady();

    const tabId = await getActiveTabId();
    const summary = await runReaderAction(tabId, "summary");

    if (!summary || !summary.supported) {
      result.hidden = true;
      throw new Error(summary?.message || "This page is not a supported article-style page.");
    }

    if (!summary.textFound) {
      throw new Error("No readable article content found on this page.");
    }

    contentType.textContent = summary.contentTypeLabel || "Article";
    pageTitle.textContent = summary.title || "No title found";
    selectedText.textContent = summary.selection || "No selected text";
    pagePreview.textContent = summary.preview || "No readable paragraph found";
    segmentCount.textContent = String(summary.segmentCount || 0);
    result.hidden = false;

    const readingResult = await runReaderAction(tabId, "start", {
      apiBase: KITTEN_TTS_API_BASE,
      voiceName: voiceSelect.value,
      rate: Number(speedControl.value),
      shouldHighlight: highlightToggle.checked
    });

    if (!readingResult?.ok) {
      throw new Error(readingResult?.message || "Could not start reading.");
    }

    status.textContent = readingResult.message || "Reading started.";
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
    await ensureBackendReady();

    const tabId = await getActiveTabId();
    const response = await runReaderAction(tabId, "resume", {
      apiBase: KITTEN_TTS_API_BASE
    });
    status.textContent = response?.message || "Playback resumed.";
  } catch (error) {
    status.textContent = `Could not resume playback: ${error.message}`;
  }
});

nextButton.addEventListener("click", async () => {
  status.textContent = "Skipping the current segment...";

  try {
    await ensureBackendReady();

    const tabId = await getActiveTabId();
    const response = await runReaderAction(tabId, "next", {
      apiBase: KITTEN_TTS_API_BASE
    });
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

async function initializePopup() {
  updateSpeedLabel();
  speedControl.addEventListener("input", updateSpeedLabel);
  await loadKittenVoices();
}

function updateSpeedLabel() {
  speedValue.textContent = `${Number(speedControl.value).toFixed(1)}x`;
}

async function loadKittenVoices() {
  let voices = FALLBACK_KITTEN_VOICES;

  try {
    const response = await fetch(`${KITTEN_TTS_API_BASE}/voices`);

    if (response.ok) {
      const payload = await response.json();

      if (Array.isArray(payload.voices) && payload.voices.length) {
        voices = payload.voices;
      }
    }
  } catch (error) {
    status.textContent = "Kitten TTS server not detected yet. Using default Kitten voice list.";
  }

  voiceSelect.innerHTML = "";

  voices.forEach((voiceName) => {
    const option = document.createElement("option");
    option.value = voiceName;
    option.textContent = voiceName;
    voiceSelect.appendChild(option);
  });
}

async function ensureBackendReady() {
  let response;

  try {
    response = await fetch(`${KITTEN_TTS_API_BASE}/health`);
  } catch (error) {
    throw new Error("Kitten TTS server is not running on http://127.0.0.1:8005.");
  }

  if (!response.ok) {
    throw new Error("Kitten TTS server did not respond successfully.");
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

  function getStructuredContentTypes() {
    const foundTypes = new Set();
    const ogType = document
      .querySelector("meta[property='og:type']")
      ?.getAttribute("content");

    if (ogType) {
      foundTypes.add(ogType.toLowerCase());
    }

    Array.from(document.querySelectorAll("script[type='application/ld+json']")).forEach((script) => {
      try {
        const parsed = JSON.parse(script.textContent);
        const items = Array.isArray(parsed) ? parsed : [parsed];

        items.forEach((item) => {
          const typeValue = item?.["@type"];

          if (Array.isArray(typeValue)) {
            typeValue.forEach((typeName) => foundTypes.add(String(typeName).toLowerCase()));
          } else if (typeValue) {
            foundTypes.add(String(typeValue).toLowerCase());
          }
        });
      } catch (error) {
        // Ignore malformed JSON-LD blocks.
      }
    });

    return Array.from(foundTypes);
  }

  function isHeadingElement(element) {
    return /^H[1-6]$/.test(element.tagName);
  }

  function classifyReadablePage(segments) {
    const structuredTypes = getStructuredContentTypes();
    const pathname = window.location.pathname.toLowerCase();
    const hasArticleContainer = Boolean(document.querySelector("article"));
    const contentWordCount = segments.reduce((total, segment) => {
      return total + segment.text.split(/\s+/).filter(Boolean).length;
    }, 0);
    const paragraphCount = segments.filter((segment) => !isHeadingElement(segment.element)).length;

    const looksLikeNews = structuredTypes.some((type) => type.includes("newsarticle")) || pathname.includes("/news");
    const looksLikeBlog = structuredTypes.some((type) => type.includes("blogposting")) || pathname.includes("/blog");
    const looksLikeArticleMeta = structuredTypes.some((type) => type.includes("article"));
    const hasEditorialDepth = paragraphCount >= 3 && contentWordCount >= 180;
    const pathSuggestsEditorial = /(blog|news|article|story|stories|post)/.test(pathname);

    if (looksLikeNews) {
      return { supported: true, contentTypeLabel: "News" };
    }

    if (looksLikeBlog) {
      return { supported: true, contentTypeLabel: "Blog" };
    }

    if (looksLikeArticleMeta || hasArticleContainer || pathSuggestsEditorial || hasEditorialDepth) {
      return { supported: true, contentTypeLabel: "Article" };
    }

    return {
      supported: false,
      contentTypeLabel: "Unsupported",
      message: "ReadIt currently supports news stories, blog posts, and long-form articles."
    };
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
        voiceName: "Bella",
        rate: 1,
        shouldHighlight: true,
        highlightedElement: null,
        audioElement: null,
        audioUrl: null,
        fetchController: null,
        prefetchedSegmentIndex: -1,
        prefetchedAudioBlob: null,
        prefetchController: null,
        apiBase: "http://127.0.0.1:8005"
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

  function injectReaderController() {
    const existingController = document.getElementById("readit-reader-controller");

    if (existingController) {
      existingController.remove();
    }

    const controller = document.createElement("div");
    controller.id = "readit-reader-controller";
    controller.innerHTML = `
      <div class="readit-controller-title">ReadIt</div>
      <div class="readit-controller-status" id="readit-controller-status">Generating Kitten audio...</div>
      <div class="readit-controller-actions">
        <button type="button" id="readit-controller-pause">Pause</button>
        <button type="button" id="readit-controller-resume">Resume</button>
        <button type="button" id="readit-controller-skip">Skip</button>
        <button type="button" id="readit-controller-stop">Stop</button>
      </div>
    `;

    document.body.appendChild(controller);

    controller.querySelector("#readit-controller-pause").onclick = () => {
      runReaderActionOnPage("pause", {});
    };

    controller.querySelector("#readit-controller-resume").onclick = () => {
      runReaderActionOnPage("resume", {
        apiBase: ensureReadItState().apiBase
      });
    };

    controller.querySelector("#readit-controller-skip").onclick = () => {
      runReaderActionOnPage("next", {
        apiBase: ensureReadItState().apiBase
      });
    };

    controller.querySelector("#readit-controller-stop").onclick = () => {
      runReaderActionOnPage("stop", {});
    };
  }

  function updateReaderControllerStatus(message) {
    const statusElement = document.getElementById("readit-controller-status");

    if (statusElement) {
      statusElement.textContent = message;
    }
  }

  function removeReaderController() {
    document.getElementById("readit-reader-controller")?.remove();
  }

  function injectReaderControllerStyles() {
    if (document.getElementById("readit-controller-style")) {
      return;
    }

    const style = document.createElement("style");
    style.id = "readit-controller-style";
    style.textContent = `
      #readit-reader-controller {
        position: fixed;
        right: 18px;
        bottom: 18px;
        z-index: 2147483647;
        width: 248px;
        padding: 14px;
        border-radius: 14px;
        background: rgba(20, 20, 20, 0.92);
        color: white;
        box-shadow: 0 20px 40px rgba(0, 0, 0, 0.28);
        font-family: Arial, sans-serif;
      }

      .readit-controller-title {
        font-size: 15px;
        font-weight: 700;
      }

      .readit-controller-status {
        margin-top: 6px;
        font-size: 12px;
        color: rgba(255, 255, 255, 0.78);
      }

      .readit-controller-actions {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 8px;
        margin-top: 12px;
      }

      .readit-controller-actions button {
        border: 0;
        border-radius: 9px;
        padding: 10px;
        background: #2b6f5d;
        color: white;
        font-size: 12px;
        cursor: pointer;
      }

      #readit-controller-stop {
        background: #9b3f30;
      }
    `;

    document.head.appendChild(style);
  }

  function cleanupAudio(state) {
    if (state.fetchController) {
      state.fetchController.abort();
      state.fetchController = null;
    }

    if (state.prefetchController) {
      state.prefetchController.abort();
      state.prefetchController = null;
    }

    if (state.audioElement) {
      state.audioElement.onended = null;
      state.audioElement.onerror = null;
      state.audioElement.pause();
      state.audioElement.src = "";
      state.audioElement = null;
    }

    if (state.audioUrl) {
      URL.revokeObjectURL(state.audioUrl);
      state.audioUrl = null;
    }

    state.prefetchedSegmentIndex = -1;
    state.prefetchedAudioBlob = null;
  }

  async function fetchSegmentAudioBlob(state, segmentText, signal) {
    const response = await fetch(`${state.apiBase}/tts`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        text: segmentText,
        voice: state.voiceName,
        speed: state.rate
      }),
      signal
    });

    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(errorText || "Kitten TTS request failed.");
    }

    return response.blob();
  }

  function maybePrefetchNextSegment(sessionId, currentIndex) {
    const state = ensureReadItState();
    const nextIndex = currentIndex + 1;

    if (
      state.sessionId !== sessionId ||
      state.isStopped ||
      nextIndex >= state.segments.length ||
      state.prefetchedSegmentIndex === nextIndex ||
      state.prefetchController
    ) {
      return;
    }

    const nextSegment = state.segments[nextIndex];
    const controller = new AbortController();
    state.prefetchController = controller;

    fetchSegmentAudioBlob(state, nextSegment.text, controller.signal)
      .then((audioBlob) => {
        const latestState = ensureReadItState();

        if (
          latestState.sessionId !== sessionId ||
          latestState.isStopped ||
          controller.signal.aborted
        ) {
          return;
        }

        latestState.prefetchedSegmentIndex = nextIndex;
        latestState.prefetchedAudioBlob = audioBlob;
      })
      .catch(() => {
        // Best-effort optimization only. Main playback path still works.
      })
      .finally(() => {
        const latestState = ensureReadItState();

        if (latestState.prefetchController === controller) {
          latestState.prefetchController = null;
        }
      });
  }

  function finishReading(sessionId) {
    const state = ensureReadItState();

    if (state.sessionId !== sessionId) {
      return;
    }

    cleanupAudio(state);
    clearReadItHighlight(state);
    state.segments = [];
    state.currentIndex = 0;
    state.isPaused = false;
    state.isStopped = true;
    updateReaderControllerStatus("Finished");
    removeReaderController();
  }

  async function playCurrentSegment(sessionId) {
    const state = ensureReadItState();

    if (state.sessionId !== sessionId || state.isPaused || state.isStopped) {
      return;
    }

    if (state.currentIndex >= state.segments.length) {
      finishReading(sessionId);
      return;
    }

    const currentSegment = state.segments[state.currentIndex];
    updateReaderControllerStatus(
      `Generating audio for segment ${state.currentIndex + 1} of ${state.segments.length}`
    );

    clearReadItHighlight(state);

    if (state.shouldHighlight && currentSegment.element) {
      state.highlightedElement = currentSegment.element;
      currentSegment.element.classList.add("readit-reading-highlight");
      currentSegment.element.scrollIntoView({
        behavior: "smooth",
        block: "center"
      });
    }

    cleanupAudio(state);

    let audioBlob;
    let controller = null;

    try {
      if (state.prefetchedSegmentIndex === state.currentIndex && state.prefetchedAudioBlob) {
        audioBlob = state.prefetchedAudioBlob;
        state.prefetchedSegmentIndex = -1;
        state.prefetchedAudioBlob = null;
      } else {
        controller = new AbortController();
        state.fetchController = controller;
        audioBlob = await fetchSegmentAudioBlob(state, currentSegment.text, controller.signal);
      }

      const latestState = ensureReadItState();

      if (
        latestState.sessionId !== sessionId ||
        latestState.isPaused ||
        latestState.isStopped
      ) {
        return;
      }

      latestState.fetchController = null;
      const audioUrl = URL.createObjectURL(audioBlob);
      const audio = new Audio(audioUrl);

      latestState.audioUrl = audioUrl;
      latestState.audioElement = audio;
      latestState.fetchController = null;

      audio.onended = () => {
        const nextState = ensureReadItState();

        if (
          nextState.sessionId !== sessionId ||
          nextState.isPaused ||
          nextState.isStopped
        ) {
          return;
        }

        nextState.currentIndex += 1;
        playCurrentSegment(sessionId);
      };

      audio.onerror = () => {
        const nextState = ensureReadItState();

        if (nextState.sessionId !== sessionId || nextState.isStopped) {
          return;
        }

        nextState.currentIndex += 1;
        playCurrentSegment(sessionId);
      };

      updateReaderControllerStatus(
        `Playing segment ${latestState.currentIndex + 1} of ${latestState.segments.length}`
      );

      maybePrefetchNextSegment(sessionId, latestState.currentIndex);

      audio.play().catch(() => {
        updateReaderControllerStatus("Playback blocked. Press Resume to try again.");
      });
    } catch (error) {
      if (controller?.signal.aborted) {
        return;
      }

      const latestState = ensureReadItState();
      latestState.fetchController = null;

      if (latestState.sessionId !== sessionId || latestState.isStopped) {
        return;
      }

      updateReaderControllerStatus(`Audio failed: ${error.message}`);
    }
  }

  const state = ensureReadItState();

  if (action === "summary") {
    const segments = collectReadableSegments();
    const selection = window.getSelection().toString().trim();
    const classification = classifyReadablePage(segments);

    return {
      supported: classification.supported,
      message: classification.message,
      contentTypeLabel: classification.contentTypeLabel,
      title: document.title.trim(),
      selection,
      preview: segments[0]?.text || document.body.innerText.trim().slice(0, 240),
      segmentCount: segments.length,
      textFound: segments.length > 0
    };
  }

  if (action === "start") {
    const segments = collectReadableSegments();
    const classification = classifyReadablePage(segments);

    if (!classification.supported) {
      return { ok: false, message: classification.message };
    }

    if (!segments.length) {
      return { ok: false, message: "No readable text found on this page." };
    }

    injectHighlightStyles();
    injectReaderControllerStyles();
    injectReaderController();
    clearReadItHighlight(state);
    cleanupAudio(state);

    state.sessionId += 1;
    state.segments = segments;
    state.currentIndex = 0;
    state.isPaused = false;
    state.isStopped = false;
    state.voiceName = settings.voiceName || "Bella";
    state.rate = Number(settings.rate) || 1;
    state.shouldHighlight = Boolean(settings.shouldHighlight);
    state.apiBase = settings.apiBase || "http://127.0.0.1:8005";

    playCurrentSegment(state.sessionId);

    return {
      ok: true,
      message: `Generating Kitten audio for this ${classification.contentTypeLabel.toLowerCase()} in ${segments.length} segment${segments.length === 1 ? "" : "s"}.`
    };
  }

  if (action === "pause") {
    if (!state.audioElement) {
      return { ok: false, message: "Nothing is currently playing." };
    }

    state.isPaused = true;
    state.isStopped = false;
    state.audioElement.pause();
    updateReaderControllerStatus("Paused");
    return { ok: true, message: "Playback paused." };
  }

  if (action === "resume") {
    if (!state.segments.length) {
      return { ok: false, message: "Nothing is ready to resume." };
    }

    state.isPaused = false;
    state.isStopped = false;

    if (settings.apiBase) {
      state.apiBase = settings.apiBase;
    }

    if (state.audioElement && state.audioElement.paused) {
      state.audioElement.play().catch(() => {
        updateReaderControllerStatus("Playback blocked. Press Resume again.");
      });
    } else if (!state.audioElement) {
      playCurrentSegment(state.sessionId);
    }

    updateReaderControllerStatus("Reading resumed");
    return { ok: true, message: "Playback resumed." };
  }

  if (action === "next") {
    if (!state.segments.length) {
      return { ok: false, message: "Nothing is currently playing." };
    }

    if (settings.apiBase) {
      state.apiBase = settings.apiBase;
    }

    state.currentIndex += 1;
    state.isPaused = false;
    state.isStopped = false;
    state.sessionId += 1;
    const nextSessionId = state.sessionId;
    clearReadItHighlight(state);
    cleanupAudio(state);

    if (state.currentIndex >= state.segments.length) {
      finishReading(nextSessionId);
      return { ok: true, message: "Reached the end of the readable content." };
    }

    playCurrentSegment(nextSessionId);
    updateReaderControllerStatus("Skipped to the next segment");
    return { ok: true, message: "Skipped the current segment." };
  }

  if (action === "stop") {
    state.sessionId += 1;
    state.segments = [];
    state.currentIndex = 0;
    state.isPaused = false;
    state.isStopped = true;

    clearReadItHighlight(state);
    cleanupAudio(state);
    removeReaderController();

    return { ok: true, message: "Playback stopped." };
  }

  return { ok: false, message: "Unknown action." };
}
