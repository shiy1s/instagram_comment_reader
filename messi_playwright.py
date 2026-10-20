"""Optional browser collector: python messi_playwright.py --collect.
Dashboard: python -m streamlit run messi_playwright.py
"""
import argparse
import csv
import io
import json
import re
import sys
import time
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

DEFAULT_URL = "https://www.instagram.com/p/DctWzhYxElg/"
OUTPUT = Path(__file__).with_name("messi_browser_results.json")
MORE = re.compile(r"(?:load|view|see|show)\s+(?:(?:all|more|previous|\d[\d,]*)\s+)*(?:comments|replies)", re.I)


def post_identity(url):
    match = re.fullmatch(r"https://(?:www\.)?instagram\.com/(p|reel)/([\w-]+)/?(?:\?[^#]*)?(?:#.*)?", url, re.ASCII)
    if not match:
        raise ValueError("Use an HTTPS Instagram post or reel URL.")
    shortcode = match[2]
    alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"
    media_id = 0
    for char in shortcode:
        media_id = media_id * 64 + alphabet.index(char)
    return f"https://www.instagram.com/{match[1]}/{shortcode}/", shortcode, str(media_id)


class Collector:
    def __init__(self, url):
        from vaderSentiment.vaderSentiment import SentimentIntensityAnalyzer
        self.url, self.code, self.media_id = post_identity(url)
        self.rows = {}
        self.blocked = ""
        self.analyzer = SentimentIntensityAnalyzer()

    def add(self, record):
        identifier = record.get("pk") or record.get("id")
        text = record.get("text")
        if identifier is None or not isinstance(text, str) or not text.strip():
            return
        if str(identifier) in self.rows and self.rows[str(identifier)]["Comment"] == text:
            return
        score = self.analyzer.polarity_scores(text)["compound"]
        label = "Positive" if score >= .05 else "Negative" if score <= -.05 else "Neutral"
        self.rows[str(identifier)] = {"ID": str(identifier), "Comment": text, "Sentiment": label, "Score": score}

    def ingest(self, data):
        pending = [data]
        while pending:
            item = pending.pop()
            if isinstance(item, list):
                pending.extend(item)
            elif isinstance(item, dict):
                for key, value in item.items():
                    if key in {"comments", "preview_comments", "child_comments", "preview_child_comments",
                               "edge_media_to_comment", "edge_media_to_parent_comment", "edge_threaded_comments"} or (
                        key.startswith("xdt_") and "comments" in key and key.endswith("connection")
                    ):
                        records = value.get("edges", []) if isinstance(value, dict) else value
                        if isinstance(records, list):
                            for record in records:
                                if isinstance(record, dict):
                                    node = record.get("node", record)
                                    if isinstance(node, dict):
                                        self.add(node)
                    if isinstance(value, (dict, list)):
                        pending.append(value)

    def relevant_request(self, response):
        parsed = urlsplit(response.url)
        if not parsed.hostname or not (parsed.hostname == "instagram.com" or parsed.hostname.endswith(".instagram.com")):
            return False
        if re.search(rf"/media/{self.media_id}/comments(?:/|$)", parsed.path):
            return True
        if re.search(r"/comments/(\d+)/child_comments/", parsed.path):
            return any(f"/comments/{identifier}/" in parsed.path for identifier in self.rows)
        if "graphql" not in parsed.path:
            return False
        raw = response.request.post_data or parsed.query
        try:
            payload = json.loads(raw)
        except ValueError:
            payload = {key: values[0] for key, values in parse_qs(raw).items()}
        pending = [payload]
        while pending:
            value = pending.pop()
            if isinstance(value, dict):
                for key, item in value.items():
                    if key in {"shortcode", "code", "media_id", "mediaID", "id"} and str(item) in {self.code, self.media_id}:
                        return True
                    if key == "parent_comment_id" and str(item) in self.rows:
                        return True
                    pending.append(item)
            elif isinstance(value, list):
                pending.extend(value)
            elif isinstance(value, str) and value.startswith(("{", "[")):
                try:
                    pending.append(json.loads(value))
                except ValueError:
                    pass
        return False

    def on_response(self, response):
        if response.url.split("?", 1)[0] == self.url and response.status in {401, 403, 429}:
            self.blocked = f"Instagram stopped access (HTTP {response.status})."
            return
        if not self.relevant_request(response):
            return
        if response.status in {401, 403, 429}:
            self.blocked = f"Instagram stopped access (HTTP {response.status})."
            return
        if response.status == 200:
            try:
                self.ingest(response.json())
            except Exception:
                # Some in-flight responses become unavailable when the browser closes.
                pass

    def read_visible(self, page):
        records = page.evaluate(r"""code => {
            const rows = [];
            for (const a of document.querySelectorAll('a[href]')) {
                let u;
                try { u = new URL(a.getAttribute('href'), 'https://www.instagram.com'); }
                catch { continue; }
                if (!['instagram.com', 'www.instagram.com'].includes(u.hostname)) continue;
                const m = u.pathname.match(/\/(?:p|reel)\/([^/]+)\/c\/(\d+)(?:\/r\/(\d+))?(?:\/|$)/);
                if (!m || m[1] !== code) continue;
                const li = a.closest('li');
                if (!li) continue;
                const text = [...li.querySelectorAll('span[dir="auto"]')]
                    .filter(s => s.closest('li') === li && !s.closest('a, button, h3, [role="button"]')
                        && !s.querySelector('span[dir="auto"]'))
                    .map(s => s.textContent.trim()).filter(Boolean).join(' ');
                if (text) rows.push({id:m[3] || m[2], text});
            }
            return rows;
        }""", self.code)
        for record in records:
            if record["id"] not in self.rows:
                self.add(record)

    def save(self, reason):
        data = {"post": self.url, "status": reason, "complete": False, "rows": list(self.rows.values())}
        temporary = OUTPUT.with_suffix(".tmp")
        temporary.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
        temporary.replace(OUTPUT)


def advance(page):
    for button in page.get_by_role("button", name=MORE).all()[:20]:
        try:
            if button.is_visible():
                button.click(timeout=1500)
                page.wait_for_timeout(1200)
        except Exception:
            continue
    page.evaluate("""() => {
        for (const e of document.querySelectorAll('main, main *, article, article *, [role="dialog"], [role="dialog"] *')) {
            if (e.clientHeight > 100 && e.scrollHeight > e.clientHeight + 20
                && ['auto','scroll'].includes(getComputedStyle(e).overflowY)) {
                e.scrollTop += Math.max(300, e.clientHeight * .8);
            }
        }
        window.scrollBy(0, window.innerHeight * .8);
    }""")


def collect(url, minutes, cdp=False):
    from playwright.sync_api import sync_playwright
    collector = Collector(url)
    reason = "Collection interrupted."
    collector.save("Starting browser; no comments collected yet.")
    try:
        with sync_playwright() as playwright:
            if cdp:
                browser = playwright.chromium.connect_over_cdp("http://127.0.0.1:9222")
                context = browser.contexts[0]
            else:
                browser = playwright.chromium.launch(headless=False)
                context = browser.new_context(locale="en-US")
            page = context.new_page()
            page.on("response", collector.on_response)
            page.goto(collector.url, wait_until="domcontentloaded", timeout=60000)
            if collector.blocked:
                raise RuntimeError(collector.blocked)
            print("Log in manually in the browser if needed and open the comments. Use Instagram in English.")
            input("When ready, return to THIS TERMINAL and press Enter: ")
            page.goto(collector.url, wait_until="domcontentloaded", timeout=60000)
            start, idle, last_count = time.monotonic(), 0, len(collector.rows)
            while time.monotonic() - start < minutes * 60:
                page.wait_for_timeout(3000)
                if collector.blocked:
                    reason = collector.blocked
                    break
                if any(part in page.url for part in ("/accounts/login", "/challenge/", "/checkpoint/", "/auth_platform/")):
                    reason = "Instagram requires login or account verification."
                    break
                collector.read_visible(page)
                advance(page)
                page.wait_for_timeout(2000)
                collector.read_visible(page)
                idle = idle + 1 if len(collector.rows) == last_count else 0
                last_count = len(collector.rows)
                print(f"Collected and analyzed {len(collector.rows)} unique comments/replies.")
                collector.save("Collecting; this is a partial checkpoint.")
                if idle >= 10:
                    reason = "No new comments detected for 10 attempts; completeness unverified."
                    break
            else:
                reason = f"Stopped at the {minutes:g}-minute collection limit."
            if not cdp:
                browser.close()
    except KeyboardInterrupt:
        reason = "Stopped by you; collected comments have been retained."
    except Exception as exc:
        reason = collector.blocked or f"Browser error ({type(exc).__name__}); retained any collected comments."
        print(reason)
    finally:
        collector.save(reason)
        print(f"{reason}\nSaved {len(collector.rows)} comments to {OUTPUT.name}.")
        print("This does not establish that every comment on Instagram was collected.")


def dashboard():
    import streamlit as st
    st.set_page_config(page_title="Messi · Browser comment analysis", page_icon="⚽", layout="wide")
    st.title("⚽ Messi comment sentiment")
    st.write("Results collected with Playwright and analyzed with VADER.")
    st.caption("English model: Spanish, sarcasm, and football slang may be misclassified.")
    st.button("Refresh saved results")
    if not OUTPUT.exists():
        st.info("First run: python messi_playwright.py --collect")
        return
    data = json.loads(OUTPUT.read_text(encoding="utf-8"))
    st.write(f"Post: {data['post']}")
    st.warning(data["status"] + " All-comments coverage is not verified.")
    rows = data["rows"]
    if not rows:
        st.info("No comments collected. Check the collector terminal and browser.")
        return
    counts = {label: sum(row["Sentiment"] == label for row in rows) for label in ("Positive", "Negative", "Neutral")}
    st.metric("Comments and replies analyzed", len(rows))
    for column, (label, count) in zip(st.columns(3), counts.items()):
        column.metric(label, count)
        column.caption(f"{count / len(rows):.1%} of collected comments")
    st.bar_chart([{"Sentiment": label, "Count": count} for label, count in counts.items()], x="Sentiment", y="Count")
    st.dataframe(rows, hide_index=True)
    output = io.StringIO()
    writer = csv.DictWriter(output, fieldnames=["ID", "Comment", "Sentiment", "Score"])
    writer.writeheader()
    for row in rows:
        safe = dict(row)
        if safe["Comment"].lstrip().startswith(("=", "+", "-", "@")):
            safe["Comment"] = "'" + safe["Comment"]
        writer.writerow(safe)
    st.download_button("Download analyzed comments", output.getvalue(), "messi_comments.csv", "text/csv")


if __name__ == "__main__":
    if "--collect" in sys.argv:
        parser = argparse.ArgumentParser()
        parser.add_argument("--collect", action="store_true")
        parser.add_argument("--url", default=DEFAULT_URL)
        parser.add_argument("--minutes", type=float, default=30)
        parser.add_argument("--cdp", action="store_true", help="Connect to a dedicated Chrome session on localhost:9222.")
        args = parser.parse_args()
        if not 0 < args.minutes <= 1440:
            parser.error("--minutes must be greater than 0 and at most 1440")
        collect(args.url, args.minutes, args.cdp)
    else:
        dashboard()
