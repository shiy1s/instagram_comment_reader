const activeUrls = new Map();

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.target !== "offscreen" || message.type !== "download-csv") return false;

  (async () => {
    if (typeof message.csv !== "string" || typeof message.filename !== "string") {
      throw new Error("Invalid CSV download request.");
    }
    const blob = new Blob([message.csv], { type: "text/csv;charset=utf-8" });
    const objectUrl = URL.createObjectURL(blob);
    try {
      const downloadId = await chrome.downloads.download({
        url: objectUrl,
        filename: message.filename,
        saveAs: false,
        conflictAction: "uniquify"
      });
      activeUrls.set(downloadId, objectUrl);
      sendResponse({ ok: true, downloadId });
    } catch (error) {
      URL.revokeObjectURL(objectUrl);
      throw error;
    }
  })().catch((error) => sendResponse({ ok: false, error: error.message }));

  return true;
});

chrome.downloads.onChanged.addListener((delta) => {
  if (!delta.state || !["complete", "interrupted"].includes(delta.state.current)) return;
  const objectUrl = activeUrls.get(delta.id);
  if (objectUrl) {
    URL.revokeObjectURL(objectUrl);
    activeUrls.delete(delta.id);
  }
  chrome.runtime.sendMessage({
    target: "background",
    type: "download-finished",
    downloadId: delta.id
  }).catch(() => {});
});
