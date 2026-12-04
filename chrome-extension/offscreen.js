let activeBlobUrls = new Set();

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.target !== "offscreen") return false;

  if (message.type === "create-blob") {
    try {
      if (typeof message.csv !== "string") throw new Error("CSV content is missing.");
      const blob = new Blob([message.csv], { type: "text/csv;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      activeBlobUrls.add(url);
      sendResponse({ ok: true, url });
    } catch (error) {
      sendResponse({ ok: false, error: error.message });
    }
    return false;
  }

  if (message.type === "revoke-blob") {
    if (typeof message.url === "string" && activeBlobUrls.has(message.url)) {
      URL.revokeObjectURL(message.url);
      activeBlobUrls.delete(message.url);
    }
    sendResponse({ ok: true });
    return false;
  }

  return false;
});
