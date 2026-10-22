# Messi Instagram comment sentiment

Collect comments from the Instagram tab where you are already logged in, then
classify them as **Positive**, **Negative**, or **Neutral** in Streamlit.

The recommended workflow is the **Chrome extension + `analyze_export.py`**.
The earlier Beautiful Soup and Playwright versions are also included.

## Get the project in VS Code (Windows)

For the first download, open a PowerShell terminal:

```powershell
cd "$env:USERPROFILE\Desktop"
git clone https://github.com/shiy1s/new.git messi-project
cd messi-project
code .
```

This creates a new folder and preserves any files in your old `messi` folder.
If you already cloned this repository, open that clone in VS Code and run:

```powershell
git pull --ff-only origin main
```

Keep or commit local changes before updating; do not reset or delete your work
to make a pull succeed.

Alternatively, download **`messi-comment-toolkit.zip`** from this repository,
using GitHub's **Download raw file** button on the file page, and extract it.
The ZIP includes the extension, analyzer, dependency list, launcher, and guide.

## Install the Chrome extension

1. In your normal Chrome profile where Instagram works, open `chrome://extensions`.
2. Enable **Developer mode**, then choose **Load unpacked**.
3. Select this project's **`chrome-extension`** folder.
4. Open https://www.instagram.com/p/DctWzhYxElg/ and its comments.
5. Click the extension icon, then **Start / resume**.
6. Scroll and expand replies, or enable automatic loading before starting.
7. Reopen the extension to check progress and **Export comments.csv**.

There is no new login or separate browser profile in this workflow.
See [EXTENSION-START-HERE.md](EXTENSION-START-HERE.md) for detailed instructions,
permissions, storage behavior, and collection limitations.

## Start the sentiment page

Double-click **`Start Analyzer.cmd`** on Windows. It prepares a virtual environment,
installs dependencies, and starts Streamlit. Keep the terminal open.

Or run from the project folder:

```powershell
py -m venv .venv
.\.venv\Scripts\python.exe -m pip install --timeout 120 -r requirements-extension.txt
.\.venv\Scripts\python.exe -m streamlit run analyze_export.py
```

If `.venv` already exists and works, omit its creation. Open the Local URL printed
by Streamlit, upload one or more extension CSVs, and analyze them. Overlapping
exports are merged by post and comment ID. There is no fixed comment-count cap;
uploads are limited to 200 MB per file and available RAM remains a limit.

On macOS/Linux, use `python3 -m venv .venv` and `.venv/bin/python` in place of
the Windows Python commands.

## Other included versions

- **`app.py` + `sentiment.py`**: original Beautiful Soup public-HTML extraction,
  pasted comments, or TXT/CSV uploads. Static HTML usually does not include
  Instagram comments. This legacy app has a 5,000-comment / 2 MB upload limit.
- **`messi_playwright.py`**: optional browser collector and saved-results dashboard.
  Instagram can require device approval or block collection. It cannot bypass
  these checks, and every run replaces its saved JSON.

For these versions, install `requirements.txt`. Example Playwright commands:

```powershell
.\.venv\Scripts\python.exe -m pip install --timeout 120 -r requirements.txt
.\.venv\Scripts\python.exe -m playwright install chromium
.\.venv\Scripts\python.exe messi_playwright.py --collect --minutes 30
.\.venv\Scripts\python.exe -m streamlit run messi_playwright.py
```

The optional `--cdp` flag attaches to a dedicated, manually opened Chrome session
at `127.0.0.1:9222`. It does not reuse a normal Chrome window automatically, does
not bypass account verification, and is not needed for the extension workflow.

## Model and coverage

VADER is an English rule-based model. Spanish and other languages, sarcasm,
emojis, and football slang can be misclassified. Scores are not confidence
percentages. Positive scores are ≥ 0.05; negative scores are ≤ −0.05; the rest
are neutral.

The extension only collects recognizable comments Instagram has loaded. Hidden,
deleted, ranked-out, truncated, or unsupported comment layouts can cause missing
data. A stalled count never proves that all comments were collected.

## Development checks

Install all dependencies and a Chromium browser for browser-fixture tests:

```bash
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
.venv/bin/python -m playwright install chromium
.venv/bin/python -m unittest discover -s tests -v
node --check chrome-extension/collector.js
node --check chrome-extension/popup.js
.venv/bin/python build_toolkit.py
```

Tests use synthetic comments and local fixture pages, not real Messi comments.
Unpacked extension installation may be skipped if the browser administrator
prohibits it. Passing tests do not establish live Instagram collection.

The ZIP is tracked so it can be downloaded from GitHub. Regenerate it with
`python build_toolkit.py` whenever its source files change.

Chrome extension v1.1 scrolls only the comments panel, supports username-prefixed
post URLs, and exports image/GIF metadata. The standalone analyzer includes custom
negative rules and manual image review. See [the update and image review instructions](EXTENSION-START-HERE.md#update-to-version-11-and-review-image-comments).

Version 1.1.1 fixes undercounting when comments are rapidly replaced while scrolling
or existing links are reused for new comments. Update the files, reload the extension,
and refresh the Instagram post before resuming. See [the counter fix instructions](EXTENSION-START-HERE.md#update-to-version-111).
