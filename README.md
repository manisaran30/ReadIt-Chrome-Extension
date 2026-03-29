# ReadIt

ReadIt is a Chrome extension that turns supported long-form web content into spoken audio.

It is designed for:

- news articles
- blog posts
- long-form articles

The extension extracts readable content from the active tab, filters out common junk, and plays the content aloud with playback controls and optional on-page highlighting.

## Project Structure

- `extension/`: Chrome extension files
- `backend/`: local Kitten TTS server

## Features

- Read aloud supported article-style pages
- Pause, resume, stop, and skip controls
- Voice selection
- Speed control
- Paragraph highlighting while reading
- Floating in-page controller during playback
- Reject unsupported pages like generic homepages or non-article layouts
- Kitten TTS backend integration for higher-quality speech

## How It Works

1. The extension checks whether the current page looks like a news article, blog post, or long-form article.
2. It extracts readable headings and content segments.
3. It sends each segment to the local Kitten TTS backend.
4. The backend returns audio for that segment.
5. The extension plays the audio and lets the user pause, resume, skip, or stop.

## Run The Backend

Open PowerShell:

```powershell
cd "D:\ReadIt Chrome Extension"
python -m venv .venv
cd ".\backend"
& "..\.venv\Scripts\Activate.ps1"
python -m pip install --upgrade pip
python -m pip install -r requirements.txt
python server.py
```

When it is running, these endpoints should be available:

- `http://127.0.0.1:8005/health`
- `http://127.0.0.1:8005/voices`

## Load The Extension

1. Open `chrome://extensions`
2. Enable `Developer mode`
3. Click `Load unpacked`
4. Select the `extension/` folder inside this project

Use this folder:

```text
D:\ReadIt Chrome Extension\extension
```

## Usage

1. Start the local Kitten TTS backend
2. Open a supported blog, article, or news page
3. Click the ReadIt extension icon
4. Choose a voice and speed
5. Click `Read Aloud`

While reading:

- `Pause` pauses playback
- `Resume` continues playback
- `Skip` jumps to the next segment
- `Stop` ends the reading session

The extension also shows a floating controller inside the page while reading is active.

## Supported Content

ReadIt is intended for:

- blogs
- news stories
- long-form articles

If the page does not look like supported editorial content, the extension shows a message instead of trying to read random page text.

## Notes

- The backend and extension are intentionally separated so Python cache files do not break Chrome extension loading.
- The backend currently runs locally on `http://127.0.0.1:8005`.
- A local Kitten TTS server must be running before `Read Aloud` will work.
- The backend can be started directly with `python server.py` from the `backend/` folder after activating the virtual environment.

## Future Improvements

- Better article detection for tricky layouts
- Audio caching across sessions
- Faster preloading of upcoming segments
- Hosted backend option instead of local-only setup
