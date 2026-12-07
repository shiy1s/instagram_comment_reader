// Long-running export worker: translates comments, builds the CSV Blob, hands a blob: URL to the service worker.
// Runs in an offscreen document because MV3 service workers are killed after ~30s idle and cannot create blob URLs.
(() => {
  "use strict";
  const { IGShared: S, IGTranslator: T } = self;

  const toBackground = (message) => chrome.runtime.sendMessage({ target: "background", ...message }).catch(() => {});
  setInterval(() => toBackground({ type: "PING" }), 10000);

  async function run(job) {
    let lastReport = 0;
    const progress = (patch) => toBackground({ type: "EXPORT_PROGRESS", jobKey: job.jobKey, ...patch });

    let translations = null;
    let info = { mode: "off", note: "" };
    if (job.translate) {
      progress({ state: "translating", done: 0, total: 0 });
      const out = await T.translateRows(job.rows, {
        apiKey: job.apiKey || "",
        onProgress: (done, total, backendInfo) => {
          const now = Date.now();
          if (done === total || now - lastReport > 300) {
            lastReport = now;
            progress({ state: "translating", done, total, mode: backendInfo.mode });
          }
        },
        onWait: (ms, why) => progress({ state: "translating", message: `Rate limited (${why}); waiting ${Math.ceil(ms / 1000)}s…` })
      });
      translations = out.results;
      info = out.info;
    }

    progress({ state: "building" });
    const { records, stats, languages } = S.buildExport(job.rows, translations, job.postId);

    const blob = new Blob(S.csvParts(records), { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    await toBackground({ type: "EXPORT_DONE", jobKey: job.jobKey, filename: job.filename, blobUrl: url, stats, languages, mode: info.mode, note: info.note, bytes: blob.size });
  }

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message.target !== "offscreen") return false;
    if (message.type === "BUILD_CSV") {
      run(message.job).catch((error) => toBackground({ type: "EXPORT_ERROR", jobKey: message.job.jobKey, error: String(error && error.message || error) }));
      sendResponse({ ok: true });
    } else if (message.type === "REVOKE") {
      URL.revokeObjectURL(message.url);
      sendResponse({ ok: true });
    }
    return false;
  });
})();
