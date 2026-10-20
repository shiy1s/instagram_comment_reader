"""Static HTML extraction and English comment sentiment analysis."""
import csv
import io
import json
import re
import time
from urllib.parse import urlsplit

import requests
from bs4 import BeautifulSoup
from vaderSentiment.vaderSentiment import SentimentIntensityAnalyzer

DEFAULT_URL = "https://www.instagram.com/p/DctWzhYxElg/"
LABELS = ("Positive", "Negative", "Neutral")
MAX_COMMENTS = 5000
MAX_COMMENT_LENGTH = 5000
MAX_UPLOAD_BYTES = 2 * 1024 * 1024


class CommentAccessError(ValueError):
    """The public page did not supply usable comments."""


def normalize_post_url(url):
    try:
        parsed = urlsplit(url.strip())
        valid = (
            parsed.scheme == "https"
            and parsed.hostname in {"instagram.com", "www.instagram.com"}
            and not parsed.username and not parsed.password
            and parsed.port in {None, 443}
            and re.fullmatch(r"/(p|reel)/[A-Za-z0-9_-]+/?", parsed.path)
        )
    except ValueError:
        valid = False
    if not valid:
        raise ValueError("Enter an HTTPS Instagram post or reel URL.")
    return "https://www.instagram.com" + parsed.path.rstrip("/") + "/"


def clean_comments(comments):
    cleaned = [text.strip() for text in comments if isinstance(text, str) and text.strip()]
    if not cleaned:
        raise ValueError("No comments found. Add at least one nonempty comment.")
    if len(cleaned) > MAX_COMMENTS:
        raise ValueError("Use at most 5,000 comments in this legacy app. Use analyze_export.py for larger extension exports.")
    if any(len(text) > MAX_COMMENT_LENGTH for text in cleaned):
        raise ValueError(f"Each comment must be at most {MAX_COMMENT_LENGTH:,} characters.")
    return cleaned


def extract_comments(html):
    soup = BeautifulSoup(html, "html.parser")
    comments, seen = [], set()

    def add(record):
        if not isinstance(record, dict):
            return
        text = record.get("text") or record.get("body")
        if not isinstance(text, str) or not text.strip():
            return
        identifier = record.get("id") or record.get("@id") or record.get("pk")
        key = ("id", str(identifier)) if identifier is not None else ("text", text.strip())
        if key not in seen:
            seen.add(key)
            comments.append(text.strip())

    def walk(root):
        pending = [root]
        while pending:
            value = pending.pop()
            if isinstance(value, list):
                pending.extend(reversed(value))
            elif isinstance(value, dict):
                kind = value.get("@type")
                if kind == "Comment" or (isinstance(kind, list) and "Comment" in kind):
                    add(value)
                for key, item in value.items():
                    if key in {"edge_media_to_comment", "edge_media_to_parent_comment", "edge_threaded_comments"}:
                        if isinstance(item, dict) and isinstance(item.get("edges"), list):
                            for edge in item["edges"]:
                                if isinstance(edge, dict):
                                    add(edge.get("node"))
                    elif key == "comment":
                        for record in item if isinstance(item, list) else [item]:
                            add(record)
                    if isinstance(item, (dict, list)):
                        pending.append(item)

    for script in soup.find_all("script"):
        raw = (script.string or script.get_text()).strip()
        if raw.startswith("window._sharedData") and "=" in raw:
            raw = raw.split("=", 1)[1].strip().rstrip(";")
        try:
            walk(json.loads(raw))
        except (ValueError, RecursionError):
            continue
    return comments


def fetch_comments(url):
    url = normalize_post_url(url)
    try:
        with requests.get(
            url, headers={"User-Agent": "MessiCommentSentiment/1.0", "Accept": "text/html"},
            timeout=(5, 15), allow_redirects=False, stream=True,
        ) as response:
            if response.status_code != 200:
                raise CommentAccessError(
                    f"Instagram did not provide the post page (HTTP {response.status_code}). "
                    "Use the Chrome extension or paste/upload comments."
                )
            chunks, size, started = [], 0, time.monotonic()
            for chunk in response.iter_content(chunk_size=65536):
                size += len(chunk)
                if size > 8 * 1024 * 1024 or time.monotonic() - started > 30:
                    raise CommentAccessError("The page exceeded the download limit. Paste or upload comments instead.")
                chunks.append(chunk)
            html = b"".join(chunks).decode("utf-8", errors="replace")
    except requests.RequestException as exc:
        raise CommentAccessError("Could not retrieve Instagram. Paste comments or use the Chrome extension.") from exc
    comments = extract_comments(html)
    if not comments:
        raise CommentAccessError(
            "No public comments were embedded in this page. Beautiful Soup cannot log in or execute JavaScript. "
            "Use the Chrome extension or paste/upload comments."
        )
    return clean_comments(comments)


def read_upload(data, filename):
    if len(data) > MAX_UPLOAD_BYTES:
        raise ValueError("Upload a file no larger than 2 MB in this legacy app.")
    try:
        text = data.decode("utf-8-sig")
    except UnicodeDecodeError as exc:
        raise ValueError("Save the file with UTF-8 encoding.") from exc
    if filename.lower().endswith(".txt"):
        return clean_comments(text.splitlines())
    if not filename.lower().endswith(".csv"):
        raise ValueError("Upload a .txt or .csv file.")
    try:
        reader = csv.DictReader(io.StringIO(text), strict=True)
        column = next((name for name in reader.fieldnames or [] if name.strip().lower() in {"comment", "comments", "text"}), None)
        if not column:
            raise ValueError("CSV files need a column named comment, comments, or text.")
        return clean_comments([row.get(column) for row in reader])
    except csv.Error as exc:
        raise ValueError("The CSV could not be read. Check its formatting.") from exc


def sentiment_label(score):
    return "Positive" if score >= .05 else "Negative" if score <= -.05 else "Neutral"


def analyze_comments(comments):
    analyzer = SentimentIntensityAnalyzer()
    rows = []
    for text in clean_comments(comments):
        score = analyzer.polarity_scores(text)["compound"]
        rows.append({"Comment": text, "Sentiment": sentiment_label(score), "Score": score})
    return rows


def results_csv(rows):
    output = io.StringIO()
    writer = csv.DictWriter(output, fieldnames=["Comment", "Sentiment", "Score"])
    writer.writeheader()
    for row in rows:
        safe = dict(row)
        if safe["Comment"].lstrip().startswith(("=", "+", "-", "@")):
            safe["Comment"] = "'" + safe["Comment"]
        writer.writerow(safe)
    return output.getvalue()
