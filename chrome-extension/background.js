async function ensureOffscreenDocument() {
  const url = chrome.runtime.getURL("offscreen.html");
  const contexts = await chrome.runtime.getContexts({
    contextTypes: ["OFFSCREEN_DOCUMENT"],
    documentUrls: [url]
  });
  if (contexts.length === 0) {
    await chrome.offscreen.createDocument({
      url: "offscreen.html",
      reasons: ["BLOBS"],
      justification: "Create a Blob URL for downloading large CSV files without putting the CSV into a URL."
    });
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.target !== "background") return false;

  if (message.type === "download-csv") {
    (async () => {
      if (typeof message.csv !== "string" || typeof message.filename !== "string") {
        throw new Error("The CSV export data is missing.");
      }
      await ensureOffscreenDocument();
      const result = await chrome.runtime.sendMessage({
        target: "offscreen",
        type: "download-csv",
        csv: message.csv,
        filename: message.filename
      });
      if (!result?.ok) throw new Error((result && result.error) || "The download could not be started.");
      sendResponse(result);
    })().catch((error) => sendResponse({ ok: false, error: error.message }));
    return true;
  }

  if (message.type === "download-finished") {
    chrome.offscreen.closeDocument().catch(() => {});
    return false;
  }
  return false;
});
