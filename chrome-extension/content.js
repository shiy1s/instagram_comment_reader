(() => {
  const GLOBAL_KEY = "__instagramCommentCollectorV2";
  if (globalThis[GLOBAL_KEY]) return;

  const POST_PATH = /^\/(?:[^/]+\/)?(?:p|reel)\/([A-Za-z0-9_-]+)(?:\/|$)/;
  const currentPost = () => {
    if (!["instagram.com", "www.instagram.com"].includes(location.hostname)) return null;
    const match = location.pathname.match(POST_PATH);
    return match ? { id: match[1], url: location.href.split("?")[0] } : null;
  };
  let post = currentPost();
  if (!post) return;

  let tabId = null;
  let storageKey = null;
  let running = false;
  let status = "Idle";
  let observer = null;
  let scrollTimer = null;
  let scanTimer = null;
  let saveTimer = null;
  let seenKeys = new Set();
  let comments = new Map();
  let lastError = "";

  const state = () => ({ count: comments.size, running, status, postUrl: post.url, error: lastError });

  function visible(element) {
    if (!element || !element.isConnected) return false;
    const style = getComputedStyle(element);
    return style.display !== "none" && style.visibility !== "hidden" && element.getClientRects().length > 0;
  }

  function isProfileLink(anchor) {
    try {
      const url = new URL(anchor.getAttribute("href"), location.origin);
      if (!["instagram.com", "www.instagram.com"].includes(url.hostname)) return false;
      const path = url.pathname.split("/").filter(Boolean);
      if (path.length !== 1) return false;
      return !["accounts", "about", "developer", "direct", "explore", "legal", "p", "reel", "reels", "stories", "web"].includes(path[0].toLowerCase());
    } catch { return false; }
  }

  function commentPermalink(row) {
    for (const anchor of row.querySelectorAll("a[href]")) {
      try {
        const url = new URL(anchor.getAttribute("href"), location.origin);
        if (!["instagram.com", "www.instagram.com"].includes(url.hostname)) continue;
        const match = url.pathname.match(/\/(?:[^/]+\/)?(?:p|reel)\/([^/]+)\/c\/(\d+)(?:\/r\/(\d+))?/);
        if (!match || match[1] !== post.id) continue;
        return { id: match[3] || match[2], isReply: Boolean(match[3]) };
      } catch { /* Ignore malformed links. */ }
    }
    return null;
  }

  function textFromRow(row, author) {
    const candidates = [...row.querySelectorAll('[dir="auto"], span, p')]
      .filter((element) => visible(element) &&
        !element.closest("a, button, time, [role='button'], h1, h2, h3") &&
        element.textContent.trim() &&
        element.textContent.trim() !== author &&
        element.textContent.trim().length < 5000);
    const leaves = candidates.filter((element) =>
      !candidates.some((other) => other !== element && other.contains(element))
    );
    return [...new Set(leaves.map((element) => element.textContent.trim()))]
      .filter((text) => !/^(like|reply|see translation|hide replies|view replies|more replies)$/i.test(text))
      .join(" ").replace(/\s+/g, " ").trim();
  }

  function commentsRoot() {
    const dialog = document.querySelector('[role="dialog"]');
    const main = document.querySelector("main");
    const articles = main ? [...main.querySelectorAll("article")] : [];
    const currentArticle = articles.find((article) => {
      for (const anchor of article.querySelectorAll("a[href]")) {
        try {
          const url = new URL(anchor.getAttribute("href"), location.origin);
          if (url.pathname.includes("/" + post.id + "/c/")) return true;
        } catch { /* Ignore malformed links. */ }
      }
      return false;
    }) || articles[0];
    return dialog || currentArticle || main || document.body;
  }

  function findCommentRows() {
    const rows = new Set();
    const scope = commentsRoot();
    const authors = [...scope.querySelectorAll("a[href]")].filter((a) => visible(a) && isProfileLink(a));

    for (const authorLink of authors) {
      let row = authorLink.closest("li");
      if (!row) {
        for (let node = authorLink.parentElement, depth = 0; node && depth < 12; node = node.parentElement, depth += 1) {
          if (node === scope || node.matches("main, article, body, html, [role='dialog']")) break;
          const profileCount = [...node.querySelectorAll("a[href]")].filter(isProfileLink).length;
          const hasTime = Boolean(node.querySelector("time"));
          const text = textFromRow(node, authorLink.textContent.trim());
          if (profileCount === 1 && text && (hasTime || depth >= 2)) {
            row = node;
            break;
          }
        }
      }
      if (!row || !row.isConnected || row.closest("header")) continue;
      const author = authorLink.textContent.trim();
      if (!author || author.length > 80 || !textFromRow(row, author)) continue;
      rows.add(row);
    }
    return [...rows];
  }

  function readComment(row) {
    const authorLink = [...row.querySelectorAll("a[href]")].find((a) => isProfileLink(a) && a.textContent.trim());
    if (!authorLink) return null;

    const username = authorLink.textContent.trim().replace(/^@/, "");
    const commentText = textFromRow(row, authorLink.textContent.trim());
    if (!commentText) return null;

    const time = row.querySelector("time");
    const timestamp = time?.getAttribute("datetime") || time?.textContent.trim() || "";
    const permalink = commentPermalink(row);
    const hasReplyControl = [...row.querySelectorAll("button, [role='button']")].some((button) =>
      /^reply$/i.test((button.getAttribute("aria-label") || button.textContent || "").trim())
    );
    if (!permalink && !hasReplyControl) return null;

    const likeText = [...row.querySelectorAll("button, [role='button'], span")]
      .map((element) => (element.getAttribute("aria-label") || "") + " " + (element.textContent || ""))
      .find((value) => /\b\d[\d,.]*\s*likes?\b/i.test(value));
    const likeMatch = likeText?.match(/(\d[\d,.]*)\s*likes?/i);
    const likeCount = likeMatch ? Number(likeMatch[1].replace(/[,.]/g, "")) : "";

    const nestedList = row.parentElement?.closest("li");
    const isReply = Boolean(permalink?.isReply || nestedList);
    const fallback = username + "\u0000" + commentText + "\u0000" + timestamp;
    const key = permalink?.id ? "id:" + permalink.id : "fallback:" + fallback;

    return { key, username, comment_text: commentText, timestamp, like_count: likeCount, is_reply: isReply ? "true" : "false" };
  }

  function persistSoon() {
    if (!storageKey) return;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      chrome.storage.local.set({
        [storageKey]: {
          postUrl: post.url, postId: post.id, rows: [...comments.values()],
          status, running, savedAt: new Date().toISOString()
        }
      }).catch((error) => { lastError = "Could not save progress: " + error.message; });
    }, 250);
  }

  function stopTimers() {
    clearTimeout(scrollTimer);
    clearTimeout(scanTimer);
    clearTimeout(saveTimer);
    scrollTimer = null;
    scanTimer = null;
    saveTimer = null;
  }

  function scan() {
    if (!running) return;
    const activePost = currentPost();
    if (!activePost || activePost.id !== post.id) {
      running = false;
      status = "Stopped";
      lastError = "The active tab navigated away from this post or reel.";
      stopTimers();
      observer?.disconnect();
      observer = null;
      persistSoon();
      return;
    }

    let changed = false;
    for (const row of findCommentRows()) {
      const record = readComment(row);
      if (!record || seenKeys.has(record.key)) continue;
      seenKeys.add(record.key);
      comments.set(record.key, record);
      changed = true;
    }
    if (changed) persistSoon();
  }

  function scheduleScan() {
    if (!running || scanTimer) return;
    scanTimer = setTimeout(() => { scanTimer = null; scan(); }, 180);
  }

  function commentsScroller() {
    const rows = findCommentRows();
    for (const row of rows) {
      for (let node = row.parentElement; node && node !== document.body; node = node.parentElement) {
        const style = getComputedStyle(node);
        if (node.clientHeight > 100 && node.scrollHeight > node.clientHeight + 20 &&
            ["auto", "scroll"].includes(style.overflowY)) return node;
      }
    }

    const root = commentsRoot();
    const controls = [...root.querySelectorAll("button, [role='button']")].filter((button) =>
      /(comments|replies)/i.test((button.getAttribute("aria-label") || "") + " " + (button.textContent || ""))
    );
    for (const control of controls) {
      for (let node = control.parentElement; node && node !== root.parentElement; node = node.parentElement) {
        const style = getComputedStyle(node);
        if (node.clientHeight > 100 && node.scrollHeight > node.clientHeight + 20 &&
            ["auto", "scroll"].includes(style.overflowY)) return node;
        if (node === root) break;
      }
    }

    const candidates = [root, ...root.querySelectorAll("*")].filter((node) => {
      if (!visible(node) || node.clientHeight <= 100 || node.scrollHeight <= node.clientHeight + 20) return false;
      const style = getComputedStyle(node);
      return ["auto", "scroll"].includes(style.overflowY) &&
        /(comment|repl)/i.test(node.textContent || "");
    });
    candidates.sort((a, b) => a.clientHeight - b.clientHeight);
    return candidates[0] || null;
  }

  function clickLoadMore(scope) {
    if (!scope) return;
    const pattern = /(load|view|see|show)\s+(?:(all|more|previous|\d+)\s+)?(comments|replies)|view replies|more replies/i;
    for (const button of scope.querySelectorAll("button, [role='button']")) {
      const label = (button.getAttribute("aria-label") || "") + " " + (button.textContent || "");
      if (visible(button) && !button.disabled && button.getAttribute("aria-disabled") !== "true" && pattern.test(label.trim())) {
        button.click();
      }
    }
  }

  function autoScroll() {
    if (!running) return;
    scan();
    const root = commentsRoot();
    clickLoadMore(root);
    const scroller = commentsScroller();
    if (scroller) {
      scroller.scrollBy({ top: Math.max(180, Math.floor(scroller.clientHeight * 0.65)), behavior: "smooth" });
    }
    status = "Collecting";
    persistSoon();
    scrollTimer = setTimeout(autoScroll, 900 + Math.floor(Math.random() * 700));
  }

  function csvEscape(value) {
    return '"' + String(value ?? "").replace(/"/g, '""') + '"';
  }

  function makeCsv() {
    const columns = ["username", "comment_text", "timestamp", "like_count", "is_reply"];
    const lines = [columns.map(csvEscape).join(",")];
    for (const row of comments.values()) lines.push(columns.map((column) => csvEscape(row[column])).join(","));
    return "\uFEFF" + lines.join("\r\n") + "\r\n";
  }

  function makeFilename() {
    const date = new Date().toISOString().slice(0, 10);
    return "instagram_comments_" + post.id + "_" + date + ".csv";
  }

  async function handle(message) {
    if (message.type === "initialize") {
      const activePost = currentPost();
      if (!Number.isInteger(message.tabId) || !activePost || message.postId !== activePost.id) {
        throw new Error("The active tab is no longer on an Instagram post or reel.");
      }
      if (post.id !== activePost.id) {
        running = false;
        stopTimers();
        observer?.disconnect();
        observer = null;
        post = activePost;
        comments = new Map();
        seenKeys = new Set();
        status = "Idle";
        lastError = "";
      }
      tabId = message.tabId;
      storageKey = "instagram-comment-collector:" + tabId + ":" + post.id;
      const saved = (await chrome.storage.local.get(storageKey))[storageKey];
      if (saved?.postUrl === post.url && Array.isArray(saved.rows)) {
        comments = new Map(saved.rows.map((row) => [row.key, row]));
        seenKeys = new Set(comments.keys());
        if (!running) status = saved.running ? "Stopped" : (saved.status || "Idle");
      }
      return { ok: true, state: state() };
    }

    if (!storageKey) throw new Error("The collector is not initialized. Close and reopen the extension.");
    if (message.type === "get-state") return { ok: true, state: state() };

    if (message.type === "start") {
      if (currentPost()?.id !== post.id) throw new Error("Open the original post or reel again before starting.");
      if (running) return { ok: true, state: state() };
      running = true;
      status = "Collecting";
      lastError = "";
      observer?.disconnect();
      observer = new MutationObserver(scheduleScan);
      observer.observe(document.body, {
        childList: true, subtree: true, characterData: true, attributes: true,
        attributeFilter: ["href", "datetime", "aria-label", "aria-expanded", "class", "style", "hidden"]
      });
      scan();
      autoScroll();
      return { ok: true, state: state() };
    }

    if (message.type === "stop") {
      if (running) scan();
      running = false;
      stopTimers();
      observer?.disconnect();
      observer = null;
      status = "Stopped";
      lastError = "";
      await chrome.storage.local.set({
        [storageKey]: {
          postUrl: post.url, postId: post.id, rows: [...comments.values()],
          status, running: false, savedAt: new Date().toISOString()
        }
      });
      return { ok: true, state: state(), csv: makeCsv(), filename: makeFilename() };
    }

    if (message.type === "mark-exported") {
      status = "Exported";
      await chrome.storage.local.set({
        [storageKey]: {
          postUrl: post.url, postId: post.id, rows: [...comments.values()],
          status, running: false, savedAt: new Date().toISOString()
        }
      });
      return { ok: true, state: state() };
    }

    throw new Error("Unknown collector command.");
  }

  globalThis[GLOBAL_KEY] = { state, handle };
  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message?.namespace !== "instagram-comment-collector") return false;
    handle(message).then(sendResponse).catch((error) => sendResponse({ ok: false, error: error.message }));
    return true;
  });
})();
