// Service worker: orchestrates export jobs (offscreen worker builds the CSV) and the download.
const OFFSCREEN_PATH = "offscreen.html";

async function ensureOffscreen() {
  const contexts = await chrome.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"] });
  if (contexts.length) return;
  await chrome.offscreen.createDocument({
    url: OFFSCREEN_PATH,
    reasons: ["BLOBS"],
    justification: "Translate comments and build the CSV file as a Blob for download."
  });
}

async function setJob(jobKey, patch) {
  const current = (await chrome.storage.local.get(jobKey))[jobKey] || {};
  await chrome.storage.local.set({ [jobKey]: { ...current, ...patch, updatedAt: Date.now() } });
}

const safeId = (value) => String(value || "post").replace(/[^A-Za-z0-9_-]/g, "");

async function startExport({ tabId, postId, rows, translate }) {
  const jobKey = `igx:${tabId}:${postId}`;
  await chrome.storage.local.set({ [jobKey]: { state: "starting", done: 0, total: 0, message: "", stats: null, updatedAt: Date.now() } });
  try {
    const settings = (await chrome.storage.local.get("settings")).settings || {};
    await ensureOffscreen();
    const filename = `instagram_comments_${safeId(postId)}_${new Date().toISOString().slice(0, 10)}.csv`;
    await chrome.runtime.sendMessage({
      target: "offscreen",
      type: "BUILD_CSV",
      job: { jobKey, postId: safeId(postId), rows, translate: Boolean(translate), apiKey: settings.apiKey || "", filename }
    });
  } catch (error) {
    await setJob(jobKey, { state: "error", message: error.message });
  }
  return jobKey;
}

async function finishExport(message) {
  try {
    const downloadId = await chrome.downloads.download({
      url: message.blobUrl,
      filename: message.filename,
      saveAs: false,
      conflictAction: "uniquify"
    });
    await chrome.storage.session.set({
      [`dl:${downloadId}`]: { jobKey: message.jobKey, blobUrl: message.blobUrl, filename: message.filename }
    });
    await setJob(message.jobKey, {
      state: "downloading", stats: message.stats, languages: message.languages,
      mode: message.mode, message: message.note || "", filename: message.filename, bytes: message.bytes
    });
  } catch (error) {
    await setJob(message.jobKey, { state: "error", message: `Download failed: ${error.message}` });
  }
}

chrome.downloads.onChanged.addListener(async (delta) => {
  if (!delta.state) return;
  const key = `dl:${delta.id}`;
  const entry = (await chrome.storage.session.get(key))[key];
  if (!entry) return;
  if (delta.state.current === "complete") await setJob(entry.jobKey, { state: "done" });
  else if (delta.state.current === "interrupted") await setJob(entry.jobKey, { state: "error", message: "The download was interrupted." });
  else return;
  await chrome.storage.session.remove(key);
  chrome.runtime.sendMessage({ target: "offscreen", type: "REVOKE", url: entry.blobUrl }).catch(() => {});
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type === "WHOAMI") {
    sendResponse({ tabId: sender.tab ? sender.tab.id : null });
    return false;
  }

  if (message.type === "EXPORT_COMMENTS") {
    if (!sender.tab || !Array.isArray(message.rows)) {
      sendResponse({ ok: false, error: "No comment data was provided." });
      return false;
    }
    startExport({ tabId: sender.tab.id, postId: message.postId, rows: message.rows, translate: message.translate })
      .then((jobKey) => sendResponse({ ok: true, jobKey }))
      .catch((error) => sendResponse({ ok: false, error: error.message }));
    return true;
  }

  if (message.target !== "background") return false;
  if (message.type === "EXPORT_PROGRESS") {
    const { type, target, jobKey, ...patch } = message;
    setJob(jobKey, patch);
  } else if (message.type === "EXPORT_DONE") {
    finishExport(message);
  } else if (message.type === "EXPORT_ERROR") {
    setJob(message.jobKey, { state: "error", message: message.error });
  }
  return false;
});
