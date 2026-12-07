// Pure helpers shared by the offscreen document and the tests (no DOM, no chrome.* APIs).
(function (root) {
  "use strict";

  const PROTECT_RE = new RegExp(
    [
      "https?:\\/\\/[^\\s]+",
      "www\\.[^\\s]+",
      "@[A-Za-z0-9_](?:[A-Za-z0-9_.]*[A-Za-z0-9_])?",
      "#[\\p{L}\\p{N}_]+"
    ].join("|"),
    "giu"
  );
  const EMOJI_RE = /\p{Regional_Indicator}{2}|\p{Extended_Pictographic}[\u{1F3FB}-\u{1F3FF}\uFE0F]*(?:\u200D\p{Extended_Pictographic}[\u{1F3FB}-\u{1F3FF}\uFE0F]*)*/gu;
  const INVISIBLE_RE = /[\u200B\u200C\u200E\u200F\u2060\uFEFF\u0000-\u0008\u000B\u000C\u000E-\u001F]/g;

  const EN_STOPWORDS = new Set((
    "the a an and or but if so of to in on at for with from by is are was were be been am i you he she it we they " +
    "my your this that these those not no yes do does did have has had will would can could just very love like " +
    "so too what who how why when where all me him her us them its our their there here good great nice best"
  ).split(" "));

  function normalizeText(value) {
    return String(value == null ? "" : value)
      .normalize("NFC")
      .replace(INVISIBLE_RE, "")
      .replace(/\s+/g, " ")
      .trim();
  }

  function csvCell(value) {
    const text = value === null || value === undefined ? "" : String(value);
    return '"' + text.replace(/"/g, '""') + '"';
  }

  // Replace URLs, @mentions and #hashtags with alphanumeric placeholders the translator leaves alone.
  function protect(text) {
    const tokens = [];
    const masked = String(text).replace(PROTECT_RE, (match) => {
      tokens.push(match);
      return ` XQ${tokens.length - 1}QX `;
    });
    return { masked: masked.replace(/\s+/g, " ").trim(), tokens };
  }

  function restore(text, tokens) {
    let out = String(text);
    let ok = true;
    tokens.forEach((token, index) => {
      const re = new RegExp(`XQ${index}QX`, "gi");
      if (!re.test(out)) ok = false;
      out = out.replace(new RegExp(`XQ${index}QX`, "gi"), () => token);
    });
    out = out.replace(/\s+([,.!?;:])/g, "$1").replace(/\s+/g, " ").trim();
    return { text: out, ok };
  }

  // Text runs between protected tokens, used when a placeholder gets lost in translation.
  function splitRuns(text) {
    const runs = [];
    let last = 0;
    String(text).replace(PROTECT_RE, (match, offset) => {
      runs.push({ text: text.slice(last, offset), protectedToken: false });
      runs.push({ text: match, protectedToken: true });
      last = offset + match.length;
      return match;
    });
    runs.push({ text: String(text).slice(last), protectedToken: false });
    return runs;
  }

  function hasTranslatableText(masked) {
    return /\p{L}/u.test(String(masked).replace(/XQ\d+QX/g, ""));
  }

  // Cheap check so obvious English is not sent to Google at all.
  function looksEnglish(text) {
    if (/[^\x00-\x7F\u2018\u2019\u201C\u201D\u2026\u2013\u2014]/.test(text.replace(EMOJI_RE, ""))) return false;
    const words = text.toLowerCase().match(/[a-z']+/g) || [];
    if (words.length < 3) return false;
    const hits = words.filter((word) => EN_STOPWORDS.has(word)).length;
    return hits >= 2 && hits / words.length >= 0.3;
  }

  function extractEmojis(text) {
    return (String(text).match(EMOJI_RE) || []).join(" ");
  }

  // Lower-case, no URLs / mentions / emoji / punctuation: ready for TF-IDF, topic models, etc.
  function cleanText(text) {
    return String(text)
      .replace(PROTECT_RE, (match) => (match.startsWith("#") ? match.slice(1) : " "))
      .replace(EMOJI_RE, " ")
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s']/gu, " ")
      .replace(/(^|\s)'+|'+(?=\s|$)/g, "$1")
      .replace(/\s+/g, " ")
      .trim();
  }

  function wordCount(text) {
    return text ? text.split(" ").filter(Boolean).length : 0;
  }

  const COLUMNS = [
    "comment_id", "parent_comment_id", "post_id", "username", "is_reply", "timestamp", "like_count",
    "original_comment", "detected_language", "translation_status", "text_en", "clean_text", "emojis", "word_count"
  ];

  function toRecord(row, translation, postId) {
    const original = normalizeText(row.comment_text);
    const english = translation ? normalizeText(translation.text) : original;
    const clean = cleanText(english);
    return {
      comment_id: row.comment_id || "",
      parent_comment_id: row.parent_comment_id || "",
      post_id: postId,
      username: row.username || "",
      is_reply: row.is_reply ? "true" : "false",
      timestamp: row.timestamp || "",
      like_count: row.like_count === "" || row.like_count == null ? "" : row.like_count,
      original_comment: original,
      detected_language: translation ? translation.lang : "",
      translation_status: translation ? translation.status : "skipped",
      text_en: english,
      clean_text: clean,
      emojis: extractEmojis(original),
      word_count: wordCount(clean)
    };
  }

  function csvParts(records) {
    const parts = ["\uFEFF" + COLUMNS.map(csvCell).join(",") + "\r\n"];
    let buffer = [];
    for (const record of records) {
      buffer.push(COLUMNS.map((column) => csvCell(record[column])).join(",") + "\r\n");
      if (buffer.length >= 500) { parts.push(buffer.join("")); buffer = []; }
    }
    if (buffer.length) parts.push(buffer.join(""));
    return parts;
  }

  // rows + translations -> records and statistics (used by offscreen.js and the tests).
  function buildExport(rows, translations, postId) {
    const stats = { total: 0, translated: 0, original_english: 0, no_text: 0, failed: 0, skipped: 0, dropped_empty: 0 };
    const languages = {};
    const records = [];
    rows.forEach((row, index) => {
      if (!normalizeText(row.comment_text)) { stats.dropped_empty += 1; return; }
      const record = toRecord(row, translations ? translations[index] : null, postId);
      records.push(record);
      stats.total += 1;
      stats[record.translation_status] = (stats[record.translation_status] || 0) + 1;
      if (record.detected_language) languages[record.detected_language] = (languages[record.detected_language] || 0) + 1;
    });
    return { records, stats, languages };
  }

  const api = {
    COLUMNS, normalizeText, csvCell, protect, restore, splitRuns, hasTranslatableText, looksEnglish,
    extractEmojis, cleanText, wordCount, toRecord, buildExport, csvParts
  };
  root.IGShared = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof self !== "undefined" ? self : globalThis);
