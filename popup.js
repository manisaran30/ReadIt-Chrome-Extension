const readButton = document.getElementById("read");
const stopButton = document.getElementById("stop");
const status = document.getElementById("status");
const result = document.getElementById("result");
const pageTitle = document.getElementById("page-title");
const selectedText = document.getElementById("selected-text");
const pagePreview = document.getElementById("page-preview");

readButton.addEventListener("click", async () => {
  status.textContent = "Extracting page text...";
  result.hidden = true;

  try {
    const tabId = await getActiveTabId();
    const pageData = await runOnActiveTab(tabId, getReadableText);

    if (!pageData.text) {
      throw new Error("No readable text found on this page.");
    }

    pageTitle.textContent = pageData.title || "No title found";
    selectedText.textContent = pageData.selection || "No selected text";
    pagePreview.textContent = pageData.preview || "No readable paragraph found";

    status.textContent = "Starting audio playback...";
    await runOnActiveTab(tabId, speakTextOnPage, [pageData.text]);

    result.hidden = false;
    status.textContent = "Reading the current page aloud.";
  } catch (error) {
    status.textContent = `Could not inspect this page: ${error.message}`;
  }
});

stopButton.addEventListener("click", async () => {
  status.textContent = "Stopping playback...";

  try {
    const tabId = await getActiveTabId();
    await runOnActiveTab(tabId, stopSpeechOnPage);
    status.textContent = "Playback stopped.";
  } catch (error) {
    status.textContent = `Could not stop playback: ${error.message}`;
  }
});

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

async function runOnActiveTab(tabId, func, args = []) {
  const [{ result: scriptResult }] = await chrome.scripting.executeScript({
    target: { tabId },
    func,
    args
  });

  return scriptResult;
}

function getReadableText() {
  const selection = window.getSelection().toString().trim();
  const title = document.title.trim();

  const paragraphs = Array.from(
    document.querySelectorAll("article p, main p, p")
  )
    .map((paragraph) => paragraph.innerText.trim())
    .filter((text) => text.length > 40);

  const preview = paragraphs[0] || document.body.innerText.trim().slice(0, 240);
  const text = selection || paragraphs.join(" ").slice(0, 12000) || document.body.innerText.trim().slice(0, 12000);

  return {
    title,
    selection,
    preview,
    text
  };
}

function speakTextOnPage(text) {
  window.speechSynthesis.cancel();

  const utterance = new SpeechSynthesisUtterance(text);
  utterance.rate = 1;
  utterance.pitch = 1;
  utterance.volume = 1;

  window.speechSynthesis.speak(utterance);
}

function stopSpeechOnPage() {
  window.speechSynthesis.cancel();
}
