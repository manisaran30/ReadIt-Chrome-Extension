
import * as ort from 'onnxruntime-web';
import { phonemize } from 'phonemizer';
import rawVoiceEmbeddings from './assets/kitten-voices.json';
import tokenizerData from './assets/kitten-tokenizer.json';

const MODEL_URL = 'https://raw.githubusercontent.com/clowerweb/kitten-tts-web-demo/main/public/tts-model/model_quantized.onnx';
const DEFAULT_VOICE = 'Bella';
const DEFAULT_RATE = 1;
const DEFAULT_ENGINE = 'kitten';
const MAX_SEGMENTS = 80;
const MAX_SELECTION_CHARS = 12000;
const MAX_SEGMENT_CHARS = 1400;
const TARGET_PLAYBACK_SEGMENT_CHARS = 780;
const MIN_SEGMENT_CHARS_FOR_STANDALONE = 280;
const CONTINUOUS_TARGET_SEGMENT_CHARS = 1100;
const MAX_MODEL_TOKEN_IDS = 480;
const JOIN_SILENCE_SAMPLES = 1800;
const PREFETCH_SEGMENT_COUNT = 4;
const KITTEN_VOICE_MAP = {
  Bella: 'expr-voice-2-f',
  Jasper: 'expr-voice-2-m',
  Luna: 'expr-voice-3-f',
  Bruno: 'expr-voice-3-m',
  Rosie: 'expr-voice-4-f',
  Hugo: 'expr-voice-4-m',
  Kiki: 'expr-voice-5-f',
  Leo: 'expr-voice-5-m'
};
const KITTEN_VOICES = Object.keys(KITTEN_VOICE_MAP);

ort.env.wasm.proxy = false;
ort.env.wasm.numThreads = 1;
ort.env.wasm.wasmPaths = chrome.runtime.getURL('vendor/onnxruntime/');

const kittenRuntime = {
  state: 'idle',
  device: 'webgpu',
  error: null,
  modelBufferPromise: null,
  tokenizerVocab: tokenizerData.model.vocab,
  webgpuSessionPromise: null,
  wasmSessionPromise: null,
  preloadPromise: null,
  generationQueue: Promise.resolve(),
  warmupDone: false
};

const voiceEmbeddings = Object.fromEntries(
  Object.entries(KITTEN_VOICE_MAP).map(([name, key]) => [name, new Float32Array(rawVoiceEmbeddings[key][0])])
);

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || message.type !== 'readit') {
    return undefined;
  }

  handleAction(message.action, message.settings || {})
    .then(sendResponse)
    .catch((error) => sendResponse({ ok: false, message: error.message }));

  return true;
});

async function handleAction(action, settings) {
  if (action === 'ping') {
    return { ok: true };
  }

  if (action === 'kitten-status') {
    return {
      ok: true,
      voices: KITTEN_VOICES,
      runtime: {
        state: kittenRuntime.state,
        device: kittenRuntime.device,
        error: kittenRuntime.error,
        warmupDone: kittenRuntime.warmupDone
      }
    };
  }

  if (action === 'preload') {
    await preloadKittenRuntime();
    return {
      ok: true,
      runtime: {
        state: kittenRuntime.state,
        device: kittenRuntime.device,
        error: kittenRuntime.error,
        warmupDone: kittenRuntime.warmupDone
      }
    };
  }

  return runReaderAction(action, settings);
}

function normalizeText(text) {
  return text.replace(/\s+/g, ' ').trim();
}

function elementTextDensity(element) {
  const text = normalizeText(element.innerText || '');
  const paragraphs = element.querySelectorAll('p').length;
  const headings = element.querySelectorAll('h1, h2, h3').length;
  return text.length + paragraphs * 120 + headings * 40;
}

function getContentRoot() {
  const candidates = [
    document.querySelector('article'),
    document.querySelector('main'),
    document.querySelector('[role="main"]'),
    ...Array.from(document.querySelectorAll('section, div')).slice(0, 120)
  ].filter(Boolean);

  if (!candidates.length) {
    return document.body;
  }

  return candidates
    .map((element) => ({ element, score: elementTextDensity(element) }))
    .sort((a, b) => b.score - a.score)[0].element;
}

function isIgnoredByContainer(element) {
  return Boolean(
    element?.closest(
      "nav, header, footer, aside, form, button, dialog, [role='navigation'], [aria-hidden='true'], .advertisement, .ad, .sidebar, .newsletter, .subscribe, .promo"
    )
  );
}

function isHidden(element) {
  if (!element) {
    return true;
  }

  const style = window.getComputedStyle(element);
  return style.display === 'none' || style.visibility === 'hidden';
}

function isStandaloneUrl(text) {
  return /^(https?:\/\/|www\.)\S+$/i.test(text);
}

function getStructuredContentTypes() {
  const foundTypes = new Set();
  const ogType = document.querySelector("meta[property='og:type']")?.getAttribute('content');

  if (ogType) {
    foundTypes.add(ogType.toLowerCase());
  }

  Array.from(document.querySelectorAll("script[type='application/ld+json']")).forEach((script) => {
    try {
      const parsed = JSON.parse(script.textContent);
      const items = Array.isArray(parsed) ? parsed : [parsed];

      items.forEach((item) => {
        const typeValue = item?.['@type'];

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
  return /^H[1-6]$/.test(element?.tagName || '');
}

function isListItemElement(element) {
  return /^LI$/.test(element?.tagName || '');
}

function classifyReadablePage(segments) {
  const structuredTypes = getStructuredContentTypes();
  const pathname = window.location.pathname.toLowerCase();
  const hasArticleContainer = Boolean(document.querySelector('article'));
  const contentWordCount = segments.reduce((total, segment) => total + segment.text.split(/\s+/).filter(Boolean).length, 0);
  const paragraphCount = segments.filter((segment) => !isHeadingElement(segment.element)).length;

  const looksLikeNews = structuredTypes.some((type) => type.includes('newsarticle')) || pathname.includes('/news');
  const looksLikeBlog = structuredTypes.some((type) => type.includes('blogposting')) || pathname.includes('/blog');
  const looksLikeArticleMeta = structuredTypes.some((type) => type.includes('article'));
  const hasEditorialDepth = paragraphCount >= 3 && contentWordCount >= 180;
  const pathSuggestsEditorial = /(blog|news|article|story|stories|post)/.test(pathname);

  if (looksLikeNews) {
    return { supported: true, contentTypeLabel: 'News' };
  }

  if (looksLikeBlog) {
    return { supported: true, contentTypeLabel: 'Blog' };
  }

  if (looksLikeArticleMeta || hasArticleContainer || pathSuggestsEditorial || hasEditorialDepth) {
    return { supported: true, contentTypeLabel: 'Article' };
  }

  return {
    supported: false,
    contentTypeLabel: 'Unsupported',
    message: 'ReadIt currently supports news stories, blog posts, and long-form articles.'
  };
}
function isMetadataLine(text) {
  return (
    /^\d+\s+min\s+read$/i.test(text) ||
    /^(updated|published|posted|written by)\s+/i.test(text) ||
    /^\d{1,2}\s+[A-Za-z]{3,9}\s+\d{4}$/i.test(text)
  );
}

function isLikelyPromoOrShare(text) {
  return /^(share|tweet|post|follow|sign up|get started|powered by|subscribe|join free|start free|try for free)\b/i.test(text);
}

function looksLikeNavigationLabel(text) {
  return /^(home|about|pricing|careers|contact|menu|search|login|sign in|sign up)$/i.test(text);
}

function hasTooManyLinks(element, text) {
  const links = Array.from(element.querySelectorAll('a[href]'));

  if (!links.length) {
    return false;
  }

  const linkedText = normalizeText(links.map((link) => link.innerText || link.getAttribute('href') || '').join(' '));
  return linkedText && linkedText.length >= text.length * 0.8;
}

function isProbablyJunkSegment(element, text) {
  if (!text || isHidden(element)) {
    return true;
  }

  if (isIgnoredByContainer(element)) {
    return true;
  }

  if (isMetadataLine(text) || isLikelyPromoOrShare(text) || isStandaloneUrl(text) || looksLikeNavigationLabel(text)) {
    return true;
  }

  if (/cookie|privacy policy|terms of service|all rights reserved/i.test(text)) {
    return true;
  }

  if (hasTooManyLinks(element, text) && text.split(' ').length < 18) {
    return true;
  }

  if (isListItemElement(element) && text.length >= 12) {
    return false;
  }

  if (!isHeadingElement(element) && text.length < 35) {
    return true;
  }

  return false;
}

function splitLongSegment(text) {
  if (text.length <= MAX_SEGMENT_CHARS) {
    return [text];
  }

  const parts = text.split(/(?<=[.!?])\s+/).map((part) => normalizeText(part)).filter(Boolean);
  const chunks = [];
  let current = '';

  for (const part of parts) {
    if (!current || current.length + part.length + 1 <= MAX_SEGMENT_CHARS) {
      current = current ? `${current} ${part}` : part;
      continue;
    }

    chunks.push(current);
    current = part;
  }

  if (current) {
    chunks.push(current);
  }

  return chunks.length ? chunks : [text];
}

function collectReadableSegments() {
  const selection = window.getSelection().toString().trim();

  if (selection) {
    return splitLongSegment(selection.slice(0, MAX_SELECTION_CHARS)).map((text) => ({ text, element: null }));
  }

  const root = getContentRoot();
  const candidateSelectors = ['h1', 'h2', 'h3', 'p', 'li', 'blockquote'].join(', ');
  const seenTexts = new Set();
  const segments = [];

  Array.from(root.querySelectorAll(candidateSelectors)).forEach((element) => {
    const text = normalizeText(element.innerText);

    if (isProbablyJunkSegment(element, text)) {
      return;
    }

    splitLongSegment(text).forEach((chunkText) => {
      const dedupeKey = chunkText.toLowerCase();

      if (seenTexts.has(dedupeKey)) {
        return;
      }

      seenTexts.add(dedupeKey);
      segments.push({ element, text: chunkText });
    });
  });

  return segments.slice(0, MAX_SEGMENTS);
}

function ensureReadItState() {
  if (!window.__readItState) {
    window.__readItState = {
      sessionId: 0,
      segments: [],
      currentIndex: 0,
      isPaused: false,
      isStopped: true,
      engine: DEFAULT_ENGINE,
      voiceName: DEFAULT_VOICE,
      rate: DEFAULT_RATE,
      shouldHighlight: true,
      highlightedElement: null,
      audioElement: null,
      audioUrl: null,
      utterance: null,
      runtimeDevice: 'webgpu',
      summaryCache: null,
      prefetchCache: new Map()
    };
  }

  return window.__readItState;
}

function clearReadItHighlight(state) {
  if (state.highlightedElement) {
    state.highlightedElement.classList.remove('readit-reading-highlight');
    state.highlightedElement = null;
  }
}

function injectHighlightStyles() {
  if (document.getElementById('readit-highlight-style')) {
    return;
  }

  const style = document.createElement('style');
  style.id = 'readit-highlight-style';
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

function injectReaderControllerStyles() {
  if (document.getElementById('readit-controller-style')) {
    return;
  }

  const style = document.createElement('style');
  style.id = 'readit-controller-style';
  style.textContent = `
    #readit-reader-controller {
      position: fixed;
      right: 18px;
      bottom: 18px;
      z-index: 2147483647;
      width: 288px;
      padding: 16px;
      border-radius: 18px;
      background: rgba(15, 27, 24, 0.94);
      color: white;
      box-shadow: 0 24px 48px rgba(0, 0, 0, 0.28);
      font-family: Aptos, Arial, sans-serif;
      border: 1px solid rgba(255, 255, 255, 0.08);
    }

    .readit-controller-kicker {
      font-size: 11px;
      letter-spacing: 0.08em;
      text-transform: uppercase;
      color: rgba(255, 255, 255, 0.6);
    }

    .readit-controller-title {
      margin-top: 4px;
      font-size: 16px;
      font-weight: 700;
    }

    .readit-controller-status {
      margin-top: 8px;
      font-size: 12px;
      color: rgba(255, 255, 255, 0.78);
      line-height: 1.4;
    }

    .readit-controller-actions {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 8px;
      margin-top: 14px;
    }

    .readit-controller-actions button {
      border: 0;
      border-radius: 10px;
      padding: 10px;
      background: #2b6f5d;
      color: white;
      font-size: 12px;
      font-weight: 700;
      cursor: pointer;
    }

    #readit-controller-stop {
      background: #9b3f30;
    }
  `;

  document.head.appendChild(style);
}
function injectReaderController() {
  const existingController = document.getElementById('readit-reader-controller');

  if (existingController) {
    existingController.remove();
  }

  const controller = document.createElement('div');
  controller.id = 'readit-reader-controller';
  controller.innerHTML = `
    <div class="readit-controller-kicker">ReadIt Active</div>
    <div class="readit-controller-title">On-device Kitten TTS</div>
    <div class="readit-controller-status" id="readit-controller-status">Preparing model...</div>
    <div class="readit-controller-actions">
      <button type="button" id="readit-controller-pause">Pause</button>
      <button type="button" id="readit-controller-resume">Resume</button>
      <button type="button" id="readit-controller-skip">Skip</button>
      <button type="button" id="readit-controller-stop">Stop</button>
    </div>
  `;

  document.body.appendChild(controller);

  controller.querySelector('#readit-controller-pause').onclick = () => runReaderAction('pause', {});
  controller.querySelector('#readit-controller-resume').onclick = () => {
    const state = ensureReadItState();
    runReaderAction('resume', { engine: state.engine, voiceName: state.voiceName, rate: state.rate, shouldHighlight: state.shouldHighlight });
  };
  controller.querySelector('#readit-controller-skip').onclick = () => {
    const state = ensureReadItState();
    runReaderAction('next', { engine: state.engine, voiceName: state.voiceName, rate: state.rate, shouldHighlight: state.shouldHighlight });
  };
  controller.querySelector('#readit-controller-stop').onclick = () => runReaderAction('stop', {});
}

function updateReaderControllerStatus(message) {
  const statusElement = document.getElementById('readit-controller-status');
  if (statusElement) {
    statusElement.textContent = message;
  }
}

function removeReaderController() {
  document.getElementById('readit-reader-controller')?.remove();
}

function cleanupActiveMedia(state) {
  if (state.audioElement) {
    state.audioElement.onended = null;
    state.audioElement.onerror = null;
    state.audioElement.pause();
    state.audioElement.src = '';
    state.audioElement = null;
  }

  if (state.audioUrl) {
    URL.revokeObjectURL(state.audioUrl);
    state.audioUrl = null;
  }
}

function getTokenizerId(char) {
  return kittenRuntime.tokenizerVocab[char] ?? kittenRuntime.tokenizerVocab['$'] ?? 0;
}

async function tokenizeText(text) {
  const phonemes = await phonemize(text, 'en-us');
  const bounded = `$${phonemes}$`;
  return bounded.split('').map((char) => getTokenizerId(char));
}

async function fetchModelBuffer() {
  if (!kittenRuntime.modelBufferPromise) {
    kittenRuntime.modelBufferPromise = fetch(MODEL_URL).then(async (response) => {
      if (!response.ok) {
        throw new Error('Failed to download the Kitten TTS model.');
      }

      return response.arrayBuffer();
    });
  }

  return kittenRuntime.modelBufferPromise;
}

async function createSession(device) {
  const modelBuffer = await fetchModelBuffer();
  return ort.InferenceSession.create(modelBuffer, {
    executionProviders: [device],
    graphOptimizationLevel: 'all'
  });
}

async function getKittenSession(preferredDevice = 'webgpu') {
  if (preferredDevice === 'webgpu') {
    if (!kittenRuntime.webgpuSessionPromise) {
      kittenRuntime.state = 'loading';
      kittenRuntime.webgpuSessionPromise = createSession('webgpu').catch((error) => {
        kittenRuntime.webgpuSessionPromise = null;
        throw error;
      });
    }

    try {
      const session = await kittenRuntime.webgpuSessionPromise;
      kittenRuntime.state = 'ready';
      kittenRuntime.device = 'webgpu';
      kittenRuntime.error = null;
      return { session, device: 'webgpu' };
    } catch (error) {
      return getKittenSession('wasm');
    }
  }

  if (!kittenRuntime.wasmSessionPromise) {
    kittenRuntime.state = 'loading';
    kittenRuntime.wasmSessionPromise = createSession('wasm').catch((error) => {
      kittenRuntime.wasmSessionPromise = null;
      throw error;
    });
  }

  const session = await kittenRuntime.wasmSessionPromise;
  kittenRuntime.state = 'ready';
  kittenRuntime.device = 'wasm';
  kittenRuntime.error = null;
  return { session, device: 'wasm' };
}

function makeWavBlob(floatAudio, sampleRate = 24000) {
  const pcm = new Int16Array(floatAudio.length);
  for (let i = 0; i < floatAudio.length; i += 1) {
    const sample = Math.max(-1, Math.min(1, floatAudio[i]));
    pcm[i] = sample < 0 ? sample * 0x8000 : sample * 0x7fff;
  }

  const buffer = new ArrayBuffer(44 + pcm.length * 2);
  const view = new DataView(buffer);
  const writeString = (offset, value) => {
    for (let i = 0; i < value.length; i += 1) {
      view.setUint8(offset + i, value.charCodeAt(i));
    }
  };

  writeString(0, 'RIFF');
  view.setUint32(4, 36 + pcm.length * 2, true);
  writeString(8, 'WAVE');
  writeString(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeString(36, 'data');
  view.setUint32(40, pcm.length * 2, true);

  for (let i = 0; i < pcm.length; i += 1) {
    view.setInt16(44 + i * 2, pcm[i], true);
  }

  return new Blob([buffer], { type: 'audio/wav' });
}

function splitTextForInference(text) {
  const normalized = normalizeText(text);

  if (!normalized) {
    return [text];
  }

  const sentences = normalized.split(/(?<=[.!?])\s+/).filter(Boolean);
  if (sentences.length > 1) {
    const midpoint = Math.ceil(sentences.length / 2);
    return [
      sentences.slice(0, midpoint).join(' '),
      sentences.slice(midpoint).join(' ')
    ].filter(Boolean);
  }

  const clauses = normalized.split(/[,;:]\s+/).filter(Boolean);
  if (clauses.length > 1) {
    const midpoint = Math.ceil(clauses.length / 2);
    return [
      clauses.slice(0, midpoint).join(', '),
      clauses.slice(midpoint).join(', ')
    ].filter(Boolean);
  }

  const words = normalized.split(/\s+/).filter(Boolean);
  if (words.length > 1) {
    const midpoint = Math.ceil(words.length / 2);
    return [
      words.slice(0, midpoint).join(' '),
      words.slice(midpoint).join(' ')
    ].filter(Boolean);
  }

  return [normalized];
}

function mergeWaveforms(parts) {
  const validParts = parts.filter((part) => part && part.length);
  if (!validParts.length) {
    return new Float32Array(0);
  }

  const totalLength = validParts.reduce((total, part, index) => {
    const joinGap = index === 0 ? 0 : JOIN_SILENCE_SAMPLES;
    return total + joinGap + part.length;
  }, 0);

  const merged = new Float32Array(totalLength);
  let offset = 0;

  validParts.forEach((part, index) => {
    if (index > 0) {
      offset += JOIN_SILENCE_SAMPLES;
    }
    merged.set(part, offset);
    offset += part.length;
  });

  return merged;
}

async function preloadKittenRuntime() {
  if (kittenRuntime.warmupDone) {
    return { device: kittenRuntime.device, warmupDone: true };
  }

  if (!kittenRuntime.preloadPromise) {
    kittenRuntime.preloadPromise = (async () => {
      kittenRuntime.state = 'loading';
      kittenRuntime.error = null;
      try {
        await generateKittenBlob('Hello world.', DEFAULT_VOICE, 1);
        kittenRuntime.warmupDone = true;
        kittenRuntime.state = 'ready';
        return { device: kittenRuntime.device, warmupDone: true };
      } catch (error) {
        kittenRuntime.state = 'error';
        kittenRuntime.error = error.message;
        throw error;
      } finally {
        kittenRuntime.preloadPromise = null;
      }
    })();
  }

  return kittenRuntime.preloadPromise;
}

async function runKittenInferenceQueued(task) {
  const runTask = kittenRuntime.generationQueue.then(task, task);
  kittenRuntime.generationQueue = runTask.catch(() => {});
  return runTask;
}

async function generateWaveformForText(text, voiceName, rate) {
  const tokenIds = await tokenizeText(text);

  if (tokenIds.length > MAX_MODEL_TOKEN_IDS) {
    const pieces = splitTextForInference(text);

    if (pieces.length <= 1) {
      throw new Error('This section is too large for Kitten to read safely.');
    }

    const waveforms = [];
    let device = kittenRuntime.device;

    for (const piece of pieces) {
      const partial = await generateWaveformForText(piece, voiceName, rate);
      waveforms.push(partial.waveform);
      device = partial.device;
    }

    return {
      waveform: mergeWaveforms(waveforms),
      device
    };
  }

  const inputIds = new BigInt64Array(tokenIds.map((id) => BigInt(id)));
  const speakerEmbedding = voiceEmbeddings[voiceName] || voiceEmbeddings[DEFAULT_VOICE];
  let active = await getKittenSession('webgpu');

  const runInference = async ({ session, device }) => {
    const inputs = {
      input_ids: new ort.Tensor('int64', inputIds, [1, inputIds.length]),
      style: new ort.Tensor('float32', speakerEmbedding, [1, speakerEmbedding.length]),
      speed: new ort.Tensor('float32', new Float32Array([rate]), [1])
    };

    const results = await session.run(inputs);
    return { waveform: results.waveform.data, device };
  };

  let output = await runInference(active);
  if (Number.isNaN(output.waveform[0])) {
    active = await getKittenSession('wasm');
    output = await runInference(active);
  }

  return {
    waveform: output.waveform,
    device: output.device
  };
}

async function generateKittenBlob(text, voiceName, rate) {
  return runKittenInferenceQueued(async () => {
    const output = await generateWaveformForText(text, voiceName, rate);

    const cleaned = new Float32Array(output.waveform.length);
    let maxAmplitude = 0;
    for (let i = 0; i < output.waveform.length; i += 1) {
      const value = Number.isNaN(output.waveform[i]) ? 0 : output.waveform[i];
      cleaned[i] = value;
      maxAmplitude = Math.max(maxAmplitude, Math.abs(value));
    }

    if (maxAmplitude < 0.0005) {
      throw new Error('Kitten generated nearly silent audio.');
    }

    if (maxAmplitude > 0 && maxAmplitude < 0.12) {
      const scale = 0.55 / maxAmplitude;
      for (let i = 0; i < cleaned.length; i += 1) {
        cleaned[i] *= scale;
      }
    }

    return {
      blob: makeWavBlob(cleaned, 24000),
      device: output.device
    };
  });
}
function getPageKey() {
  return `${location.href}::${document.title}`;
}

async function buildSummaryPayload() {
  const state = ensureReadItState();
  const pageKey = getPageKey();

  if (state.summaryCache && state.summaryCache.pageKey === pageKey) {
    return state.summaryCache;
  }

  const segments = collectReadableSegments();
  const selection = window.getSelection().toString().trim();
  const classification = classifyReadablePage(segments);

  const summary = {
    pageKey,
    segments,
    classification,
    payload: {
      supported: classification.supported,
      message: classification.message,
      contentTypeLabel: classification.contentTypeLabel,
      title: document.title.trim(),
      selection,
      preview: segments[0]?.text || document.body.innerText.trim().slice(0, 240),
      segmentCount: segments.length,
      textFound: segments.length > 0,
      voices: KITTEN_VOICES,
      kittenRuntime: {
        state: kittenRuntime.state,
        device: kittenRuntime.device,
        error: kittenRuntime.error,
        warmupDone: kittenRuntime.warmupDone
      }
    }
  };

  state.summaryCache = summary;
  return summary;
}

function buildPrefetchKey(text, voiceName, rate) {
  return `${voiceName}::${rate}::${text}`;
}

function clearPrefetchedAudio(state) {
  if (state.prefetchCache instanceof Map) {
    state.prefetchCache.forEach((entry) => {
      if (entry?.prepared?.url) {
        URL.revokeObjectURL(entry.prepared.url);
      }
    });
    state.prefetchCache.clear();
    return;
  }

  state.prefetchCache = new Map();
}

async function prefetchSegmentAudio(text, voiceName, rate) {
  const state = ensureReadItState();
  const prefetchKey = buildPrefetchKey(text, voiceName, rate);
  const cache = state.prefetchCache ?? new Map();
  state.prefetchCache = cache;
  const existing = cache.get(prefetchKey);

  if (existing?.prepared) {
    return existing.prepared;
  }

  if (existing?.promise) {
    return existing.promise;
  }

  const promise = (async () => {
    const generated = await generateKittenBlob(text, voiceName, rate);
    const prepared = { ...generated, url: URL.createObjectURL(generated.blob) };
    cache.set(prefetchKey, { prepared });
    return prepared;
  })().catch((error) => {
    cache.delete(prefetchKey);
    throw error;
  });

  cache.set(prefetchKey, { promise });
  return promise;
}

async function consumePrefetchedAudio(state, text, voiceName, rate) {
  const prefetchKey = buildPrefetchKey(text, voiceName, rate);
  const cache = state.prefetchCache ?? new Map();
  state.prefetchCache = cache;
  const entry = cache.get(prefetchKey);

  if (!entry) {
    return null;
  }

  cache.delete(prefetchKey);
  return entry.prepared ?? entry.promise ?? null;
}

function prefetchUpcomingSegments(state, fromIndex, count = PREFETCH_SEGMENT_COUNT) {
  for (let offset = 0; offset < count; offset += 1) {
    const segment = state.segments[fromIndex + offset];
    if (!segment) {
      break;
    }

    void prefetchSegmentAudio(segment.text, state.voiceName, state.rate).catch(() => {});
  }
}
function finishReading(sessionId) {
  const state = ensureReadItState();
  if (state.sessionId !== sessionId) {
    return;
  }

  cleanupActiveMedia(state);
  clearReadItHighlight(state);
  state.segments = [];
  state.currentIndex = 0;
  state.isPaused = false;
  state.isStopped = true;
  updateReaderControllerStatus('Finished');
  removeReaderController();
}

function advanceAfterSegment(sessionId) {
  const state = ensureReadItState();
  if (state.sessionId !== sessionId || state.isPaused || state.isStopped) {
    return;
  }

  state.currentIndex += 1;
  playCurrentSegment(sessionId);
}

function highlightCurrentSegment(state, segment) {
  clearReadItHighlight(state);
  if (state.shouldHighlight && segment.element) {
    state.highlightedElement = segment.element;
    segment.element.classList.add('readit-reading-highlight');
    segment.element.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }
}

async function playKittenSegment(sessionId, state, segment) {
  cleanupActiveMedia(state);
  updateReaderControllerStatus(`Generating Kitten audio for segment ${state.currentIndex + 1} of ${state.segments.length}`);

  try {
    let prepared = await consumePrefetchedAudio(state, segment.text, state.voiceName, state.rate);
    if (!prepared) {
      const generated = await generateKittenBlob(segment.text, state.voiceName, state.rate);
      prepared = { ...generated, url: URL.createObjectURL(generated.blob) };
    }

    const latestState = ensureReadItState();

    if (latestState.sessionId !== sessionId || latestState.isPaused || latestState.isStopped) {
      if (prepared?.url) {
        URL.revokeObjectURL(prepared.url);
      }
      return;
    }

    latestState.runtimeDevice = prepared.device;
    const audio = new Audio(prepared.url);
    latestState.audioUrl = prepared.url;
    latestState.audioElement = audio;

    audio.onended = () => advanceAfterSegment(sessionId);
    audio.onerror = () => advanceAfterSegment(sessionId);

    prefetchUpcomingSegments(latestState, latestState.currentIndex + 1, 2);

    updateReaderControllerStatus(`Playing segment ${latestState.currentIndex + 1} of ${latestState.segments.length} with ${latestState.voiceName} on ${prepared.device}`);
    audio.play().catch(() => updateReaderControllerStatus('Playback blocked. Press Resume to try again.'));
  } catch (error) {
    kittenRuntime.state = 'error';
    kittenRuntime.error = error.message;

    const latestState = ensureReadItState();
    if (latestState.sessionId !== sessionId || latestState.isStopped) {
      return;
    }

    kittenRuntime.state = 'error';
    kittenRuntime.error = error.message;
    updateReaderControllerStatus(`Audio failed: ${error.message}`);
  }
}

function playCurrentSegment(sessionId) {
  const state = ensureReadItState();
  if (state.sessionId !== sessionId || state.isPaused || state.isStopped) {
    return;
  }

  if (state.currentIndex >= state.segments.length) {
    finishReading(sessionId);
    return;
  }

  const segment = state.segments[state.currentIndex];
  highlightCurrentSegment(state, segment);

  playKittenSegment(sessionId, state, segment);
}

async function runReaderAction(action, settings) {
  const state = ensureReadItState();

  if (action === 'summary') {
    const summary = await buildSummaryPayload();
    return {
      ...summary.payload,
      kittenRuntime: {
        ...summary.payload.kittenRuntime,
        warmupDone: kittenRuntime.warmupDone
      }
    };
  }

  if (action === 'start') {
    await preloadKittenRuntime();
    const summary = await buildSummaryPayload();
    const segments = summary.segments;
    const classification = summary.classification;

    if (!classification.supported) {
      return { ok: false, message: classification.message };
    }

    if (!segments.length) {
      return { ok: false, message: 'No readable text found on this page.' };
    }

    injectHighlightStyles();
    injectReaderControllerStyles();
    injectReaderController();
    cleanupActiveMedia(state);
    clearReadItHighlight(state);
    clearPrefetchedAudio(state);

    state.sessionId += 1;
    state.segments = segments;
    state.currentIndex = 0;
    state.isPaused = false;
    state.isStopped = false;
    state.engine = 'kitten';
    state.voiceName = settings.voiceName || DEFAULT_VOICE;
    state.rate = Number(settings.rate) || DEFAULT_RATE;
    state.shouldHighlight = typeof settings.shouldHighlight === 'boolean' ? settings.shouldHighlight : true;

    const firstSegment = segments[0];
    if (firstSegment) {
      try {
        await prefetchSegmentAudio(firstSegment.text, state.voiceName, state.rate);
      } catch (error) {
        kittenRuntime.state = 'error';
        kittenRuntime.error = error.message;
        return { ok: false, message: error.message };
      }
    }
    prefetchUpcomingSegments(state, 1, PREFETCH_SEGMENT_COUNT);

    playCurrentSegment(state.sessionId);

    return {
      ok: true,
      message: `Reading this ${classification.contentTypeLabel.toLowerCase()} with Kitten in ${segments.length} segment${segments.length === 1 ? '' : 's'}.`
    };
  }

  if (action === 'pause') {
    if (!state.segments.length) {
      return { ok: false, message: 'Nothing is currently playing.' };
    }

    state.isPaused = true;
    state.isStopped = false;
    if (state.audioElement) {
      state.audioElement.pause();
    }

    updateReaderControllerStatus('Paused');
    return { ok: true, message: 'Playback paused.' };
  }

  if (action === 'resume') {
    if (!state.segments.length) {
      return { ok: false, message: 'Nothing is ready to resume.' };
    }

    state.isPaused = false;
    state.isStopped = false;
    state.engine = 'kitten';
    state.voiceName = settings.voiceName || state.voiceName;
    state.rate = Number(settings.rate) || state.rate;
    state.shouldHighlight = typeof settings.shouldHighlight === 'boolean' ? settings.shouldHighlight : state.shouldHighlight;

    if (state.audioElement && state.audioElement.paused) {
      await state.audioElement.play();
      updateReaderControllerStatus('Reading resumed');
      return { ok: true, message: 'Playback resumed.' };
    }

    playCurrentSegment(state.sessionId);
    updateReaderControllerStatus('Reading resumed');
    return { ok: true, message: 'Playback resumed.' };
  }

  if (action === 'next') {
    if (!state.segments.length) {
      return { ok: false, message: 'Nothing is currently playing.' };
    }

    state.currentIndex += 1;
    state.isPaused = false;
    state.isStopped = false;
    state.sessionId += 1;
    const nextSessionId = state.sessionId;

    cleanupActiveMedia(state);
    clearReadItHighlight(state);

    if (state.currentIndex >= state.segments.length) {
      finishReading(nextSessionId);
      return { ok: true, message: 'Reached the end of the readable content.' };
    }

    state.engine = 'kitten';
    state.voiceName = settings.voiceName || state.voiceName;
    state.rate = Number(settings.rate) || state.rate;
    if (typeof settings.shouldHighlight === 'boolean') {
      state.shouldHighlight = settings.shouldHighlight;
    }

    playCurrentSegment(nextSessionId);
    updateReaderControllerStatus('Skipped to the next segment');
    return { ok: true, message: 'Skipped the current segment.' };
  }

  if (action === 'stop') {
    state.sessionId += 1;
    state.segments = [];
    state.currentIndex = 0;
    state.isPaused = false;
    state.isStopped = true;

    cleanupActiveMedia(state);
    clearReadItHighlight(state);
    clearPrefetchedAudio(state);
    removeReaderController();

    return { ok: true, message: 'Playback stopped.' };
  }

  return { ok: false, message: 'Unknown action.' };
}

























