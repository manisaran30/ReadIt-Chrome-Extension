# ReadIt

ReadIt is a Chrome extension that turns supported long-form web content into spoken audio with a cleaner, product-style listening experience.

It is designed for:

- news articles
- blog posts
- long-form articles

The extension extracts readable content from the active tab, filters out common junk, and reads the page aloud with playback controls and optional on-page highlighting.

## Product Experience

ReadIt now runs `Kitten TTS` directly in the browser inside the extension.

- `Kitten TTS`: the main speech engine, running on-device with ONNX Runtime
- `WebGPU`: used automatically when available for faster generation
- `WASM fallback`: used when WebGPU is unavailable
- `Browser Fallback`: optional backup voice mode if the device cannot run Kitten smoothly

That means users can load the extension and use it without running any separate backend server.

## Project Structure

- `extension/`: Chrome extension files, bundled content script, and ONNX runtime assets
- `src/`: source code for the browser-side Kitten TTS reader

## Features

- Read aloud supported article-style pages
- On-device Kitten TTS as the primary speech engine
- Automatic WebGPU or WASM runtime selection
- Browser fallback when needed
- Pause, resume, stop, and skip controls
- Kitten voice selection
- Speed control
- Paragraph highlighting while reading
- Floating in-page controller during playback
- Reject unsupported pages like generic homepages or non-article layouts
- Saved listening preferences using `chrome.storage`

## How It Works

1. The popup sends a command to the bundled content reader inside the current tab.
2. The content reader checks whether the page looks like a news article, blog post, or long-form article.
3. It extracts readable headings and content segments.
4. Kitten TTS loads on first use from the browser-side ONNX model.
5. The extension generates speech in the tab, highlights the current segment, and keeps a floating controller available while reading.

## Load The Extension

1. Open `chrome://extensions`
2. Enable `Developer mode`
3. Click `Load unpacked`
4. Select the `extension/` folder inside this project

Use this folder:

```text
D:\ReadIt Chrome Extension\extension
```

## Quick Start

1. Load the extension
2. Open a supported blog, article, or news page
3. Click the ReadIt extension icon
4. Leave `Kitten TTS` selected
5. Choose a voice and speed
6. Click `Read This Page`

On the first run, the model may take a little time to download and initialize. After that, it should feel much faster.

## Rebuild After Source Changes

If you change the files in `src/`, rebuild the extension bundle with:

```powershell
cd "D:\ReadIt Chrome Extension"
npm.cmd install
npm.cmd run build
```

Then reload the unpacked extension in Chrome.

## Supported Content

ReadIt is intended for:

- blogs
- news stories
- long-form articles

If the page does not look like supported editorial content, the extension shows a message instead of trying to read random page text.

## Notes

- No local Python server is required.
- Kitten TTS model files are fetched by the browser and cached after first use.
- WebGPU support depends on the browser and device; ReadIt falls back automatically when necessary.
- Browser internal pages like `chrome://` are not supported by normal extension scripting.

## Future Improvements

- Add extension icons and screenshots for a stronger Chrome Web Store-ready package
- Improve article detection for trickier editorial layouts
- Add better model download progress UI
- Add smarter audio caching across sessions
- Explore fully packaged local model assets for offline-first usage
