// Shared UI: rendered in the toolbar popup (mode "popup") and in the draggable on-page panel (mode "float").
// The host provides an `api` object; this file contains no chrome.* calls.
(function (root) {
  "use strict";

  const CSS = `
    .igc { box-sizing: border-box; padding: 16px 18px 14px; font: 14px/1.45 system-ui, -apple-system, "Segoe UI", sans-serif; color: #202124; background: #fff; text-align: left; }
    .igc.popup { width: 340px; }
    .igc.float { width: 100%; }
    .igc *, .igc *::before, .igc *::after { box-sizing: border-box; }
    .igc [hidden] { display: none !important; }
    .igc.float .only-popup { display: none !important; }
    .igc.popup .only-float { display: none !important; }
    .igc .head { display: flex; align-items: flex-start; justify-content: space-between; gap: 8px; }
    .igc h1 { margin: 0 0 6px; font-size: 18px; font-weight: 700; }
    .igc .version { margin-left: 6px; color: #9aa0a6; font-size: 11px; font-weight: 400; vertical-align: middle; }
    .igc .link-btn { flex: none; padding: 3px 8px; border: 1px solid #c4c7c5; border-radius: 999px; background: #fff; color: #3c4043; font: inherit; font-size: 11px; cursor: pointer; }
    .igc .link-btn:hover { background: #f1f3f4; }
    .igc .muted { color: #5f6368; font-size: 12px; margin: 0; }
    .igc .post { overflow-wrap: anywhere; font-size: 11px; color: #5f6368; margin: 6px 0 0; }
    .igc .counter { margin: 12px 0 8px; padding: 12px 16px; border-radius: 12px; background: #f3f4f6; }
    .igc .count { display: block; font-size: 34px; line-height: 1.15; font-weight: 700; }
    .igc .status { margin: 8px 0 4px; font-weight: 600; }
    .igc .detail { margin: 0 0 8px; font-size: 12px; color: #5f6368; }
    .igc progress { width: 100%; height: 8px; margin-bottom: 10px; display: none; }
    .igc .buttons { display: flex; gap: 8px; }
    .igc .buttons button { flex: 1; padding: 9px 10px; border: 0; border-radius: 8px; font: inherit; font-weight: 650; cursor: pointer; }
    .igc .secondary { margin-top: 8px; }
    .igc .b-start { color: #fff; background: #1877f2; }
    .igc .b-stop { color: #fff; background: #d93025; }
    .igc .b-export { color: #fff; background: #188038; }
    .igc .b-reset { color: #202124; background: #eceff1; }
    .igc .buttons button:disabled { cursor: not-allowed; opacity: .45; }
    .igc label.row { display: flex; align-items: center; gap: 8px; margin: 10px 0 0; font-size: 13px; }
    .igc label.row input { margin: 0; }
    .igc details { margin-top: 8px; font-size: 12px; color: #5f6368; }
    .igc details input { width: 100%; margin-top: 6px; padding: 6px 8px; border: 1px solid #c4c7c5; border-radius: 6px; font: inherit; }
    .igc .error { min-height: 16px; margin: 8px 0 0; color: #b3261e; font-size: 12px; }
    .igc .note { margin: 8px 0 0; color: #6b7280; font-size: 11px; }
  `;

  const HTML = `
    <div class="head only-popup">
      <h1>Instagram Comment Collector <span class="version" data-id="version"></span></h1>
      <button class="link-btn" data-id="popout" title="Open as a floating panel you can drag around the page">Float &#8599;</button>
    </div>
    <p class="muted only-popup">Collects comments from the post or reel open in this tab.</p>
    <p class="post" data-id="post">Open an Instagram post or reel, then click Start.</p>
    <section class="counter" aria-live="polite">
      <span class="count" data-id="count">0</span>
      <span class="muted">unique comments collected</span>
    </section>
    <p class="status" data-id="status" role="status" aria-live="polite" hidden></p>
    <p class="detail" data-id="detail" hidden></p>
    <progress data-id="progress" max="100" value="0"></progress>
    <div class="buttons">
      <button class="b-start" data-id="start" disabled>Start</button>
      <button class="b-stop" data-id="stop" disabled>Stop</button>
    </div>
    <div class="buttons secondary">
      <button class="b-export" data-id="export" disabled>Export CSV</button>
      <button class="b-reset" data-id="reset" disabled>Clear</button>
    </div>
    <label class="row"><input type="checkbox" data-id="replies" checked> Include replies</label>
    <label class="row"><input type="checkbox" data-id="translate" checked> Translate to English (Google Translate)</label>
    <details>
      <summary>Google Cloud Translation API key (optional)</summary>
      <input data-id="apikey" type="password" placeholder="Paste key - stored only in this browser" autocomplete="off">
      <p class="muted">Without a key the free Google endpoint is used. It is unofficial and may throttle large exports.</p>
    </details>
    <p class="error" data-id="error" role="alert"></p>
    <p class="note">Collection keeps running while this is closed; keep the Instagram tab open. Press Stop when you have enough, then Export CSV.</p>
  `;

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

  // container: an Element or ShadowRoot. api: { mode, version, send(type, extra), getJob(key), getSettings(), setSettings(obj), popOut() }
  function mount(container, api) {
    container.innerHTML = `<style>${CSS}</style><div class="igc ${api.mode}">${HTML}</div>`;
    const q = (id) => container.querySelector(`[data-id="${id}"]`);
    let lastState = { count: 0, running: false, status: "Idle", onPost: false };
    let lastJob = null;
    let timer = null;
    let destroyed = false;

    const showError = (message) => { q("error").textContent = message || ""; };
    const options = () => ({ translate: q("translate").checked, includeReplies: q("replies").checked });

    function render() {
      const s = lastState;
      const busy = Boolean(lastJob) && ["starting", "translating", "building", "downloading"].includes(lastJob.state) && s.status === "Exporting";
      q("count").textContent = Number(s.count || 0).toLocaleString();
      q("post").textContent = s.postUrl && !s.onPost ? `Collected from ${s.postUrl}` : (s.onPost ? `https://www.instagram.com/…/${s.currentPostId}/` : "Open an Instagram post or reel, then click Start.");

      let text = s.status || "Idle";
      let detail = s.hint || "";
      let progress = null;
      if (!s.running && s.status === "Exporting" && lastJob) {
        const info = jobText(lastJob);
        text = info.text || text; detail = info.detail || ""; progress = info.progress;
      }
      const shown = text === "Idle" ? "" : text;
      q("status").textContent = shown;
      q("status").hidden = !shown;
      q("detail").textContent = detail;
      q("detail").hidden = !detail;
      q("progress").style.display = progress === null || progress === undefined ? "none" : "block";
      if (progress !== null && progress !== undefined) q("progress").value = progress;

      q("start").disabled = s.running || busy || !s.onPost;
      q("stop").disabled = !s.running;
      q("export").disabled = s.running || busy || !s.count;
      q("reset").disabled = s.running || busy || !s.count;
      q("replies").disabled = Boolean(s.running);
      if (s.error) showError(s.error);
    }

    async function poll() {
      if (destroyed) return;
      try {
        lastState = await api.send("STATUS");
        lastJob = lastState.jobKey ? await api.getJob(lastState.jobKey) : null;
        render();
      } catch (error) {
        showError(error.message);
      }
    }

    function bind(id, type) {
      q(id).addEventListener("click", async () => {
        showError("");
        q(id).disabled = true;
        try { await api.send(type, options()); } catch (error) { showError(error.message); }
        await poll();
      });
    }
    bind("start", "START"); bind("stop", "STOP"); bind("export", "EXPORT"); bind("reset", "RESET");
    q("popout").addEventListener("click", async () => { try { await api.popOut(); } catch (error) { showError(error.message); } });

    const saveSettings = () => api.setSettings({ translate: q("translate").checked, includeReplies: q("replies").checked, apiKey: q("apikey").value.trim() });
    for (const id of ["translate", "replies", "apikey"]) q(id).addEventListener("change", saveSettings);

    q("version").textContent = api.version ? `v${api.version}` : "";
    (async () => {
      const settings = (await api.getSettings()) || {};
      q("translate").checked = settings.translate !== false;
      q("replies").checked = settings.includeReplies !== false;
      q("apikey").value = settings.apiKey || "";
      await poll();
      if (!destroyed) timer = setInterval(poll, 800);
    })().catch((error) => showError(error.message));

    return { destroy() { destroyed = true; clearInterval(timer); } };
  }

  root.IGUI = { mount };
})(typeof self !== "undefined" ? self : globalThis);
