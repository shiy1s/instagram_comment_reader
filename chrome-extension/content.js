(() => {
  "use strict";
  const KEY = "__igCommentCollectorV3";
  if (window[KEY]) return;
  window[KEY] = true;

  const HOSTS = ["www.instagram.com", "instagram.com"];
  const POST_PATH_RE = /^\/(?:[A-Za-z0-9_.]+\/)?(p|reel|reels|tv)\/([A-Za-z0-9_-]+)(?:\/|$)/;
  const PERMALINK_RE = /\/(?:p|reel|reels|tv)\/([A-Za-z0-9_-]+)\/c\/(\d+)(?:\/r\/(\d+))?/;
  const RESERVED = new Set(["explore", "accounts", "direct", "reels", "reel", "stories", "p", "tv", "about", "legal"]);
  const NOISE_RE = /^(?:reply|like|liked|see translation|hide|view|edited|pinned|verified|author|creator|follow|·|\d+\s*[smhdwy]|\d[\d.,]*\s*[km]?\s*likes?)$/i;
  const LIKE_RE = /^(\d[\d.,]*)\s*([kKmM])?\s+(?:likes?|me gusta|j['’]aime)$/i;
  const MORE_RE = /^(?:load|view|see|show)\s+(?:(?:all|more|previous|\d[\d,.]*)\s+)*(?:comments|replies)(?:\s*\(?\d[\d,.]*\)?)?$/i;

  let tabId = null;
  let post = null;
  let rows = new Map();
  let running = false;
  let status = "Idle";
  let lastError = "";
  let observer = null;
  let observedRoot = null;
  let collectTimer = null;
  let timer = null;
  let saveTimer = null;
  let liveRowEls = [];
  let lastCount = 0;
  let stallTicks = 0;
  let containerSkip = 0;
  let lastGrowthAt = Date.now();
  let includeReplies = true;
  let diag = { links: 0, noRow: 0, emptyText: 0, saved: 0, skipped: 0, errors: 0, firstError: "", noRowSample: null, emptySample: null };
  const clickInfo = new WeakMap();

  // ---------- page / post detection (re-evaluated every time: Instagram is a single-page app) ----------
  function getPost() {
    if (!HOSTS.includes(location.hostname)) return null;
    const match = location.pathname.match(POST_PATH_RE);
    return match ? { id: match[2], url: `https://www.instagram.com/${match[1]}/${match[2]}/` } : null;
  }

  const storageKey = () => `igc:${tabId}:${post.id}`;
  const jobKey = () => `igx:${tabId}:${post.id}`;

  // ---------- small DOM helpers ----------
  function visible(el) {
    if (!el || !el.isConnected) return false;
    const style = getComputedStyle(el);
    return el.getClientRects().length > 0 && style.display !== "none" && style.visibility !== "hidden";
  }

  const clean = (value) => String(value == null ? "" : value).normalize("NFC").replace(/[\u200B\u200C\u200E\u200F\u2060\uFEFF]/g, "").replace(/\s+/g, " ").trim();

  function parsePermalink(anchor) {
    try {
      const url = new URL(anchor.getAttribute("href"), location.origin);
      if (!HOSTS.includes(url.hostname)) return null;
      const match = url.pathname.match(PERMALINK_RE);
      if (!match || !post || match[1] !== post.id) return null;
      return { id: match[3] || match[2], parent: match[3] ? match[2] : "", isReply: Boolean(match[3]) };
    } catch {
      return null;
    }
  }

  function usernameFromAnchor(anchor) {
    try {
      const url = new URL(anchor.href, location.origin);
      if (!HOSTS.includes(url.hostname)) return "";
      const match = url.pathname.match(/^\/([A-Za-z0-9_.]{1,30})\/?$/);
      return match && !RESERVED.has(match[1].toLowerCase()) ? match[1] : "";
    } catch {
      return "";
    }
  }

  // True if el contains permalinks of comments that are neither this comment nor one of its replies.
  function hasForeignPermalink(el, ownId) {
    for (const anchor of el.querySelectorAll('a[href*="/c/"]')) {
      const parsed = parsePermalink(anchor);
      if (parsed && parsed.id !== ownId && parsed.parent !== ownId) return true;
    }
    return false;
  }

  // True if a block holds another comment's permalink but not ours: it belongs to a different comment.
  function blockBelongsToOther(block, ownId) {
    let other = false;
    for (const anchor of block.querySelectorAll('a[href*="/c/"]')) {
      const parsed = parsePermalink(anchor);
      if (!parsed) continue;
      if (parsed.id === ownId) return false;
      other = true;
    }
    return other;
  }

  // Text-bearing nodes of a comment: dir="auto" blocks that are not header/time/buttons, not the username, not UI chrome.
  const isChromeText = (t) => NOISE_RE.test(t) || LIKE_RE.test(t) || MORE_RE.test(t);
  const innerOf = (el) => (typeof el.innerText === "string" && el.innerText.trim() ? el.innerText : el.textContent);

  // Is el (or something inside it) a link/button/time INSIDE the comment row? Ancestors above the row do not count:
  // on real Instagram the whole comment list can sit inside a <div role="button"> wrapper.
  function interactiveInside(el, row) {
    for (let n = el; n && n !== row; n = n.parentElement) if (n.matches("a, button, time, [role='button']")) return true;
    return Boolean(el.querySelector("time, button, [role='button']"));
  }

  function textNodes(row, username) {
    let nodes = [...row.querySelectorAll('[dir="auto"]')].filter((el) => visible(el) && isOwn(row, el) && !interactiveInside(el, row));
    nodes = nodes.filter((el) => !nodes.some((other) => other !== el && other.contains(el)));
    return nodes.filter((el) => {
      const t = clean(innerOf(el));
      return t && !(username && t.toLowerCase() === username.toLowerCase()) && !isChromeText(t);
    });
  }

  // The element that holds exactly one comment: the smallest ancestor of its permalink that also contains its text.
  // (Real Instagram has no <li>: the header with username/time and the text are sibling <div>s.)
  function findCommentRow(anchor, ownId) {
    const item = anchor.closest("li");
    if (item) return item;
    for (let cur = anchor.parentElement; cur && cur !== document.body; cur = cur.parentElement) {
      if (hasForeignPermalink(cur, ownId)) break;
      const user = extractUsername(cur);
      if (user && textNodes(cur, user).length) return cur;
    }
    return null;
  }

  // Excludes nested replies when the row is a parent comment (ownCtx = id of the comment being read).
  let ownCtx = "";
  function isOwn(row, el) {
    if (row.matches("li")) return el.closest("li") === row;
    for (let n = el.parentElement; n && n !== row; n = n.parentElement) {
      if (n.matches("ul, ol")) return false;
      if (ownCtx && blockBelongsToOther(n, ownCtx)) return false;
    }
    return true;
  }

  function isNestedReply(row) {
    const list = row.parentElement && row.parentElement.closest("ul, ol");
    return Boolean(list && list.parentElement && list.parentElement.closest("li"));
  }

  function extractUsername(row) {
    for (const anchor of row.querySelectorAll("a[href]")) {
      if (!isOwn(row, anchor) || parsePermalink(anchor)) continue;
      const name = usernameFromAnchor(anchor);
      if (name) return name;
    }
    return "";
  }

  function extractText(row, username) {
    let text = clean(textNodes(row, username).map(innerOf).join(" "));
    if (!text) { // layout without dir="auto": fall back to leaf spans, minus UI chrome
      const leaves = [...row.querySelectorAll("span")].filter((el) => !el.querySelector("span") && visible(el) && isOwn(row, el) && !interactiveInside(el, row));
      text = clean(leaves.map((el) => clean(el.textContent)).filter((t) => t && !isChromeText(t) && t.toLowerCase() !== (username || "").toLowerCase()).join(" "));
    }
    if (username && text.toLowerCase().startsWith(username.toLowerCase() + " ")) text = text.slice(username.length + 1).trim();
    return text;
  }

  function extractTimestamp(row) {
    for (const time of row.querySelectorAll("time")) {
      if (!isOwn(row, time)) continue;
      return time.getAttribute("datetime") || clean(time.textContent);
    }
    return "";
  }

  function parseCount(digits, suffix) {
    if (suffix) return String(Math.round(parseFloat(digits.replace(",", ".")) * (/k/i.test(suffix) ? 1e3 : 1e6)));
    return digits.replace(/[.,]/g, "");
  }

  function likesIn(scope) {
    for (const el of scope.querySelectorAll("button, [role='button'], span, div")) {
      if (!isOwn(scope, el)) continue;
      const label = clean(el.getAttribute("aria-label") || el.textContent);
      if (!label || label.length > 30) continue;
      const match = label.match(LIKE_RE);
      if (match) return parseCount(match[1], match[2]);
    }
    return "";
  }

  function extractLikes(row) {
    let scope = row;
    for (let i = 0; i < 3 && scope && scope !== document.body; i++) {
      const value = likesIn(scope);
      if (value !== "") return value;
      const up = scope.parentElement;
      if (!up || up === document.body || (ownCtx && hasForeignPermalink(up, ownCtx))) break;
      scope = up;
    }
    return "";
  }

  // Compact description of an element and its ancestors, for the "Copy diagnostics" report.
  function describe(el, levels = 6) {
    const chain = [];
    for (let n = el, i = 0; n && i < levels; n = n.parentElement, i++) {
      const role = n.getAttribute && n.getAttribute("role");
      chain.push(`${n.tagName.toLowerCase()}${role ? `[role=${role}]` : ""}.${String(n.className || "").split(" ").slice(0, 2).join(".")} kids=${n.children.length}`);
    }
    return chain.join(" < ");
  }

  // ---------- collection ----------
  const keyOf = (r) => (r.comment_id ? `id:${r.comment_id}` : `fb:${r.username.toLowerCase()}|${r.comment_text}|${r.timestamp}`);

  function saveRecord(record) {
    if (!record.comment_text) return false;
    const key = keyOf(record);
    const existing = rows.get(key);
    if (!existing) { rows.set(key, record); return true; }
    for (const field of ["username", "timestamp", "like_count", "parent_comment_id"]) if (!existing[field] && record[field]) existing[field] = record[field];
    if (record.comment_text.length > existing.comment_text.length) existing.comment_text = record.comment_text;
    return false;
  }

  function findPostContainer() {
    if (!post) return null;
    const link = [...document.querySelectorAll("a[href]")].find((a) => {
      try { const p = new URL(a.href, location.origin).pathname; return p.includes(`/${post.id}/`) && !PERMALINK_RE.test(p); } catch { return false; }
    });
    const dialog = [...document.querySelectorAll("[role='dialog']")].find(visible);
    return (link && (link.closest("article, [role='dialog']") || link.closest("main"))) || dialog || document.querySelector("main") || document.body;
  }

  function collect() {
    if (!running || !post) return;
    const seenRows = [];
    const root = findPostContainer() || document.querySelector("main") || document.body;
    diag = { links: 0, noRow: 0, emptyText: 0, saved: 0, skipped: 0, errors: 0, firstError: "", noRowSample: null, emptySample: null };
    for (const anchor of root.querySelectorAll('a[href*="/c/"]')) {
      try {
        const parsed = parsePermalink(anchor);
        if (!parsed || !visible(anchor)) continue;
        if (!includeReplies && parsed.isReply) continue;
        diag.links += 1;
        seenRows.push(anchor);
        const known = rows.get(`id:${parsed.id}`);
        if (known && known.username && known.timestamp) { diag.skipped += 1; continue; } // already read: keep passes cheap
        ownCtx = parsed.id;
        const row = findCommentRow(anchor, parsed.id);
        if (!row) {
          diag.noRow += 1;
          if (!diag.noRowSample) diag.noRowSample = { chain: describe(anchor), html: (anchor.parentElement.parentElement || anchor).outerHTML.slice(0, 2500) };
          continue;
        }
        if (!includeReplies && isNestedReply(row)) continue;
        const username = extractUsername(row);
        const text = extractText(row, username);
        if (!text) {
          diag.emptyText += 1;
          if (!diag.emptySample) diag.emptySample = { chain: describe(row, 3), html: row.outerHTML.slice(0, 3500) };
          continue;
        }
        if (saveRecord({
          comment_id: parsed.id,
          parent_comment_id: parsed.parent,
          username,
          comment_text: text,
          timestamp: extractTimestamp(row),
          like_count: extractLikes(row),
          is_reply: parsed.isReply || isNestedReply(row),
          collected_at: new Date().toISOString()
        })) diag.saved += 1;
      } catch (error) {
        diag.errors += 1;
        if (!diag.firstError) diag.firstError = String(error && error.stack || error).slice(0, 600);
      }
    }

    // Fallback for layouts that render comment rows without permalinks. The caption (links to the post itself) is skipped.
    ownCtx = "";
    if (root) {
      for (const item of root.querySelectorAll("li")) {
        if (!visible(item) || item.querySelector('a[href*="/c/"]') || !item.querySelector("time")) continue;
        if ([...item.querySelectorAll("a[href]")].some((a) => { try { const p = new URL(a.href, location.origin).pathname; return p.includes(`/${post.id}/`); } catch { return false; } })) continue;
        if (!includeReplies && isNestedReply(item)) continue;
        const username = extractUsername(item);
        const text = extractText(item, username);
        if (!username || !text) continue;
        seenRows.push(item);
        saveRecord({
          comment_id: "", parent_comment_id: "", username, comment_text: text, timestamp: extractTimestamp(item),
          like_count: extractLikes(item), is_reply: isNestedReply(item), collected_at: new Date().toISOString()
        });
      }
    }
    liveRowEls = seenRows.filter((el) => el.isConnected);
    ownCtx = "";
    scheduleSave();
  }

  // Throttle (not debounce): during continuous collection a debounce would never fire.
  function scheduleSave() {
    if (saveTimer) return;
    saveTimer = setTimeout(() => { saveTimer = null; saveState(); }, 1000);
  }

  async function saveState() {
    if (!tabId || !post) return;
    try {
      await chrome.storage.local.set({ [storageKey()]: { postUrl: post.url, running, includeReplies, status, rows: [...rows.values()], updatedAt: new Date().toISOString() } });
    } catch (error) {
      lastError = `Could not save progress: ${error.message}`;
    }
  }

  // ---------- scrolling ----------
  function scrollableAncestors(el) {
    const out = [];
    for (let n = el && el.parentElement; n && n !== document.body && n !== document.documentElement; n = n.parentElement) {
      if (/(auto|scroll|overlay)/.test(getComputedStyle(n).overflowY) && n.scrollHeight > n.clientHeight + 8) out.push(n);
    }
    return out;
  }

  function pickContainer() {
    const last = liveRowEls.length ? liveRowEls[liveRowEls.length - 1] : null;
    const candidates = scrollableAncestors(last);
    for (const dialog of [...document.querySelectorAll('[role="dialog"]')].filter(visible)) {
      for (const el of [dialog, ...dialog.querySelectorAll("*")]) {
        if (/(auto|scroll)/.test(getComputedStyle(el).overflowY) && el.scrollHeight > el.clientHeight + 30 && !candidates.includes(el)) candidates.push(el);
      }
    }
    candidates.push(document.scrollingElement || document.documentElement);
    return candidates[containerSkip % candidates.length];
  }

  function expandButtons(container) {
    const page = document.scrollingElement || document.documentElement;
    const scopes = new Set([container === page ? null : container, findPostContainer()].filter(Boolean));
    for (const scope of scopes) {
      for (const node of scope.querySelectorAll("button, [role='button'], [tabindex='0'], span")) {
        if (node.children.length > 2 || !visible(node)) continue;
        const label = clean(node.getAttribute("aria-label") || node.textContent);
        if (!label || label.length > 40 || !MORE_RE.test(label)) continue;
        if (!includeReplies && /repl/i.test(label)) continue; // user opted out of replies: never open reply threads
        const near = node.closest("button, [role='button'], [tabindex='0']");
        const target = near && clean(near.textContent).length <= 60 ? near : node;
        if (target.disabled || target.getAttribute("aria-disabled") === "true") continue;
        const info = clickInfo.get(target) || { clicks: 0, at: 0 };
        if (info.clicks >= 6 || Date.now() - info.at < 2500) continue;
        clickInfo.set(target, { clicks: info.clicks + 1, at: Date.now() });
        target.click();
      }
    }
  }

  function tick() {
    if (!running) return;
    const current = getPost();
    if (!current || current.id !== post.id) {
      stopCollection("Stopped");
      lastError = "This tab left the original post, so collection paused. Your comments are kept; click Export to save them.";
      saveState();
      return;
    }
    collect();
    if (rows.size !== lastCount) { lastCount = rows.size; stallTicks = 0; containerSkip = 0; lastGrowthAt = Date.now(); } else stallTicks += 1;

    const container = pickContainer();
    expandButtons(container);
    const step = Math.max(250, Math.floor((container.clientHeight || window.innerHeight) * 0.7));
    container.scrollTop += step;
    if (stallTicks >= 3 && liveRowEls.length) liveRowEls[liveRowEls.length - 1].scrollIntoView({ block: "end" });
    if (stallTicks >= 5 && stallTicks % 4 === 1) containerSkip += 1; // try another scroll container
    if (stallTicks >= 8) window.scrollBy(0, step);
    // Rebind if Instagram replaces the active post/comments subtree.
    ensureObserver();
    timer = setTimeout(tick, (stallTicks >= 4 ? 1200 : 700) + Math.floor(Math.random() * 650));
  }

  // Observe only the active post area, not the whole Instagram document. Debounce React mutation
  // bursts so a batch of DOM updates triggers one extra collection pass rather than many scans.
  function ensureObserver() {
    if (!running) return;
    const root = findPostContainer() || document.querySelector("main") || document.body;
    if (!root || root === observedRoot) return;
    if (observer) observer.disconnect();
    observedRoot = root;
    observer = new MutationObserver(() => {
      if (!running) return;
      clearTimeout(collectTimer);
      collectTimer = setTimeout(() => {
        collectTimer = null;
        collect();
      }, 220);
    });
    observer.observe(root, { subtree: true, childList: true });
  }

  function stopCollection(text) {
    running = false;
    if (observer) observer.disconnect();
    observer = null;
    observedRoot = null;
    clearTimeout(timer); timer = null;
    clearTimeout(collectTimer); collectTimer = null;
    clearTimeout(saveTimer); saveTimer = null;
    status = text;
  }

  function beginCollection(text) {
    lastError = "";
    running = true;
    status = text;
    lastCount = rows.size;
    stallTicks = 0;
    containerSkip = 0;
    lastGrowthAt = Date.now();
    ensureObserver();
    tick();
  }

  // ---------- messaging / state ----------
  function hint() {
    if (!running) return "";
    const idle = Math.round((Date.now() - lastGrowthAt) / 1000);
    if (rows.size === 0 && idle >= 10) {
      if (diag.links === 0) return "No comments found yet. Make sure the comments are visible (on a Reel, open the comments panel).";
      return `Found ${diag.links} comment links but saved none (no row: ${diag.noRow}, empty text: ${diag.emptyText}, errors: ${diag.errors}). Instagram's layout may have changed - send this message to the developer.`;
    }
    return idle >= 15 ? `No new comments for ${idle}s - you have probably reached the end. Click Stop, then Export CSV.` : "";
  }

  function state() {
    const current = getPost();
    return {
      count: rows.size, running, status, postId: post ? post.id : "", postUrl: post ? post.url : "",
      onPost: Boolean(current), currentPostId: current ? current.id : "", error: lastError, hint: hint(),
      jobKey: tabId && post ? jobKey() : "", includeReplies
    };
  }

  function diagnostics() {
    return {
      version: (() => { try { return chrome.runtime.getManifest().version; } catch { return "unknown"; } })(), path: location.pathname, running, savedRows: rows.size, tabId,
      page: { commentLinks: document.querySelectorAll('a[href*="/c/"]').length, time: document.querySelectorAll("time[datetime]").length, li: document.querySelectorAll("li").length, dirAuto: document.querySelectorAll('[dir="auto"]').length, dialogs: document.querySelectorAll("[role=dialog]").length },
      lastPass: diag
    };
  }

  async function ensureTab() {
    if (tabId !== null) return;
    const response = await chrome.runtime.sendMessage({ type: "WHOAMI" });
    tabId = response && response.tabId;
    if (tabId === null || tabId === undefined) throw new Error("Could not identify this tab. Reload the Instagram page and try again.");
  }

  async function loadSaved() {
    rows = new Map();
    const saved = (await chrome.storage.local.get(storageKey()))[storageKey()];
    if (saved && Array.isArray(saved.rows)) for (const record of saved.rows) rows.set(keyOf(record), record);
    return saved;
  }

  async function doExport(translate, withReplies) {
    const list = [...rows.values()].filter((r) => withReplies || !r.is_reply);
    if (!list.length) throw new Error(rows.size ? "Nothing to export: only replies were collected and replies are switched off." : "No comments collected yet.");
    const response = await chrome.runtime.sendMessage({ type: "EXPORT_COMMENTS", postId: post.id, postUrl: post.url, rows: list, translate: translate !== false });
    if (!response || !response.ok) throw new Error((response && response.error) || "The export could not be started.");
    status = "Exporting";
    await saveState();
  }

  // ---------- floating panel (draggable, remembers its position) ----------
  const PANEL_KEY = "ui:panel";
  let panel = null;
  let panelPrefs = { open: false, left: null, top: null, min: false, w: null, h: null };
  const PANEL_MIN_W = 280;
  const PANEL_MAX_W = 760;
  const PANEL_MIN_H = 180;

  const savePanelPrefs = () => { try { chrome.storage.local.set({ [PANEL_KEY]: panelPrefs }); } catch { /* ignore */ } };
  const extVersion = () => { try { return chrome.runtime.getManifest().version; } catch { return ""; } };

  function placePanel(host, left, top) {
    const width = host.offsetWidth || 340;
    const l = Math.min(Math.max(0, left), Math.max(0, window.innerWidth - Math.min(width, 120)));
    const t = Math.min(Math.max(0, top), Math.max(0, window.innerHeight - 40));
    host.style.left = l + "px";
    host.style.top = t + "px";
    panelPrefs.left = l;
    panelPrefs.top = t;
  }

  function showPanel() {
    if (panel) return;
    if (!self.IGUI) throw new Error("The floating panel is not loaded. Reload the Instagram tab.");
    const host = document.createElement("div");
    host.id = "igc-float-host";
    host.style.cssText = "all:initial;position:fixed;z-index:2147483647;left:0;top:0;";
    const shadow = host.attachShadow({ mode: "open" });
    shadow.innerHTML = `<style>
      .frame { position: relative; display: flex; flex-direction: column; width: var(--w, 340px); height: var(--h, auto); max-height: calc(100vh - 8px); border-radius: 12px; overflow: hidden; background: #fff; box-shadow: 0 8px 28px rgba(0,0,0,.30), 0 0 0 1px rgba(0,0,0,.08); font-family: system-ui, sans-serif; }
      .frame.min { height: auto; }
      .bar { display: flex; align-items: center; gap: 6px; padding: 6px 6px 6px 12px; background: #f1f3f4; cursor: grab; user-select: none; touch-action: none; font-size: 12px; font-weight: 600; color: #3c4043; }
      .bar.drag { cursor: grabbing; }
      .v { color: #9aa0a6; font-weight: 400; font-size: 11px; }
      .sp { flex: 1; }
      .bar button { border: 0; background: transparent; color: #5f6368; font-size: 16px; line-height: 1; padding: 3px 8px; border-radius: 6px; cursor: pointer; }
      .bar button:hover { background: #e2e5e7; }
      .body { flex: 1 1 auto; min-height: 0; overflow: auto; }
      .body[hidden] { display: none; }
      .rh { position: absolute; z-index: 2; touch-action: none; }
      .rh-r { top: 34px; right: 0; width: 5px; bottom: 18px; cursor: ew-resize; }
      .rh-b { left: 0; bottom: 0; height: 5px; right: 18px; cursor: ns-resize; }
      .rh-c { right: 0; bottom: 0; width: 18px; height: 18px; cursor: nwse-resize; background: linear-gradient(135deg, transparent 0 55%, #b0b5ba 55% 62%, transparent 62% 72%, #b0b5ba 72% 79%, transparent 79%); }
      .frame.min .rh { display: none; }
    </style>
    <div class="frame"><div class="bar"><span>Comment Collector</span><span class="v"></span><span class="sp"></span><button class="min-btn" type="button" title="Minimize" aria-label="Minimize panel">&#8211;</button><button class="x" title="Close">&#215;</button></div><div class="body"></div><div class="rh rh-r"></div><div class="rh rh-b"></div><div class="rh rh-c" title="Drag to resize (double-click to reset)"></div></div>`;
    document.documentElement.appendChild(host);
    shadow.querySelector(".v").textContent = extVersion() ? "v" + extVersion() : "";
    const bar = shadow.querySelector(".bar");
    const body = shadow.querySelector(".body");
    body.hidden = Boolean(panelPrefs.min);
    const frame = shadow.querySelector(".frame");
    frame.classList.toggle("min", body.hidden);
    const clampW = (v) => Math.round(Math.max(PANEL_MIN_W, Math.min(PANEL_MAX_W, window.innerWidth - (panelPrefs.left || 0) - 4, v)));
    const clampH = (v) => Math.round(Math.max(PANEL_MIN_H, Math.min(window.innerHeight - (panelPrefs.top || 0) - 4, v)));
    const applySize = () => {
      if (panelPrefs.w) frame.style.setProperty("--w", panelPrefs.w + "px"); else frame.style.removeProperty("--w");
      if (panelPrefs.h) frame.style.setProperty("--h", panelPrefs.h + "px"); else frame.style.removeProperty("--h");
    };

    const floatApi = {
      mode: "float",
      version: "",
      send: (type, extra) => handle({ type, ...extra }),
      getJob: async (key) => (await chrome.storage.local.get(key))[key] || null,
      getSettings: async () => (await chrome.storage.local.get("settings")).settings || {},
      setSettings: (settings) => chrome.storage.local.set({ settings }),
      popOut: async () => {}
    };
    const ui = self.IGUI.mount(body, floatApi);

    placePanel(host, panelPrefs.left !== null ? panelPrefs.left : window.innerWidth - (panelPrefs.w || 340) - 20, panelPrefs.top !== null ? panelPrefs.top : 90);
    if (panelPrefs.w) panelPrefs.w = clampW(panelPrefs.w);
    if (panelPrefs.h) panelPrefs.h = clampH(panelPrefs.h);
    applySize();

    // Resize handles: right edge, bottom edge and bottom-right corner (double-click the corner to reset the size).
    for (const [cls, mode] of [["rh-r", "r"], ["rh-b", "b"], ["rh-c", "c"]]) {
      const handleEl = shadow.querySelector("." + cls);
      let start = null;
      handleEl.addEventListener("pointerdown", (event) => {
        if (body.hidden) return;
        const rect = frame.getBoundingClientRect();
        start = { x: event.clientX, y: event.clientY, w: rect.width, h: rect.height };
        handleEl.setPointerCapture(event.pointerId);
        event.preventDefault();
        event.stopPropagation();
      });
      handleEl.addEventListener("pointermove", (event) => {
        if (!start) return;
        if (mode !== "b") panelPrefs.w = clampW(start.w + event.clientX - start.x);
        if (mode !== "r") panelPrefs.h = clampH(start.h + event.clientY - start.y);
        applySize();
      });
      const endResize = () => { if (!start) return; start = null; savePanelPrefs(); };
      handleEl.addEventListener("pointerup", endResize);
      handleEl.addEventListener("pointercancel", endResize);
      if (mode === "c") handleEl.addEventListener("dblclick", () => { panelPrefs.w = null; panelPrefs.h = null; applySize(); savePanelPrefs(); });
    }

    let drag = null;
    bar.addEventListener("pointerdown", (event) => {
      if (event.target.closest("button")) return;
      const rect = host.getBoundingClientRect();
      drag = { dx: event.clientX - rect.left, dy: event.clientY - rect.top };
      bar.classList.add("drag");
      bar.setPointerCapture(event.pointerId);
    });
    bar.addEventListener("pointermove", (event) => { if (drag) placePanel(host, event.clientX - drag.dx, event.clientY - drag.dy); });
    const endDrag = () => { if (!drag) return; drag = null; bar.classList.remove("drag"); savePanelPrefs(); };
    bar.addEventListener("pointerup", endDrag);
    bar.addEventListener("pointercancel", endDrag);
    shadow.querySelector(".min-btn").addEventListener("click", (event) => { event.stopPropagation(); body.hidden = !body.hidden; frame.classList.toggle("min", body.hidden); panelPrefs.min = body.hidden; savePanelPrefs(); });
    shadow.querySelector(".x").addEventListener("click", () => hidePanel());
    const onResize = () => {
      placePanel(host, panelPrefs.left, panelPrefs.top);
      if (panelPrefs.w) panelPrefs.w = clampW(panelPrefs.w);
      if (panelPrefs.h) panelPrefs.h = clampH(panelPrefs.h);
      applySize();
    };
    window.addEventListener("resize", onResize);

    panel = { host, ui, onResize };
    panelPrefs.open = true;
    savePanelPrefs();
  }

  function hidePanel() {
    if (!panel) return;
    panel.ui.destroy();
    window.removeEventListener("resize", panel.onResize);
    panel.host.remove();
    panel = null;
    panelPrefs.open = false;
    savePanelPrefs();
  }

  async function handle(message) {
    if (message.type === "STATUS") return state();
    if (message.type === "DIAG") return diagnostics();
    if (message.type === "FLOAT") {
      if (message.show === false) hidePanel(); else if (message.show === true) showPanel(); else if (panel) hidePanel(); else showPanel();
      return state();
    }
    await ensureTab();

    if (message.type === "START") {
      if (running) return state();
      const current = getPost();
      if (!current) throw new Error("Open an Instagram post (/p/...) or reel (/reel/...) first.");
      if (!post || post.id !== current.id) { post = current; await loadSaved(); }
      includeReplies = message.includeReplies !== false;
      beginCollection("Collecting");
      await saveState();
      return state();
    }

    if (!post) throw new Error("Nothing has been collected yet. Click Start on a post first.");

    if (message.type === "STOP") {
      if (running) { collect(); stopCollection("Stopped"); }
      await saveState();
      return state();
    }
    if (message.type === "EXPORT") {
      if (running) throw new Error("Stop the collection first.");
      await doExport(message.translate, message.includeReplies !== false);
      return state();
    }
    if (message.type === "RESET") {
      if (running) throw new Error("Stop the collection first.");
      rows = new Map(); lastCount = 0; status = "Idle"; lastError = "";
      await chrome.storage.local.remove([storageKey(), jobKey()]);
      return state();
    }
    throw new Error("Unknown command.");
  }

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message.target !== "instagram-comment-collector") return false;
    handle(message)
      .then((result) => sendResponse({ ok: true, state: result }))
      .catch((error) => sendResponse({ ok: false, error: error.message, state: state() }));
    return true;
  });

  // Resume after a page reload: if this tab was collecting this post, carry on.
  (async () => {
    try {
      const current = getPost();
      if (!current) return;
      await ensureTab();
      post = current;
      const saved = await loadSaved();
      if (saved && saved.running) { includeReplies = saved.includeReplies !== false; beginCollection("Collecting (resumed)"); }
      else if (saved) status = saved.status === "Exporting" ? "Stopped" : saved.status || "Stopped";
    } catch { /* the popup will initialise on demand */ }
  })();

  // Re-open the floating panel if it was left open on a previous page.
  (async () => {
    try {
      const saved = (await chrome.storage.local.get(PANEL_KEY))[PANEL_KEY];
      if (saved) panelPrefs = { ...panelPrefs, ...saved };
      if (panelPrefs.open && self.IGUI) showPanel();
    } catch { /* ignore */ }
  })();
})();
