# Instagram Comment Collector (Chrome extension, Manifest V3)

Open an Instagram post or Reel, click **Start**, and the extension collects every comment (and replies) while it
scrolls for you. Click **Stop**, then **Export CSV**, and you get an **NLP-ready CSV** in your Downloads folder, with every
comment translated to English by Google Translate. Everything runs in the browser: no Python, no backend.

## Install
1. `chrome://extensions` -> enable **Developer mode** -> **Load unpacked** -> select the `chrome-extension/` folder.
2. Open a post (`instagram.com/p/...`) or reel (`/reel/...`) while signed in, click the extension icon, press **Start**.
3. Press **Stop** when you have enough, then **Export CSV**. Collection never stops by itself.

If the Instagram tab was already open when you installed or reloaded the extension, reload the tab once.

## What you get
- **Include replies** checkbox (on by default). Untick it before **Start** and reply threads are never opened or collected; it also filters the export.
- **Floating panel**: click **Float ↗** in the popup to get the same controls as a draggable panel on the Instagram page (drag by the title bar, minimize, close; position is remembered).
- Live counter of unique comments; duplicates (re-rendered rows) are never counted twice.
- Auto-scroll, plus automatic clicks on "Load more comments" / "View replies".
- Survives closing the popup and reloading the page (progress is stored; collection resumes in the same tab).
- **Clear** wipes the saved comments for that post; **Export CSV** can be pressed again later to re-export without collecting.

## Translation
- Default: free `translate.googleapis.com` endpoint (unofficial; may throttle very large exports).
- Optional: paste a **Google Cloud Translation API key** in the popup (stored only in `chrome.storage.local`) for
  batched, reliable translation. A bad key silently falls back to the free endpoint.
- Obvious English, emoji-only and mention/hashtag-only comments are not sent to Google. Identical texts are translated once.
- `@mentions`, `#hashtags` and URLs are protected and returned verbatim. Rate limits (429) and errors are retried with
  exponential backoff; a comment that still fails is kept in its original text with `translation_status = failed`.
- Untick **Translate to English** to export without translating.

## CSV columns (UTF-8 with BOM, CRLF, every field quoted)
`comment_id, parent_comment_id, post_id, username, is_reply, timestamp, like_count, original_comment,
detected_language, translation_status, text_en, clean_text, emojis, word_count`

| column | meaning |
|---|---|
| `text_en` | English text, original casing/punctuation/emoji kept (good for VADER, transformers) |
| `clean_text` | lower-case, no URLs / @mentions / emoji / punctuation; `#tag` -> `tag` (good for TF-IDF, topic models) |
| `translation_status` | `translated`, `original_english`, `no_text` (emoji/mention only), `failed`, `skipped` (translation off) |
| `detected_language` | language code from Google (`es`, `hi`, `ml`, ...); `und` when there is no text to detect |
| `emojis` | emoji found in the original comment, space separated |

Rows without any text (e.g. GIF-only) are dropped. Load with `pandas.read_csv(path, encoding="utf-8-sig")`.

## Layout
```
chrome-extension/
  manifest.json      content.js   popup.html / popup.js
  ui.js              the UI shared by the popup and the floating panel
  background.js      orchestrates export jobs + download
  offscreen.html/js  translates + builds the CSV Blob (MV3 service workers can be killed; this page can not)
  lib/shared.js      CSV, text cleaning, token protection (pure functions)
  lib/translator.js  Google Translate module (free endpoint + Cloud API, batching, retries, cache)
```

## Known limits
The collector was developed against two live-page DOM dumps and mock pages. If Instagram changes its markup and
collection returns 0, the selectors to adjust are in `content.js` (`PERMALINK_RE`, `findCommentRow`, `extractText`).

Instagram's terms restrict automated collection. Use this for your own research and handle personal data responsibly.
