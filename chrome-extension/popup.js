let tabId;
let ready = false;
const byId = id => document.getElementById(id);

function showError(error) {
  byId("error").textContent = error.message || String(error);
}

function display(state) {
  byId("count").textContent = state.count.toLocaleString();
  byId("post").textContent = state.post;
  byId("status").textContent = state.status;
  byId("start").disabled = !ready || state.running;
  byId("pause").disabled = !state.running;
  byId("export").disabled = state.count === 0;
  byId("clear").disabled = state.count === 0;
  if (state.storageError) showError(new Error(state.storageError));
}

async function command(type, extra = {}) {
  const result = await chrome.tabs.sendMessage(tabId, {namespace: "messi-comments", type, ...extra});
  if (!result || !result.ok) throw new Error(result?.error || "Reload the post and reopen this extension.");
  display(result.state);
  return result;
}

async function initialize() {
  const [tab] = await chrome.tabs.query({active: true, currentWindow: true});
  if (!tab?.url) throw new Error("Open an Instagram post first.");
  const url = new URL(tab.url);
  if (!['instagram.com', 'www.instagram.com'].includes(url.hostname) ||
      !/^\/(?:[A-Za-z0-9_.]+\/)?(p|reel)\/[A-Za-z0-9_-]+(?:\/|$)/.test(url.pathname)) {
    throw new Error("Open the post directly, for example https://www.instagram.com/p/DctWzhYxElg/.");
  }
  tabId = tab.id;
  await chrome.scripting.executeScript({target: {tabId}, files: ["collector.js"]});
  await command("initialize", {tabId});
  ready = true;
  await command("status");
}

for (const type of ["start", "pause", "export", "clear"]) {
  byId(type).addEventListener("click", async () => {
    byId("error").textContent = "";
    if (type === "clear" && !confirm("Delete the saved collection for this tab? Export it first if you want to keep it.")) return;
    try {
      await command(type, {auto: byId("auto").checked});
    } catch (error) { showError(error); }
  });
}

initialize().catch(error => {
  byId("status").textContent = "Open a post to begin.";
  showError(error);
});
setInterval(() => {
  if (ready) command("status").catch(showError);
}, 1500);
