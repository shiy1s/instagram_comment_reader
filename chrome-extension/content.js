(() => {
  const INSTANCE_KEY = "__instagramCommentCollectorV2";
  if (window[INSTANCE_KEY]) return;

  const POST_MATCH = location.pathname.match(/^\/(p|reel)\/([A-Za-z0-9_-]+)\/?$/);
  if (!["www.instagram.com", "instagram.com"].includes(location.hostname) || !POST_MATCH) return;

  const postId = POST_MATCH[2];
  const postUrl = `https://www.instagram.com/${POST_MATCH[1]}/${postId}/`;
  let storageKey = null;
  let tabId = null;
  let rows = new Map();
  let running = false;
  let initialized = false;
  let observer = null;
  let timer = null;
  let saveTimer = null;
  let lastError = "";
  const clickedButtons = new WeakSet();

  const state = () => ({
    count: rows.size,
    running,
    status: window[INSTANCE_KEY].status || "Idle",
    postUrl,
    error: lastError
  });

  function visible(element) {
    if (!element || !element.isConnected) return false;
    const style = getComputedStyle(element);
    return element.getClientRects().length > 0 &&
      style.display !== "none" &&
      style.visibility !== "hidden";
  }

  function normalizeText(value) {
    return String(value || "").replace(/\s+/g, " ").trim();
  }

  function commentIdFromAnchor(anchor) {
    try {
      const href = new URL(anchor.getAttribute("href"), location.origin);
      if (!["www.instagram.com", "instagram.com"].includes(href.hostname)) return null;
      const match = href.pathname.match(/^\/(?:[A-Za-z0-9_.]+\/)?(?:p|reel)\/([^/]+)\/c\/(\d+)(?:\/r\/(\d+))?\/?$/);
      if (!match || match[1] !== postId) return null;
      return match[3] || match[2];
    } catch {
      return null;
    }
  }

  function findCommentRow(permalink) {
    const listItem = permalink?.closest("li");
    if (listItem) return listItem;

    let current = permalink?.parentElement;
    while (current && current !== document.body && current !== document.documentElement) {
      const hasAuthor = [...current.querySelectorAll("a[href]")].some((anchor) => {
        if (anchor === permalink || commentIdFromAnchor(anchor)) return false;
        try {
          return /^\/[A-Za-z0-9_.]+\/?$/.test(new URL(anchor.href, location.origin).pathname);
        } catch {
          return false;
        }
      });
      if (hasAuthor && current.querySelector('[dir="auto"]')) return current;
      current = current.parentElement;
    }
    return null;
  }

  function extractText(row) {
    const textNodes = [...row.querySelectorAll('[dir="auto"]')].filter((element) => {
      if (!visible(element)) return false;
      if (row.matches("li") && element.closest("li") !== row) return false;
      if (element.closest("a, button, time, [role='button']")) return false;
      if (element.querySelector("button, time, [role='button']")) return false;
      return true;
    });
    const topLevel = textNodes.filter((element) =>
      !textNodes.some((other) => other !== element && other.contains(element))
    );
    return normalizeText(topLevel.map((element) => element.textContent).join(" "));
  }

  function extractUsername(row) {
    for (const link of row.querySelectorAll("a[href]")) {
      if (row.matches("li") && link.closest("li") !== row) continue;
      if (commentIdFromAnchor(link)) continue;
      try {
        const match = new URL(link.href, location.origin).pathname.match(/^\/([A-Za-z0-9_.]+)\/?$/);
        const username = match?.[1];
        if (username && !["explore", "accounts", "direct", "reels", "stories"].includes(username)) {
          return username;
        }
      } catch {
        // Ignore malformed links.
      }
    }
    return "";
  }

  function extractTimestamp(row) {
    const time = row.querySelector("time[datetime]");
    return time?.getAttribute("datetime") || normalizeText(time?.textContent);
  }

  function extractLikes(row) {
    const controls = [...row.querySelectorAll("button[aria-label], [role='button'][aria-label]")];
    for (const control of controls) {
      if (row.matches("li") && control.closest("li") !== row) continue;
      const match = (control.getAttribute("aria-label") || "").match(/([\d,.]+)\s*(?:likes?|me gusta|j'aime)/i);
      if (match) return match[1].replace(/,/g, "");
    }
    return "";
  }

  function isReply(permalink, row) {
    const href = permalink?.getAttribute("href") || "";
    if (/\/r\/\d+/.test(href)) return true;
    const parentList = row.parentElement?.closest("ul, ol");
    return Boolean(parentList && parentList.parentElement?.closest("li"));
  }

  function makeKey(record) {
    if (record.comment_id) return `id:${record.comment_id}`;
    return `fallback:${record.username.toLowerCase()}|${record.comment_text}|${record.timestamp}`;
  }

  function saveRecord(record) {
    if (!record.username && !record.comment_text) return;
    const key = makeKey(record);
    if (!rows.has(key)) rows.set(key, record);
  }

  function collectFrom(root = document) {
    if (!running) return;

    const anchors = new Set();
    if (root.matches?.("a[href]")) anchors.add(root);
    root.querySelectorAll?.('a[href*="/c/"]').forEach((anchor) => anchors.add(anchor));

    for (const anchor of anchors) {
      if (!visible(anchor)) continue;
      const commentId = commentIdFromAnchor(anchor);
      if (!commentId) continue;
      const row = findCommentRow(anchor);
      if (!row) continue;

      saveRecord({
        comment_id: commentId,
        username: extractUsername(row),
        comment_text: extractText(row),
        timestamp: extractTimestamp(row),
        like_count: extractLikes(row),
        is_reply: isReply(anchor, row)
      });
    }

    // Fallback for layouts where Instagram renders a comment row but omits its permalink.
    const postContainer = findPostContainer();
    if (postContainer) {
      const candidates = [];
      if (postContainer.matches?.("li")) candidates.push(postContainer);
      postContainer.querySelectorAll("li").forEach((item) => candidates.push(item));
      for (const row of candidates) {
        if (!visible(row) || row.querySelector('a[href*="/c/"]')) continue;
        if (!row.querySelector("time")) continue;
        const username = extractUsername(row);
        const commentText = extractText(row);
        if (!username || !commentText) continue;
        saveRecord({
          comment_id: "",
          username,
          comment_text: commentText,
          timestamp: extractTimestamp(row),
          like_count: extractLikes(row),
          is_reply: Boolean(row.parentElement?.closest("li"))
        });
      }
    }

    scheduleSave();
  }

  function findPostContainer() {
    const postLink = [...document.querySelectorAll("a[href]")].find((anchor) => {
      try {
        const path = new URL(anchor.href, location.origin).pathname;
        return path === `/p/${postId}/` || path === `/reel/${postId}/`;
      } catch {
        return false;
      }
    });
    if (postLink) return postLink.closest("article, [role='dialog']") || postLink.closest("main");
    const dialog = [...document.querySelectorAll("[role='dialog']")].find(visible);
    return dialog || document.querySelector("main article");
  }

  function scheduleSave() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveState, 1200);
  }

  async function saveState() {
    if (!storageKey) return;
    try {
      await chrome.storage.local.set({
        [storageKey]: {
          postUrl,
          tabId,
          status: window[INSTANCE_KEY].status || "Idle",
          running,
          rows: [...rows.values()],
          updatedAt: new Date().toISOString()
        }
      });
    } catch (error) {
      lastError = `Could not save collection progress: ${error.message}`;
    }
  }

  function findScrollContainer() {
    const permalink = document.querySelector('a[href*="/c/"]');
    let element = permalink ? findCommentRow(permalink) : findPostContainer();
    while (element && element !== document.body) {
      const style = getComputedStyle(element);
      if (element.scrollHeight > element.clientHeight + 30 &&
          ["auto", "scroll"].includes(style.overflowY)) return element;
      element = element.parentElement;
    }

    const dialogs = [...document.querySelectorAll('[role="dialog"]')].filter(visible);
    for (const dialog of dialogs) {
      const candidates = [dialog, ...dialog.querySelectorAll("*")];
      const scrollable = candidates.find((candidate) => {
        const style = getComputedStyle(candidate);
        return candidate.scrollHeight > candidate.clientHeight + 30 &&
          ["auto", "scroll"].includes(style.overflowY);
      });
      if (scrollable) return scrollable;
    }
    return document.scrollingElement || document.documentElement;
  }

  function expandMoreButtons(scrollContainer) {
    const pattern = /^(?:load|view|see|show)\s+(?:(?:all|more|previous|\d[\d,.]*)\s+)*(?:comments|replies)(?:\s*\(?\d[\d,.]*\)?)?$/i;
    const scope = scrollContainer === document.scrollingElement ? document : scrollContainer;
    for (const button of scope.querySelectorAll("button, [role='button']")) {
      if (!visible(button) || button.disabled || button.getAttribute("aria-disabled") === "true") continue;
      const label = normalizeText(button.getAttribute("aria-label") || button.textContent);
      if (pattern.test(label) && !clickedButtons.has(button)) {
        clickedButtons.add(button);
        button.click();
      }
    }
  }

  function randomDelay() {
    return 700 + Math.floor(Math.random() * 650);
  }

  function tick() {
    if (!running) return;
    const currentMatch = location.pathname.match(/^\/(p|reel)\/([A-Za-z0-9_-]+)\/?$/);
    if (!currentMatch || currentMatch[2] !== postId) {
      stopCollection("Stopped");
      lastError = "The tab navigated away from the original post. Start again on the intended post.";
      return;
    }

    collectFrom(document);
    const scrollContainer = findScrollContainer();
    expandMoreButtons(scrollContainer);
    scrollContainer.scrollTop += Math.max(250, Math.floor(scrollContainer.clientHeight * 0.7));
    timer = setTimeout(tick, randomDelay());
  }

  function startObserver() {
    observer?.disconnect();
    observer = new MutationObserver((mutations) => {
      if (!running) return;
      for (const mutation of mutations) {
        const target = mutation.target.nodeType === Node.ELEMENT_NODE
          ? mutation.target
          : mutation.target.parentElement;
        if (target) collectFrom(target);
        for (const node of mutation.addedNodes || []) {
          if (node.nodeType === Node.ELEMENT_NODE) collectFrom(node);
        }
      }
    });
    observer.observe(document.documentElement, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: ["href", "aria-label", "datetime", "dir"]
    });
  }

  function stopCollection(statusText = "Stopped") {
    running = false;
    observer?.disconnect();
    observer = null;
    clearTimeout(timer);
    timer = null;
    clearTimeout(saveTimer);
    saveTimer = null;
    window[INSTANCE_KEY].status = statusText;
  }

  async function initialize(message) {
    tabId = message.tabId;
    storageKey = `instagram-comment-collector:${postId}:tab-${tabId}`;
    if (initialized) return state();

    const saved = (await chrome.storage.local.get(storageKey))[storageKey];
    if (saved?.postUrl === postUrl && Array.isArray(saved.rows)) {
      rows = new Map();
      for (const record of saved.rows) rows.set(makeKey(record), record);
      window[INSTANCE_KEY].status = saved.status === "Exported" ? "Exported" : "Stopped";
    } else {
      window[INSTANCE_KEY].status = "Idle";
    }
    initialized = true;
    return state();
  }

  async function handleMessage(message) {
    if (message.type === "INITIALIZE") return initialize(message);
    if (!initialized) throw new Error("Collector is not initialized. Close and reopen the extension popup.");
    if (message.type === "STATUS") return state();

    if (message.type === "START") {
      if (running) return state();
      const currentMatch = location.pathname.match(/^\/(p|reel)\/([A-Za-z0-9_-]+)\/?$/);
      if (!currentMatch || currentMatch[2] !== postId) {
        throw new Error("This tab is no longer showing the post you opened the extension for.");
      }
      lastError = "";
      running = true;
      window[INSTANCE_KEY].status = "Collecting";
      collectFrom(document);
      startObserver();
      tick();
      await saveState();
      return state();
    }

    if (message.type === "STOP") {
      if (!running && window[INSTANCE_KEY].status === "Exported") return state();
      collectFrom(document);
      stopCollection("Stopped");
      await saveState();

      const response = await chrome.runtime.sendMessage({
        type: "DOWNLOAD_INSTAGRAM_CSV",
        postId,
        rows: [...rows.values()]
      });
      if (!response?.ok) {
        lastError = response?.error || "The CSV download could not be started.";
        await saveState();
        throw new Error(lastError);
      }

      window[INSTANCE_KEY].status = "Exported";
      await saveState();
      return state();
    }

    throw new Error("Unknown collector command.");
  }

  window[INSTANCE_KEY] = {
    status: "Idle",
    getState: state
  };

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message.target !== "instagram-comment-collector") return false;
    handleMessage(message)
      .then((result) => sendResponse({ ok: true, state: result }))
      .catch((error) => sendResponse({ ok: false, error: error.message, state: state() }));
    return true;
  });
})();