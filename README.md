# Instagram Comment Collector (Chrome extension, Manifest V3)

Open an Instagram post or Reel, click **Start**, and the extension collects every comment (and replies) while it
scrolls for you. Click **Stop & export** and you get an **NLP-ready CSV** in your Downloads folder, with every
comment translated to English by Google Translate. Everything runs in the browser: no Python, no backend.

## Install
1. `chrome://extensions` -> enable **Developer mode** -> **Load unpacked** -> select the `chrome-extension/` folder.
2. Open a post (`instagram.com/p/...`) or reel (`/reel/...`) while signed in, click the extension icon, press **Start**.
3. Press **Stop & export** when you are done. Collection never stops by itself.

If the Instagram tab was already open when you installed or reloaded the extension, reload the tab once.

## CSV columns (UTF-8 with BOM)
`comment_id, parent_comment_id, post_id, username, is_reply, timestamp, like_count, original_comment,
detected_language, translation_status, text_en, clean_text, emojis, word_count`

Load with `pandas.read_csv(path, encoding="utf-8-sig")`.
