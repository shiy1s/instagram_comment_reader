# Instagram Comment Collector

A browser-only Chrome Manifest V3 extension that collects comments from the Instagram post or reel currently open in the active tab and exports them as a UTF-8 CSV.

## Features

- Collects only the post or reel open in the active tab.
- Start and Stop controls in the extension popup.
- Continues collecting after the popup closes, while the Instagram tab remains open.
- Uses a MutationObserver to capture dynamically inserted comment rows.
- Scrolls the detected comments panel and clicks common Load more comments / View replies controls.
- Deduplicates by comment ID when available; otherwise uses username + comment text + timestamp.
- Saves progress locally using chrome.storage.
- Automatically downloads a CSV when Stop is pressed.
- No Python, Playwright, BeautifulSoup, external service, or Instagram API calls.

## Install

1. Download or clone this repository.
2. In Chrome, open chrome://extensions.
3. Turn on Developer mode.
4. Click Load unpacked.
5. Select the repository's chrome-extension folder.
6. Open an Instagram post or reel page, such as instagram.com/p/... or instagram.com/reel/...
7. Open the extension popup and click Start.
8. Click Stop & export when finished. The CSV is saved to Chrome's default Downloads folder.

Open the post's comments before starting if Instagram has not expanded them. You can close the popup while collection runs; reopen it to see the live count.

## CSV columns

username, comment_text, timestamp, like_count, is_reply

The CSV includes a UTF-8 BOM, quotes every field, doubles embedded quotes, and preserves commas and line breaks.

## Selector maintenance

Instagram frequently changes its DOM. The collector avoids generated CSS class-name selectors where possible and looks for semantic elements such as profile links, time elements, buttons, aria-labels, list items, and scrollable ancestors.

If Instagram changes its layout, review these functions in content.js:

- isProfileLink() recognizes profile links.
- findCommentRows() finds likely comment containers.
- textFromRow() extracts comment text.
- commentPermalink() finds a stable comment ID when available.
- commentsScroller() identifies the comments panel to scroll.
- clickLoadMore() recognizes load-more and reply controls.

Avoid relying on generated CSS class names; they change frequently.

## Limitations and privacy

- Instagram may change its DOM at any time. This extension has not been verified against every layout, account type, language, or experiment.
- Only comments that become visible in the page DOM and can be recognized are collected. Hidden, deleted, filtered, or inaccessible comments are not retrieved.
- Automatic scrolling does not bypass login requirements, access controls, rate limits, or anti-automation protections.
- The collector does not stop because no new comments appear. If Instagram stops loading comments, it remains in Collecting mode until you press Stop.
- Keep the Instagram tab open while collecting. Navigating away ends that page's collection context.
- Timestamp and like count can be blank when Instagram does not expose them in visible markup.
- Comments are processed in the browser and stored locally. The extension does not send them to a third-party server.
