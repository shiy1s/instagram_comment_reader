const $ = (id) => document.getElementById(id);
let activeTabId = null;
let ready = false;
let busy = false;
const POST_PATH = /^\/(?:[^/]+\/)?(?:p|reel)\/([A-Za-z0-9_-]+)(?:\/|$)/;

function setError(message = "") { $("error").textContent = message; }

function getPost(urlText) {
  try {
    const url = new URL(urlText);
    if (!["instagram.com", "www.instagram.com"].includes(url.hostname)) return null;
    const match = url.pathname.match(POST_PATH);
    return match ? { id: match[1], url: url.href } : null;
  } catch { return null; }
}

function render(state) {
  if (!state) return;
  $("count").textContent = Number(state.count || 0).toLocaleString();
  $("status").textContent = state.status || "Idle";
  $("start").disabled = !ready || Boolean(state.running) || busy;
  $("stop").disabled = !ready || !state.running || busy;
}

async function sendToTab(message) {
  const result = await chrome.tabs.sendMessage(activeTabId, {
    namespace: "instagram-comment-collector",
    ...message
  });
  if (!result || !result.ok) throw new Error((result && result.error) || "Refresh the Instagram tab and reopen the extension.");
  if (result.state) render(result.state);
  return result;
}

async function initialize() {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  const tab = tabs[0];
  if (!tab || !tab.id || !tab.url) throw new Error("Open an Instagram post or reel first.");
  const post = getPost(tab.url);
  if (!post) throw new Error("This is not a post or reel. Open instagram.com/p/... or instagram.com/reel/... first.");

  activeTabId = tab.id;
  $("post").textContent = post.url;
  await chrome.scripting.executeScript({ target: { tabId: activeTabId }, files: ["content.js"] });
  const result = await sendToTab({ type: "initialize", tabId: activeTabId, postId: post.id });
  ready = true;
  render(result.state);
}

async function refreshState() {
  if (!ready || busy) return;
  try { render((await sendToTab({ type: "get-state" })).state); }
  catch (error) { setError(error.message); }
}

$("start").addEventListener("click", async () => {
  setError("");
  busy = true;
  $("status").textContent = "Starting…";
  try { render((await sendToTab({ type: "start" })).state); }
  catch (error) { setError(error.message); }
  finally { busy = false; await refreshState(); }
});

$("stop").addEventListener("click", async () => {
  setError("");
  busy = true;
  $("status").textContent = "Stopping and preparing CSV…";
  try {
    const result = await sendToTab({ type: "stop" });
    render(result.state);
    const download = await chrome.runtime.sendMessage({
      target: "background",
      type: "download-csv",
      csv: result.csv,
      filename: result.filename
    });
    if (!download || !download.ok) throw new Error((download && download.error) || "Chrome could not start the CSV download.");
    render((await sendToTab({ type: "mark-exported" })).state);
  } catch (error) {
    setError(error.message);
    $("status").textContent = "Stopped — export failed";
  } finally {
    busy = false;
    await refreshState();
  }
});

initialize().catch((error) => {
  ready = false;
  $("start").disabled = true;
  $("stop").disabled = true;
  setError(error.message);
});

const poll = setInterval(refreshState, 900);
window.addEventListener("unload", () => clearInterval(poll));
