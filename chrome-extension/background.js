let offscreenCreation = null;

async function ensureOffscreenDocument() {
  const url = chrome.runtime.getURL("offscreen.html");
  const contexts = await chrome.runtime.getContexts({
    contextTypes: ["OFFSCREEN_DOCUMENT"],
    documentUrls: [url]
  });
  if (contexts.length > 0) return;
  if (!offscreenCreation) {
    offscreenCreation = chrome.offscreen.createDocument({
      url: "offscreen.html",
      reasons: ["BLOBS"],
      justification: "Create a Blob URL for downloading large CSV files."
    });
  }
  try {
    await offscreenCreation;
  } finally {
    offscreenCreation = null;
  }
}

async function cleanupDownload(downloadId) {
  const key = "csv-download:" + downloadId;
  const saved = (await chrome.storage.session.get(key))[key];
  if (!saved?.url) return;

  try {
    await chrome.runtime.sendMessage({
      target: "offscreen",
      type: "revoke-blob",
      url: saved.url
    });
  } catch { /* The offscreen document may already be closed. */ }

  await chrome.storage.session.remove(key);
  const remaining = await chrome.storage.session.get(null);
  const hasActiveDownloads = Object.keys(remaining).some((name) => name.startsWith("csv-download:"));
  if (!hasActiveDownloads) {
    chrome.offscreen.closeDocument().catch(() => {});
  }
}

chrome.downloads.onChanged.addListener((delta) => {
  if (!delta.state || !["complete", "interrupted"].includes(delta.state.current)) return;
  cleanupDownload(delta.id).catch(() => {});
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.target !== "background" || message.type !== "download-csv") return false;

  (async () => {
    if (typeof message.csv !== "string" || typeof message.filename !== "string") {
      throw new Error("The CSV export data is missing.");
    }

    await ensureOffscreenDocument();
    const blobResult = await chrome.runtime.sendMessage({
      target: "offscreen",
      type: "create-blob",
      csv: message.csv
    });
    if (!blobResult?.ok || !blobResult.url) {
      throw new Error((blobResult && blobResult.error) || "Could not prepare the CSV file.");
    }

    const downloadId = await chrome.downloads.download({
      url: blobResult.url,
      filename: message.filename,
      saveAs: false,
      conflictAction: "uniquify"
    });

    const key = "csv-download:" + downloadId;
    await chrome.storage.session.set({ [key]: { url: blobResult.url } });

    // Handle the unlikely case where the download completed before its ID was saved.
    const items = await chrome.downloads.search({ id: downloadId });
    if (items[0] && ["complete", "interrupted"].includes(items[0].state)) {
      await cleanupDownload(downloadId);
    }

    sendResponse({ ok: true, downloadId });
  })().catch((error) => sendResponse({ ok: false, error: error.message }));

  return true;
});
