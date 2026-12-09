(async function init() {
  const manifest = (() => { try { return chrome.runtime.getManifest(); } catch { return {}; } })();
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const tabId = tab && tab.id && tab.url && /^https:\/\/(www\.)?instagram\.com\//.test(tab.url) ? tab.id : null;

  async function send(type, extra = {}) {
    if (tabId === null) throw new Error("Open an Instagram post or reel first.");
    const message = { target: "instagram-comment-collector", type, ...extra };
    let response;
    try {
      response = await chrome.tabs.sendMessage(tabId, message);
    } catch {
      // Tab was open before the extension was installed/reloaded: inject once and retry.
      await chrome.scripting.executeScript({ target: { tabId }, files: ["ui.js", "content.js"] });
      await new Promise((resolve) => setTimeout(resolve, 200));
      response = await chrome.tabs.sendMessage(tabId, message);
    }
    if (!response || !response.ok) throw new Error((response && response.error) || "The page did not respond. Reload the Instagram tab and try again.");
    return response.state;
  }

  const api = {
    mode: "popup",
    version: manifest.version || "",
    send,
    getJob: async (key) => (await chrome.storage.local.get(key))[key] || null,
    getSettings: async () => (await chrome.storage.local.get("settings")).settings || {},
    setSettings: (settings) => chrome.storage.local.set({ settings }),
    popOut: async () => { await send("FLOAT", { show: true }); window.close(); }
  };
  IGUI.mount(document.getElementById("root"), api);
})();
