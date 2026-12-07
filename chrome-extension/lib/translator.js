// Google Translate module: any language -> English.
//  * With an API key: Google Cloud Translation v2 (batched, reliable).
//  * Without a key: the free translate.googleapis.com endpoint (unofficial, throttled).
(function (root) {
  "use strict";

  const S = root.IGShared || (typeof require !== "undefined" ? require("./shared.js") : null);

  const CONFIG = {
    freeUrl: "https://translate.googleapis.com/translate_a/single",
    officialUrl: "https://translation.googleapis.com/language/translate/v2",
    officialBatch: 50,
    freeConcurrency: 3,
    maxRetries: 4,
    baseDelayMs: 800
  };

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  async function fetchWithRetry(url, init, hooks) {
    let attempt = 0;
    for (;;) {
      try {
        const response = await fetch(url, init);
        if (response.status === 429 || response.status >= 500) {
          const error = new Error(`HTTP ${response.status}`);
          error.retryable = true;
          error.retryAfter = Number(response.headers.get("retry-after")) || 0;
          throw error;
        }
        if (!response.ok) {
          const error = new Error(`HTTP ${response.status}`);
          error.retryable = false;
          error.status = response.status;
          throw error;
        }
        return response;
      } catch (error) {
        if (error.retryable === false || attempt >= CONFIG.maxRetries) throw error;
        const wait = error.retryAfter
          ? error.retryAfter * 1000
          : CONFIG.baseDelayMs * 2 ** attempt + Math.floor(Math.random() * 400);
        attempt += 1;
        if (hooks && hooks.onWait) hooks.onWait(wait, error.message);
        await sleep(wait);
      }
    }
  }

  async function freeTranslateOne(text, hooks) {
    const params = `client=gtx&sl=auto&tl=en&dt=t`;
    let response;
    if (encodeURIComponent(text).length < 1500) {
      response = await fetchWithRetry(`${CONFIG.freeUrl}?${params}&q=${encodeURIComponent(text)}`, {}, hooks);
    } else {
      response = await fetchWithRetry(`${CONFIG.freeUrl}?${params}`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8" },
        body: `q=${encodeURIComponent(text)}`
      }, hooks);
    }
    const data = await response.json();
    const translated = (data[0] || []).map((part) => (part && part[0]) || "").join("");
    const lang = typeof data[2] === "string" ? data[2] : "und";
    return { text: translated, lang };
  }

  async function officialTranslateBatch(strings, apiKey, hooks) {
    const response = await fetchWithRetry(`${CONFIG.officialUrl}?key=${encodeURIComponent(apiKey)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ q: strings, target: "en", format: "text" })
    }, hooks);
    const data = await response.json();
    const list = (data.data && data.data.translations) || [];
    if (list.length !== strings.length) throw new Error("Unexpected Google Translate response");
    return list.map((item) => ({ text: item.translatedText, lang: item.detectedSourceLanguage || "und" }));
  }

  function decodeEntities(text) {
    return String(text)
      .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
      .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
  }

  // Backend: translateMany(strings, onItem) -> [{text, lang} | {error}]. Never throws for a single string.
  function createBackend(options) {
    const hooks = { onWait: options.onWait };
    let officialDisabled = !options.apiKey;
    const info = { mode: officialDisabled ? "free" : "official", note: "" };

    async function freePool(strings, indexes, results, onItem) {
      let cursor = 0;
      const worker = async () => {
        while (cursor < indexes.length) {
          const slot = indexes[cursor++];
          try { results[slot] = await freeTranslateOne(strings[slot], hooks); }
          catch (error) { results[slot] = { error: error.message }; }
          if (onItem) onItem();
          await sleep(60 + Math.floor(Math.random() * 120));
        }
      };
      await Promise.all(Array.from({ length: CONFIG.freeConcurrency }, worker));
    }

    async function translateMany(strings, onItem) {
      const results = new Array(strings.length);
      const pending = strings.map((_, index) => index);
      if (!officialDisabled) {
        for (let start = 0; start < pending.length && !officialDisabled; start += CONFIG.officialBatch) {
          const slice = pending.slice(start, start + CONFIG.officialBatch);
          try {
            const out = await officialTranslateBatch(slice.map((i) => strings[i]), options.apiKey, hooks);
            slice.forEach((slot, k) => { results[slot] = { text: decodeEntities(out[k].text), lang: out[k].lang }; if (onItem) onItem(); });
          } catch (error) {
            if (error.retryable === false) {
              officialDisabled = true; // bad key / quota: fall back to the free endpoint
              info.mode = "free (fallback)";
              info.note = `Cloud Translation API failed (${error.message}); used the free endpoint instead.`;
            } else {
              slice.forEach((slot) => { results[slot] = { error: error.message }; if (onItem) onItem(); });
            }
          }
        }
      }
      const todo = pending.filter((slot) => !results[slot]);
      if (todo.length) await freePool(strings, todo, results, onItem);
      return results;
    }
    return { translateMany, info };
  }

  // rows: [{comment_text}] -> [{text, lang, status}] aligned with rows.
  async function translateRows(rows, options) {
    const opts = options || {};
    const backend = createBackend(opts);
    const prepared = rows.map((row) => {
      const original = S.normalizeText(row.comment_text);
      const { masked, tokens } = S.protect(original);
      return { original, masked, tokens };
    });

    const unique = new Map(); // original text -> prepared
    const outcome = new Map(); // original text -> {text, lang, status}
    for (const item of prepared) {
      if (outcome.has(item.original) || unique.has(item.original)) continue;
      if (!S.hasTranslatableText(item.masked)) outcome.set(item.original, { text: item.original, lang: "und", status: "no_text" });
      else if (S.looksEnglish(item.original)) outcome.set(item.original, { text: item.original, lang: "en", status: "original_english" });
      else unique.set(item.original, item);
    }

    const items = [...unique.values()];
    let done = 0;
    const report = () => { if (opts.onProgress) opts.onProgress(done, items.length, backend.info); };
    report();
    const first = await backend.translateMany(items.map((item) => item.masked), () => { done += 1; report(); });

    const retry = []; // items whose placeholders were lost
    items.forEach((item, index) => {
      const result = first[index];
      if (!result || result.error) { outcome.set(item.original, { text: item.original, lang: "", status: "failed" }); return; }
      if (result.lang === "en") { outcome.set(item.original, { text: item.original, lang: "en", status: "original_english" }); return; }
      const restored = S.restore(result.text, item.tokens);
      if (restored.ok) outcome.set(item.original, { text: restored.text, lang: result.lang, status: "translated" });
      else retry.push({ item, lang: result.lang });
    });

    // Placeholder lost: translate only the plain-text runs and keep the tokens verbatim.
    for (const { item, lang } of retry) {
      const runs = S.splitRuns(item.original);
      const toSend = runs.filter((run) => !run.protectedToken && /\p{L}/u.test(run.text));
      const sent = await backend.translateMany(toSend.map((run) => run.text.trim()));
      if (sent.some((entry) => !entry || entry.error)) {
        outcome.set(item.original, { text: item.original, lang: "", status: "failed" });
        continue;
      }
      let k = 0;
      const rebuilt = runs.map((run) => (run.protectedToken || !/\p{L}/u.test(run.text) ? run.text : ` ${sent[k++].text} `)).join("");
      outcome.set(item.original, { text: rebuilt.replace(/\s+/g, " ").trim(), lang, status: "translated" });
    }

    return { results: prepared.map((item) => outcome.get(item.original)), info: backend.info };
  }

  const api = { CONFIG, translateRows, fetchWithRetry, createBackend };
  root.IGTranslator = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof self !== "undefined" ? self : globalThis);
