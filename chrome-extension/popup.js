const $ = (id) => document.getElementById(id);

let activeTabId = null;
let validPost = false;
let pollHandle = null;

function getPostId(urlString) {
  try {
    const url = new URL(urlString);
    if (!["instagram.com", "www.instagram.com"].includes(url.hostname)) return null;
    const match = url.pathname.match(/^\/(p|reel)\/([A-Za-z0-9_-]+)\/?$/);
    return match ? match[2] : null;
  } catch {
    return null;
  }
}

function render(state) {
  $("count").textContent = Number(state.count || 0).toLocaleString();
  $("status").textContent = state.status || "Idle";
  $("start").disabled = !validPost || Boolean(state.running);
  $("stop").disabled = !validPost || !state.running;
  if (state.postUrl) $("post").textContent = state.postUrl;
  if (state.error) showError(state.error);
}

function showError(message) {
  $("error").textContent = message || "";
}

async function sendToContent(type, extra = {}) {
  if (activeTabId === null) throw new Error("No active Instagram post tab was found.");
  const response = await chrome.tabs.sendMessage(activeTabId, {
    target: "instagram-comment-collector",
    type,
    ...extra
  });
  if (!response?.ok) throw new Error(response?.error || "The content script did not respond. Reload the Instagram tab and try again.");
  if (response.state) render(response.state);
  return response;
}

async function initialize() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id || !tab.url) throw new Error("Open an Instagram post or reel first.");

  const postId = getPostId(tab.url);
  if (!postId) {
    $("post").textContent = "This is not a supported Instagram post or reel page.";
    throw new Error("Open a post URL (/p/...) or reel URL (/reel/...) and click the extension again.");
  }

  activeTabId = tab.id;
  validPost = true;
  $("post").textContent = tab.url;

  await chrome.scripting.executeScript({
    target: { tabId: activeTabId },
    files: ["content.js"]
  });

  await sendToContent("INITIALIZE", { tabId: activeTabId });
  await sendToContent("STATUS");

  pollHandle = setInterval(async () => {
    try {
      await sendToContent("STATUS");
    } catch (error) {
      showError(error.message);
    }
  }, 900);
}

$("start").addEventListener("click", async () => {
  showError("");
  $("start").disabled = true;
  try {
    await sendToContent("START");
  } catch (error) {
    showError(error.message);
    $("start").disabled = false;
  }
});

$("stop").addEventListener("click", async () => {
  showError("");
  $("stop").disabled = true;
  try {
    await sendToContent("STOP");
  } catch (error) {
    showError(error.message);
    $("stop").disabled = false;
  }
});

initialize().catch((error) => {
  $("status").textContent = "Idle";
  showError(error.message);
});

window.addEventListener("unload", () => {
  if (pollHandle) clearInterval(pollHandle);
});