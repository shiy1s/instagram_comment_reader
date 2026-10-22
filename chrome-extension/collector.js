(() => {
  if (globalThis.__messiCommentCollector) return;
  const postFromURL = () => {
    if (!['instagram.com', 'www.instagram.com'].includes(location.hostname)) return null;
    const match = location.pathname.match(/^\/(?:[A-Za-z0-9_.]+\/)?(p|reel)\/([A-Za-z0-9_-]+)(?:\/|$)/);
    return match ? {code: match[2], url: `https://www.instagram.com/${match[1]}/${match[2]}/`} : null;
  };
  const post = postFromURL();
  if (!post) throw new Error("Open an Instagram post first.");
  let rows = new Map(), key, initialized = false, running = false, auto = false;
  let status = "Ready. Open the comments and press Start.", storageError = "";
  let observer, loadTimer, saveTimer, idle = 0, lastCount = 0;
  let writeQueue = Promise.resolve();

  function commentID(anchor) {
    try {
      const url = new URL(anchor.getAttribute("href"), location.origin);
      if (!['instagram.com', 'www.instagram.com'].includes(url.hostname)) return null;
      const match = url.pathname.match(/^\/(?:[A-Za-z0-9_.]+\/)?(?:p|reel)\/([^/]+)\/c\/(\d+)(?:\/r\/(\d+))?(?:\/|$)/);
      return match && match[1] === post.code ? (match[3] || match[2]) : null;
    } catch { return null; }
  }

  function visible(element) {
    const style = getComputedStyle(element);
    return element.getClientRects().length > 0 && style.visibility !== 'hidden' && style.display !== 'none';
  }

  function rowExclusions(container, anchor, id) {
    const li = anchor.closest('li');
    const excluded = [];
    for (const link of container.querySelectorAll('a[href]')) {
      if (li && container === li && link.closest('li') !== li) continue;
      let url;
      try { url = new URL(link.getAttribute('href'), location.origin); } catch { continue; }
      if (!['instagram.com', 'www.instagram.com'].includes(url.hostname)) continue;
      const match = url.pathname.match(/^\/(?:[A-Za-z0-9_.]+\/)?(?:p|reel)\/([^/]+)\/c\/(\d+)(?:\/r\/(\d+))?(?:\/|$)/);
      if (!match) continue;
      if (match[1] === post.code && (match[3] || match[2]) === id) continue;
      // A div row may contain its replies, but never a neighboring comment or post.
      if (match[1] !== post.code || match[2] !== id || !match[3]) return null;
      let branch = link;
      while (branch.parentElement !== container && !branch.parentElement.contains(anchor)) {
        branch = branch.parentElement;
      }
      excluded.push(branch);
    }
    return excluded;
  }

  function bodyText(container, anchor, excluded) {
    const li = anchor.closest('li');
    const candidates = [...container.querySelectorAll('span[dir="auto"], div[dir="auto"], p[dir="auto"]')]
      .filter(element => visible(element) &&
        !element.closest('a, button, time, h1, h2, h3, [role="button"]') &&
        (!li || container !== li || element.closest('li') === li) &&
        !excluded.some(branch => branch.contains(element) || element.contains(branch)) &&
        !element.querySelector('time, button, [role="button"]'));
    return candidates.filter(element => !candidates.some(other => other !== element && other.contains(element)))
      .map(element => element.textContent.trim()).filter(Boolean).join('\n');
  }

  function rowMedia(container, anchor, excluded) {
    const li = anchor.closest('li');
    return [...container.querySelectorAll('img, video')].filter(element => {
      if (!visible(element) || element.closest('a, h1, h2, h3, header')) return false;
      if (li && container === li && element.closest('li') !== li) return false;
      if (excluded.some(branch => branch.contains(element))) return false;
      const description = element.getAttribute('alt') || element.getAttribute('aria-label') || '';
      const rect = element.getBoundingClientRect();
      const width = Math.max(rect.width, Number(element.getAttribute('width')) || 0);
      const height = Math.max(rect.height, Number(element.getAttribute('height')) || 0);
      return !/profile picture|avatar/i.test(description) && width >= 64 && height >= 64;
    }).map(element => ({
      description: element.getAttribute('alt') || element.getAttribute('aria-label') || '',
      url: element.currentSrc || element.getAttribute('src') || element.getAttribute('poster') || ''
    })).filter(media => /^https:\/\//i.test(media.url));
  }

  function readRow(anchor, id) {
    const li = anchor.closest('li');
    let container = anchor.parentElement;
    for (; container; container = container.parentElement) {
      if (container.matches('main, article, [role="dialog"], body, html') ||
          (!li && container.matches('ul, ol, [role="list"]'))) break;
      const excluded = rowExclusions(container, anchor, id);
      if (!excluded) break;
      const text = bodyText(container, anchor, excluded);
      const media = rowMedia(container, anchor, excluded);
      // A list item is the row boundary; modern div layouts use the author link.
      const hasAuthor = [...container.querySelectorAll('h3, a[href^="/"]:not([href*="/c/"])')]
        .some(element => !excluded.some(branch => branch.contains(element)));
      if ((text || media.length) && (container === li || (!li && hasAuthor))) {
        return {comment_id: `ig:${id}`, comment: text, post_url: post.url,
          media: JSON.stringify(media)};
      }
      if (container === li) break;
    }
    return null;
  }

  function commentsPanel() {
    const candidates = new Map();
    for (const anchor of document.querySelectorAll('a[href]')) {
      if (!commentID(anchor) || !visible(anchor)) continue;
      for (let element = anchor.parentElement; element; element = element.parentElement) {
        if (element === document.scrollingElement || element.matches('body, html, main, article, [role="dialog"]')) break;
        if (visible(element) && element.clientHeight > 100 &&
            ['auto', 'scroll'].includes(getComputedStyle(element).overflowY)) {
          // Only the nearest scrolling ancestor of a comment can be its panel.
          candidates.set(element, (candidates.get(element) || 0) + 1);
          break;
        }
      }
    }
    return [...candidates].sort((a, b) => b[1] - a[1])[0]?.[0];
  }

  function persist() {
    clearTimeout(saveTimer);
    saveTimer = undefined;
    const snapshot = {post: post.url, rows: [...rows.values()], status, updated_at: new Date().toISOString()};
    writeQueue = writeQueue.then(async () => {
      try {
        await chrome.storage.local.set({[key]: snapshot});
        storageError = "";
      } catch {
        storageError = "Could not save progress. Export now and keep this tab open.";
      }
    });
    return writeQueue;
  }

  function scan(scopes = [document]) {
    if (!running) return;
    if (postFromURL()?.code !== post.code) {
      pause("Paused: you navigated away from this post. Return to it or reload before starting a different post.");
      return;
    }
    let changed = false;
    const anchors = new Set();
    for (const scope of scopes) {
      if (scope.matches?.('a[href]')) anchors.add(scope);
      for (const anchor of scope.querySelectorAll('a[href]')) anchors.add(anchor);
    }
    for (const anchor of anchors) {
      const id = commentID(anchor);
      if (!id || !visible(anchor)) continue;
      const row = readRow(anchor, id);
      if (row && JSON.stringify(rows.get(id)) !== JSON.stringify(row)) {
        rows.set(id, row);
        changed = true;
      }
    }
    if (changed && !saveTimer) {
      saveTimer = setTimeout(persist, 500);
    }
  }

  function collectMutations(records) {
    const scopes = new Set();
    for (const record of records) {
      let scope = record.target.nodeType === Node.ELEMENT_NODE ? record.target : record.target.parentElement;
      // A text/media change may be next to its permalink, rather than contain it.
      // Walk only to the nearest affected comment scope instead of rescanning the
      // entire post for every animation or like-count update elsewhere on the page.
      while (scope?.isConnected) {
        const hasComment = (scope.matches('a[href]') && commentID(scope)) ||
          [...scope.querySelectorAll('a[href]')].some(commentID);
        if (hasComment) {
          scopes.add(scope);
          break;
        }
        if (scope.matches('main, article, [role="dialog"], body, html')) break;
        scope = scope.parentElement;
      }
    }
    const roots = [...scopes].filter(scope => ![...scopes].some(other => other !== scope && other.contains(scope)));
    // Capture this DOM state before virtualized rows are replaced on the next
    // scroll/frame. A trailing debounce loses every intermediate batch.
    if (roots.length) scan(roots);
  }

  function pause(reason = "Paused. Export now, or resume to collect more.") {
    running = false;
    observer?.disconnect();
    clearTimeout(loadTimer);
    status = reason;
    if (initialized) persist();
  }

  const morePattern = /^(?:load|view|see|show)\s+(?:(?:all|more|previous|\d[\d,]*)\s+)*(?:comments|replies)(?:\s*\(?\d[\d,]*\)?)?$/i;
  function advance() {
    if (!running) return;
    scan();
    if (!running) return;
    if (auto) {
      idle = rows.size === lastCount ? idle + 1 : 0;
      lastCount = rows.size;
      if (idle >= 12) {
        pause("Auto-loading paused: no new comment IDs in 12 attempts. This does not prove all comments were collected. Expand comments manually and resume.");
        return;
      }
      const scope = commentsPanel();
      if (!scope) {
        pause("Auto-loading paused: could not identify the comments scroll panel. Open the comments, then resume; or turn off auto-loading and scroll comments manually.");
        return;
      }
      const button = [...scope.querySelectorAll('button, [role="button"]')].find(element =>
        visible(element) && !element.disabled && element.getAttribute('aria-disabled') !== 'true' &&
        morePattern.test((element.getAttribute('aria-label') || element.textContent).trim()));
      if (button) button.click();
      scope.scrollTop += Math.max(200, scope.clientHeight * .65);
    }
    status = rows.size ? (auto ? "Collecting while loading more comments…" : "Watching this post. Scroll and expand replies to collect more.") :
      "No comment rows recognized yet. Open the comments and expand a reply. If the count stays zero, the page format may be unsupported.";
    loadTimer = setTimeout(advance, 3000);
  }

  function csvText() {
    const quote = value => `"${String(value).replaceAll('"', '""')}"`;
    const headers = ['comment_id', 'comment', 'post_url', 'media', 'comment_escaped', 'collection_complete', 'collection_status', 'exported_at'];
    const timestamp = new Date().toISOString();
    const lines = [headers.join(',')];
    for (const row of rows.values()) {
      const escaped = /^[\s]*[=+@-]/.test(row.comment);
      lines.push([row.comment_id, escaped ? "'" + row.comment : row.comment, row.post_url, row.media || '[]',
        String(escaped), 'false', status, timestamp].map(quote).join(','));
    }
    return '\uFEFF' + lines.join('\r\n') + '\r\n';
  }

  function state() { return {count: rows.size, running, status, post: post.url, storageError}; }
  async function command(message) {
    if (message.type === 'initialize') {
      if (!initialized) {
        if (!Number.isInteger(message.tabId)) throw new Error("Missing browser tab ID.");
        key = `messi-comments:${post.code}:tab-${message.tabId}`;
        const saved = (await chrome.storage.local.get(key))[key];
        if (saved?.post === post.url && Array.isArray(saved.rows)) {
          rows = new Map(saved.rows.filter(row => row.post_url === post.url && /^ig:\d+$/.test(row.comment_id) && typeof row.comment === 'string')
            .map(row => [row.comment_id.slice(3), row]));
          status = `Restored ${rows.size} comments. Press Start to resume.`;
        }
        initialized = true;
      }
    } else if (!initialized) throw new Error("Reopen the extension to initialize it.");
    else if (message.type === 'start') {
      if (postFromURL()?.code !== post.code) throw new Error("Reload this tab before collecting a different post.");
      pause();
      auto = Boolean(message.auto);
      running = true;
      idle = 0;
      lastCount = rows.size;
      observer = new MutationObserver(collectMutations);
      observer.observe(document.body, {childList: true, subtree: true, characterData: true, attributes: true,
        attributeFilter: ["href", "dir", "src", "srcset", "alt", "aria-label", "poster", "class", "style", "hidden"]});
      advance();
    } else if (message.type === 'pause') {
      scan();
      pause();
      await persist();
    } else if (message.type === 'clear') {
      pause();
      await writeQueue;
      rows.clear();
      status = "Collection cleared. Press Start to begin again.";
      await chrome.storage.local.remove(key);
    } else if (message.type === 'export') {
      scan();
      if (!rows.size) throw new Error("No comments to export yet.");
      await persist();
      const url = URL.createObjectURL(new Blob([csvText()], {type: 'text/csv;charset=utf-8'}));
      const link = document.createElement('a');
      link.href = url;
      link.download = `instagram_${post.code}_comments.csv`;
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
    }
    return {ok: true, state: state()};
  }

  globalThis.__messiCommentCollector = {command, csvText, get state() { return state(); }};
  let commands = Promise.resolve();
  chrome.runtime.onMessage.addListener((message, sender, reply) => {
    if (message.namespace !== 'messi-comments') return false;
    commands = commands.then(() => command(message)).then(reply, error => reply({ok: false, error: error.message}));
    return true;
  });
})();
