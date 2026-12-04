# Instagram Comment Collector

A browser-only Chrome extension (Manifest V3) that collects comments from the Instagram post or reel currently open in the active tab and exports them to CSV.

## Files

```
chrome-extension/
├── manifest.json
├── popup.html
├── popup.js
├── content.js
└── background.js
```

There is no Python runtime, Playwright, BeautifulSoup, or external service.

## Install

1. Download or clone this repository.
2. Open `chrome://extensions` in Chrome.
3. Enable **Developer mode**.
4. Select **Load unpacked**.
5. Choose the `chrome-extension` folder.
6. Open an Instagram post (`instagram.com/p/...`) or reel (`instagram.com/reel/...`).
7. Click the extension icon and press **Start**.
8. Press **Stop** when finished. The CSV is sent to Chrome Downloads automatically.

The collector keeps running in the Instagram tab if the popup is closed. Keep that tab open until you press Stop.

## CSV

The exported file is named:

`instagram_comments_<post_id>_<date>.csv`

Columns:

- `username`
- `comment_text`
- `timestamp`
- `like_count`
- `is_reply`

The CSV includes a UTF-8 BOM and quotes every cell, escaping embedded quotes, commas, and line breaks.

## How collection works

- A content script runs only on the current post/reel URL.
- A `MutationObserver` detects dynamically inserted or updated comment DOM.
- The collector scrolls the nearest scrollable comment container and clicks recognized **Load more comments**, **View replies**, and similar controls.
- A Set-like Map deduplicates by comment ID. If no ID is exposed, the fallback key is username + comment text + timestamp.
- The content script saves progress in `chrome.storage.local`; the popup reads the current count and status.
- The Manifest V3 service worker creates the CSV and starts the download with `chrome.downloads`.

## Selector maintenance

Instagram's DOM is not a public, stable API. If the collector stops recognizing rows after an Instagram UI change, inspect a comment in Chrome DevTools and update the semantic/structural selectors in `content.js`:

- `commentIdFromAnchor()`: recognizes comment permalink URLs.
- `findCommentRow()`: finds the DOM element representing one comment.
- `extractText()`, `extractUsername()`, `extractTimestamp()`, and `extractLikes()`: read fields from that row.
- `findScrollContainer()`: identifies the scrollable comments panel.
- `expandMoreButtons()`: recognizes buttons that reveal additional comments or replies.

Prefer permalink URLs, `time[datetime]`, `dir="auto"`, accessible labels, and semantic elements. Avoid relying on generated CSS class names.

## Limitations

This is a DOM-based collector. It can only capture comments Instagram actually renders in the open page and exposes to the signed-in user. Private/unavailable comments, hidden comments, or comments that Instagram does not load may not be collected. Instagram may change its interface at any time. Use it responsibly and respect Instagram's terms, rate limits, and other users' privacy.
