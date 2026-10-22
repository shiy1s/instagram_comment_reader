# Use your existing Instagram login

This toolkit contains a Chrome extension and a Streamlit sentiment analyzer.
Use your normal Chrome profile where Instagram already works. The extension
does not need Playwright, a separate browser profile, or a new login.

## Install

1. Extract the toolkit ZIP to a permanent folder, or clone this repository.
2. In normal Chrome, open `chrome://extensions`.
3. Enable **Developer mode**, click **Load unpacked**, and select the
   **chrome-extension** folder containing `manifest.json`.
4. Pin **Instagram Comment Collector** using Chrome's puzzle-piece menu.
5. Open `https://www.instagram.com/p/DctWzhYxElg/` and open the comments.
6. Click the extension icon and **Start / resume**.

The popup may close while you scroll; collection continues in that tab.
Expand comments and replies yourself, or enable **Automatically scroll and
expand replies** before starting. Automatic loading recognizes English controls.
To change modes while running, press Pause and then Start.

Reopen the extension to see the count and select **Export comments.csv**.
You may export at any point and continue collecting. The analyzer can merge
overlapping exports by post and comment ID.

## Analyze on Windows

Double-click **Start Analyzer.cmd** in the toolkit folder. The first launch
installs Python packages and requires Internet access. Keep its terminal open.
You already need Python installed; the launcher uses Windows' `py` command.

Alternatively, open this folder in VS Code and run:

```powershell
py -m venv .venv
.\.venv\Scripts\python.exe -m pip install --timeout 120 -r requirements-extension.txt
.\.venv\Scripts\python.exe -m streamlit run analyze_export.py
```

Skip creation if `.venv` already exists. Open the Local URL printed by Streamlit,
upload the extension's CSV, and press **Analyze collected comments**.
You get positive/negative/neutral counts, percentages, individual scores, and CSV
downloads. This analyzer has no 5,000-comment cap; files are limited to 200 MB
each and your computer's RAM is still a practical limit.

## Permissions and stored data

- `activeTab` and `scripting` let the extension read the Instagram tab you select
  when you click its icon. It does not request access to every website.
- `storage` and `unlimitedStorage` keep collected comments locally without the
  small default storage quota. No comments are uploaded to an external server.
- The extension does not read cookies, passwords, private messages, or the login
  database, and does not issue direct Instagram API requests.
- Saved progress survives reloads in the same tab. Reopen the extension and press
  Start again. Other tabs have separate collections; export before closing a tab.
  Browser restarts may change tab IDs.
- Clear the current collection using **Saved data → Clear this tab's saved
  collection**. Removing the extension removes all of its stored data. Previously
  downloaded CSVs stay in your Downloads folder.
- To switch posts, navigate to the other post, reload, then reopen the extension.

## Coverage and limitations

Only loaded comments with recognized comment links and text or image markup are captured.
Nested replies have distinct IDs. Captions and arbitrary page text without a
comment link are excluded. Identical text from different comment IDs is retained.

Instagram changes its markup. Hidden/deleted comments, collapsed threads,
ranking, missing permalinks, and truncated text can cause incomplete data.
A nonzero count does not prove full coverage. Auto-loading pauses after 12 cycles
without new IDs; that is a stall signal, not confirmation that every comment was
collected. You can load more manually and resume.

If the count stays zero after opening comments and expanding a reply, the current
page layout may be unsupported. Report this for diagnosis instead of interpreting
zero as an empty post.

VADER is an English model. Spanish, other languages, sarcasm, and slang can be
misclassified. Scores are not probabilities. Neutral can mean unrecognized text.

CSV exports escape formula-like comments for spreadsheet safety. The analyzer
uses the accompanying `comment_escaped` field to restore the original text.

Browser tests use synthetic fixtures. Live signed-in Instagram collection and
full-post coverage have not been verified in the cloud environment.
There is no need to paste code into Chrome's developer Console.

## Update to version 1.1.1

Version 1.1.1 fixes missed comments during rapid scrolling: rows are collected
as they change, including reused comment links, instead of waiting for the page
to stop changing. The counter and CSV use the same saved, unique comment IDs;
scrolling back over an already collected comment does not count it again.
Saved progress remains available. After updating and resuming, scroll back over
previously visited comments to capture any rows the older version missed.

Follow the reload steps below to activate the fix in an already open post.

## Update to version 1.1 and review image comments

In your repository folder, run `git pull --ff-only origin main`. If you installed
from the ZIP, extract the updated ZIP before continuing. Open `chrome://extensions`
and click **Reload** on Instagram Comment Collector, then refresh the Instagram
post. Reopen the extension and Start. Restart the analyzer to load its changes.

Auto-loading now scrolls only the nearest internal comments panel. It never
scrolls the document or the account's other posts. If no panel is recognized,
it pauses with instructions; disable automatic loading to collect while you
scroll the comments manually. Both `/p/CODE/` and `/username/p/CODE/` URLs work.

Export a new CSV to include image/GIF metadata. The extension collects image-only
comments when their comment links and image markup are recognized, excluding
avatars. Existing exports do not contain this metadata. Images with generic or
missing descriptions cannot be identified automatically: this toolkit does not
run face recognition, OCR, or a vision model. It stores image URLs and descriptions,
not downloaded images; image links may expire or require your Instagram session.

Your custom rules mark Ronaldo / Cristiano / CR7, FIFA boy, and FIFA president /
Infantino text or image descriptions as **Negative**. These are your chosen labels,
not an objective judgment about the picture. In **Review image / GIF comments**,
use the image link or find the comment in Instagram, choose **Ronaldo**, **FIFA boy**,
or **FIFA president**, and click **Apply image labels** to mark an unlabeled image
Negative. Choose **Other** for images that do not match; for other image-only
comments, select a manual sentiment. Unreviewed images are shown as **Needs review**
and excluded from positive/negative/neutral totals until classified. Manual labels
last in the current Streamlit session; download the results before closing it or
uploading another dataset. The Score column remains a text score, never an image
score; the Reason column explains custom overrides.
