const $ = (id) => document.getElementById(id);
const manifestInfo = (() => { try { return chrome.runtime.getManifest(); } catch { return {}; } })();
let tabId = null;
let pollHandle = null;
let lastState = { count: 0, running: false, status: "Idle", onPost: false };
let lastJob = null;

const isPostUrl = (u) => { try { const x = new URL(u); return ["instagram.com", "www.instagram.com"].includes(x.hostname) && /^\/(?:[A-Za-z0-9_.]+\/)?(?:p|reel|reels|tv)\/[A-Za-z0-9_-]+(?:\/|$)/.test(x.pathname); } catch { return false; } };
const showError = (message) => { $("error").textContent = message || ""; };

async function send(type, extra = {}) {
  const message = { target: "instagram-comment-collector", type, ...extra };
  let response;
  try {
    response = await chrome.tabs.sendMessage(tabId, message);
  } catch {
    // Tab was open before the extension was installed/reloaded: inject once and retry.
    await chrome.scripting.executeScript({ target: { tabId }, files: ["content.js"] });
    await new Promise((resolve) => setTimeout(resolve, 200));
    response = await chrome.tabs.sendMessage(tabId, message);
  }
  if (response && response.state) lastState = response.state;
  if (!response || !response.ok) throw new Error((response && response.error) || "The page did not respond. Reload the Instagram tab and try again.");
  return response.state;
}

function jobText(job) {
  switch (job.state) {
    case "starting": return { text: "Preparing export…" };
    case "translating": return { text: job.total ? `Translating ${job.done}/${job.total}` : "Translating…", detail: job.message || "", progress: job.total ? Math.round((job.done / job.total) * 100) : 0 };
    case "building": return { text: "Building CSV…", progress: 100 };
    case "downloading": return { text: "Saving file…", progress: 100 };
    case "done": {
      const s = job.stats || {};
      const parts = [`${s.total || 0} comments`];
      if (s.translated) parts.push(`${s.translated} translated`);
      if (s.original_english) parts.push(`${s.original_english} already English`);
      if (s.failed) parts.push(`${s.failed} failed`);
      return { text: "Exported ✓", detail: `${parts.join(" · ")} → ${job.filename || "Downloads"}${job.message ? ` (${job.message})` : ""}` };
    }
    case "error": return { text: "Export failed", detail: job.message || "" };
    default: return { text: "" };
  }
}

function render() {
  const s = lastState;
  const busy = lastJob && ["starting", "translating", "building", "downloading"].includes(lastJob.state) && s.status === "Exporting";
  $("count").textContent = Number(s.count || 0).toLocaleString();
  $("post").textContent = s.postUrl && !s.onPost ? `Collected from ${s.postUrl}` : (s.onPost ? `https://www.instagram.com/…/${s.currentPostId}/` : "Open an Instagram post or reel, then click Start.");

  let text = s.status || "Idle";
  let detail = s.hint || "";
  let progress = null;
  if (!s.running && s.status === "Exporting" && lastJob) {
    const info = jobText(lastJob);
    text = info.text || text; detail = info.detail || ""; progress = info.progress;
  }
  $("status").textContent = text;
  $("detail").textContent = detail;
  $("progress").style.display = progress === null || progress === undefined ? "none" : "block";
  if (progress !== null && progress !== undefined) $("progress").value = progress;

  $("start").disabled = s.running || busy || !s.onPost;
  $("stop").disabled = !s.running;
  $("export").disabled = s.running || busy || !s.count;
  $("reset").disabled = s.running || busy || !s.count;
  if (s.error) showError(s.error);
}

async function poll() {
  try {
    await send("STATUS");
    lastJob = lastState.jobKey ? (await chrome.storage.local.get(lastState.jobKey))[lastState.jobKey] || null : null;
    render();
  } catch (error) {
    showError(error.message);
  }
}

const options = () => ({ translate: $("translate").checked });

function bind(id, type) {
  $(id).addEventListener("click", async () => {
    showError("");
    $(id).disabled = true;
    try { await send(type, options()); } catch (error) { showError(error.message); }
    await poll();
  });
}
bind("start", "START"); bind("stop", "STOP"); bind("export", "EXPORT"); bind("reset", "RESET");

$("diag").addEventListener("click", async (event) => {
  event.preventDefault();
  try {
    const response = await chrome.tabs.sendMessage(tabId, { target: "instagram-comment-collector", type: "DIAG" });
    const text = JSON.stringify({ popupVersion: manifestInfo.version || "?", ...(response && response.state) }, null, 2);
    await navigator.clipboard.writeText(text);
    showError("");
    $("detail").textContent = "Diagnostics copied to the clipboard. Paste them into the chat.";
  } catch (error) {
    showError("Could not copy diagnostics: " + error.message);
  }
});

async function saveSettings() {
  await chrome.storage.local.set({ settings: { translate: $("translate").checked, apiKey: $("apikey").value.trim() } });
}
$("translate").addEventListener("change", saveSettings);
$("apikey").addEventListener("change", saveSettings);

(async function init() {
  $("version").textContent = "v" + (manifestInfo.version_name || manifestInfo.version || "?");
  const settings = (await chrome.storage.local.get("settings")).settings || {};
  $("translate").checked = settings.translate !== false;
  $("apikey").value = settings.apiKey || "";

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab || !tab.id || !tab.url || !/^https:\/\/(www\.)?instagram\.com\//.test(tab.url)) {
    $("post").textContent = "Open an Instagram post or reel first.";
    return;
  }
  tabId = tab.id;
  if (!isPostUrl(tab.url)) $("post").textContent = "This page is not a post or reel. Open one (…/p/… or …/reel/…).";
  await poll();
  pollHandle = setInterval(poll, 800);
})().catch((error) => showError(error.message));

window.addEventListener("unload", () => pollHandle && clearInterval(pollHandle));
