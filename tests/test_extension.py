import csv
import io
import json
import shutil
import tempfile
import unittest
import zipfile
from pathlib import Path

from playwright.sync_api import sync_playwright
from streamlit.testing.v1 import AppTest

from analyze_export import analyze, combine_exports, export_results, read_export
from build_toolkit import FILES

ROOT = Path(__file__).resolve().parents[1]
POST = "https://www.instagram.com/p/DctWzhYxElg/"
SCRIPT = (ROOT / "chrome-extension/collector.js").read_text()
MOCK_CHROME = """window.saved = {}; window.chrome = {
  storage: {local: {
    get: async key => ({[key]: window.saved[key]}),
    set: async values => Object.assign(window.saved, values),
    remove: async key => {delete window.saved[key];}
  }}, runtime: {onMessage: {addListener: callback => {window.receiver = callback;}}}
};"""


def comment(identifier, text, tag="li"):
    return f'<{tag}><h3><a href="/person/">Person</a></h3><span dir="auto">{text}</span><a href="/p/DctWzhYxElg/c/{identifier}/"><time>2d</time></a><button>Reply</button></{tag}>'


class ExtensionBrowserTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.playwright = sync_playwright().start()
        cls.browser = cls.playwright.chromium.launch(headless=True, executable_path=shutil.which("chromium"))

    @classmethod
    def tearDownClass(cls):
        cls.browser.close()
        cls.playwright.stop()

    def setUp(self):
        self.context = self.browser.new_context(accept_downloads=True)
        self.page = self.context.new_page()

    def tearDown(self):
        self.context.close()

    def open_fixture(self, html):
        self.page.route("https://www.instagram.com/**", lambda route: route.fulfill(
            body=f'<!doctype html><meta charset="utf-8"><main><article><ul>{html}</ul></article></main>',
            content_type="text/html; charset=utf-8"))
        self.page.goto(POST)
        self.page.evaluate(MOCK_CHROME)
        self.page.evaluate(SCRIPT)
        self.command("initialize", tabId=17)

    def command(self, kind, **options):
        return self.page.evaluate("message => window.__messiCommentCollector.command(message)", {"type": kind, **options})

    def rows(self):
        return list(csv.DictReader(io.StringIO(self.page.evaluate("window.__messiCommentCollector.csvText()").lstrip("\ufeff"))))

    def test_only_comment_rows_and_distinct_ids(self):
        html = '<li><span dir="auto">Caption must not appear</span></li>'
        html += comment(1, "Amazing!") + comment(2, "Amazing!") + comment(1, "Amazing!")
        html += comment(3, "Hidden").replace('<li>', '<li style="display:none">', 1)
        self.open_fixture(html)
        self.assertEqual(self.command("start")["state"]["count"], 2)
        self.assertEqual([row["comment"] for row in self.rows()], ["Amazing!", "Amazing!"])

    def test_modern_div_and_nested_replies(self):
        parent = comment(1, "Parent", "div")
        nested = '<li><span dir="auto">Outer</span><a href="/p/DctWzhYxElg/c/2/">1d</a><ul>' + comment(3, "Reply").replace('/c/3/', '/c/2/r/3/') + '</ul></li>'
        self.open_fixture(parent + nested)
        self.command("start")
        self.assertEqual({row["comment"] for row in self.rows()}, {"Parent", "Outer", "Reply"})

    def test_dynamic_comments_and_pause(self):
        self.open_fixture(comment(1, "First"))
        self.command("start")
        self.page.evaluate("html => document.querySelector('ul').insertAdjacentHTML('beforeend', html)", comment(2, "Second"))
        self.page.wait_for_function("() => window.__messiCommentCollector.state.count === 2")
        self.command("pause")
        self.page.evaluate("html => document.querySelector('ul').insertAdjacentHTML('beforeend', html)", comment(3, "After pause"))
        self.assertEqual(self.command("status")["state"]["count"], 2)

    def test_automatic_expansion_does_not_click_like(self):
        html = comment(1, "Original") + '<button id="more">View replies (1)</button><button onclick="window.liked=true">Like</button>'
        self.open_fixture(html)
        self.page.evaluate("document.querySelector('ul').style.cssText = 'height:200px;overflow-y:auto'")
        self.page.evaluate("html => document.querySelector('#more').onclick = event => {document.querySelector('ul').insertAdjacentHTML('beforeend', html); event.target.remove();}", comment(2, "New reply"))
        self.command("start", auto=True)
        self.page.wait_for_function("() => window.__messiCommentCollector.state.count === 2")
        self.assertFalse(self.page.evaluate("Boolean(window.liked)"))
        self.command("pause")

    def test_scroll_only_comment_panel_not_document_or_other_panels(self):
        self.open_fixture("".join(comment(index, "Loaded comment") for index in range(30)))
        self.page.evaluate("""() => {
            document.querySelector('ul').style.cssText = 'height:240px;overflow-y:auto';
            document.querySelector('article').insertAdjacentHTML('afterend',
              '<div id="other" style="height:180px;overflow:auto"><div style="height:1500px">Other posts</div><button onclick="window.wrongClick=true">View more comments</button></div>');
            document.body.style.minHeight = '4000px';
            window.scrollTo(0, 50);
        }""")
        self.command("start", auto=True)
        self.assertGreater(self.page.locator("ul").evaluate("el=>el.scrollTop"), 0)
        self.assertEqual(self.page.evaluate("window.scrollY"), 50)
        self.assertEqual(self.page.locator("#other").evaluate("el=>el.scrollTop"), 0)
        self.assertFalse(self.page.evaluate("Boolean(window.wrongClick)"))

    def test_no_panel_pauses_without_scrolling_page(self):
        self.open_fixture(comment(1, "Loaded"))
        self.page.evaluate("document.body.style.minHeight = '4000px'")
        state = self.command("start", auto=True)["state"]
        self.assertFalse(state["running"])
        self.assertIn("scroll panel", state["status"])
        self.assertEqual(self.page.evaluate("window.scrollY"), 0)

    def test_username_post_path_and_image_comments(self):
        media = '<img width="200" height="200" src="https://www.instagram.com/image.jpg" alt="Cristiano Ronaldo GIF">'
        avatar = '<img width="100" height="100" src="https://www.instagram.com/avatar.jpg" alt="Person profile picture">'
        self.open_fixture(comment(1, media + avatar).replace('/p/Dct', '/leomessi/p/Dct'))
        self.page.evaluate("history.replaceState({}, '', '/leomessi/p/DctWzhYxElg/?hl=en')")
        self.page.evaluate("delete globalThis.__messiCommentCollector")
        self.page.evaluate(SCRIPT)
        self.command("initialize", tabId=17)
        self.assertEqual(self.command("start")["state"]["count"], 1)
        rows = self.rows()
        self.assertEqual(rows[0]["comment"], "")
        self.assertEqual(len(json.loads(rows[0]["media"])), 1)
        self.assertEqual(analyze(read_export(self.page.evaluate("window.__messiCommentCollector.csvText()").encode()))[0]["Sentiment"], "Negative")
        self.page.locator('img').first.evaluate("el => el.alt = 'Unknown GIF'")
        self.page.wait_for_function("() => window.__messiCommentCollector.csvText().includes('Unknown GIF')")

    def test_restore_clear_and_csv_download(self):
        self.open_fixture(comment(1, '=SUM(1,2) &amp; "Messi" ⚽'))
        self.command("start")
        self.command("pause")
        saved = self.page.evaluate("window.saved")
        self.page.reload()
        self.page.evaluate(MOCK_CHROME)
        self.page.evaluate("data => window.saved = data", saved)
        self.page.evaluate(SCRIPT)
        self.assertEqual(self.command("initialize", tabId=17)["state"]["count"], 1)
        with self.page.expect_download() as download:
            self.command("export")
        records = read_export(Path(download.value.path()).read_bytes())
        self.assertEqual(records[0]["Comment"], '=SUM(1,2) & "Messi" ⚽')
        self.command("clear")
        self.assertEqual(self.command("status")["state"]["count"], 0)
        self.assertEqual(self.page.evaluate("Object.keys(window.saved).length"), 0)

    def test_navigation_stops_and_excludes_other_post(self):
        self.open_fixture(comment(1, "This post") + comment(2, "Other post").replace("DctWzhYxElg", "OtherPost"))
        self.assertEqual(self.command("start")["state"]["count"], 1)
        self.page.evaluate("history.pushState({}, '', '/p/OtherPost/')")
        self.page.wait_for_function("() => !window.__messiCommentCollector.state.running")
        self.assertIn("navigated", self.command("status")["state"]["status"])

    def test_extension_installation_when_browser_allows_it(self):
        with tempfile.TemporaryDirectory() as directory:
            context = self.playwright.chromium.launch_persistent_context(
                directory, headless=True,
                executable_path="/usr/lib/chromium/chromium" if Path("/usr/lib/chromium/chromium").exists() else shutil.which("chromium"),
                ignore_default_args=["--disable-extensions"], args=["--enable-unsafe-extension-debugging"],
            )
            try:
                session = context.browser.new_browser_cdp_session()
                try:
                    extension_id = session.send("Extensions.loadUnpacked", {"path": str(ROOT / "chrome-extension")})["id"]
                except Exception as exc:
                    if "disabled by the administrator" in str(exc) or "Method not available" in str(exc):
                        self.skipTest("This browser does not permit unpacked extension installation through the test runner.")
                    raise
                page = context.new_page()
                page.goto(f"chrome-extension://{extension_id}/popup.html")
                self.assertEqual(page.title(), "Instagram Comment Collector")
                page.locator("#error").filter(has_text="Open the post directly").wait_for()
                self.assertTrue(page.locator("#start").is_disabled())
            finally:
                context.close()

    def test_popup_controls_with_browser_api_fixture(self):
        self.page.route("https://extension.test/**", lambda route: route.fulfill(
            path=str(ROOT / "chrome-extension" / route.request.url.rsplit('/', 1)[-1])))
        self.page.add_init_script('''window.state = {count:2, running:false, status:'Ready', post:'https://www.instagram.com/p/DctWzhYxElg/', storageError:''};
            window.chrome = {
              tabs: {query:async()=>[{id:17,url:state.post}], sendMessage:async(id,message)=>{
                window.lastMessage = message;
                if(message.type==='start') state.running=true;
                if(message.type==='pause') state.running=false;
                if(message.type==='export') window.exported=true;
                return {ok:true,state};
              }}, scripting:{executeScript:async()=>{window.injected=true;}}
            };''')
        self.page.goto("https://extension.test/popup.html")
        self.page.wait_for_function("() => !document.querySelector('#start').disabled")
        self.assertTrue(self.page.evaluate("window.injected"))
        self.page.locator("#auto").check()
        self.page.locator("#start").click()
        self.assertTrue(self.page.evaluate("window.state.running"))
        self.assertTrue(self.page.evaluate("window.lastMessage.auto"))
        self.page.locator("#pause").click()
        self.assertFalse(self.page.evaluate("window.state.running"))
        self.page.locator("#export").click()
        self.assertTrue(self.page.evaluate("window.exported"))


class AnalyzerTests(unittest.TestCase):
    def test_image_rules_and_manual_review(self):
        output = io.StringIO()
        writer = csv.DictWriter(output, fieldnames=["comment_id", "comment", "media"])
        writer.writeheader()
        for index, description in enumerate(["Ronaldo GIF", "FIFA boy", "FIFA president", "Animated GIF"]):
            writer.writerow({"comment_id": f"ig:{index}", "comment": "", "media": json.dumps([{"description": description, "url": "https://example.test/image.gif"}])})
        records = read_export(output.getvalue().encode())
        self.assertEqual([row["Sentiment"] for row in analyze(records)], ["Negative", "Negative", "Negative", "Needs review"])
        records[-1]["Image label"] = "FIFA president"
        self.assertEqual(analyze(records)[-1]["Sentiment"], "Negative")
        records[-1]["Image label"] = "Other"
        records[-1]["Manual sentiment"] = "Positive"
        self.assertEqual(analyze(records)[-1]["Sentiment"], "Positive")
        self.assertIsNone(analyze(records)[-1]["Score"])
        self.assertEqual(analyze(read_export(b"comment\nFIFA boy\n"))[0]["Sentiment"], "Negative")

    def test_image_review_dashboard_applies_label(self):
        record = {"Comment ID": "ig:1", "Comment": "", "Post": POST, "Has media": True,
                  "Image description": "GIF", "Image URLs": "https://example.test/gif", "Image label": "Unreviewed"}
        app = AppTest.from_file(str(ROOT / "analyze_export.py"))
        app.session_state["extension_results"] = {"rows": analyze([record]), "duplicates": 0}
        app.run(timeout=30)
        self.assertFalse(app.exception)
        self.assertEqual([metric.value for metric in app.metric], ["1", "0", "0", "0"])
        # AppTest has no editor API; drive its widget state as the browser would.
        editor_id = app.dataframe[0].proto.id
        app.session_state[editor_id] = {"edited_rows": {"0": {"Image label": "Ronaldo"}}, "added_rows": [], "deleted_rows": []}
        app.button[1].click().run()
        self.assertFalse(app.exception)
        self.assertEqual(app.session_state["extension_results"]["rows"][0]["Sentiment"], "Negative")

    def test_exports_merge_by_id_not_text(self):
        data = b'comment_id,comment,post_url\nig:1,Great!,https://example.test/p/1\nig:2,Great!,https://example.test/p/1\n'
        records, duplicates = combine_exports([data, data])
        self.assertEqual(len(records), 2)
        self.assertEqual(duplicates, 2)
        self.assertEqual([row["Sentiment"] for row in analyze(records)], ["Positive", "Positive"])

    def test_all_rows_over_old_limit_analyzed(self):
        data = ('comment_id,comment\n' + ''.join(f'ig:{index},Great!\n' for index in range(5001))).encode()
        self.assertEqual(len(analyze(read_export(data))), 5001)

    def test_invalid_empty_and_unicode_csv(self):
        for data in (b'wrong\nvalue', b'comment\n', b'\xff'):
            with self.assertRaises(ValueError):
                read_export(data)
        self.assertEqual(read_export('comment\n"Gracias, Messi! ⚽"\n'.encode())[0]["Comment"], "Gracias, Messi! ⚽")

    def test_scores_and_safe_export(self):
        rows = analyze(read_export(b'comment\nI love this!\nThis is horrible.\nThe match is on Tuesday.\n=1+1\n'))
        self.assertEqual([row["Sentiment"] for row in rows[:3]], ["Positive", "Negative", "Neutral"])
        self.assertEqual(list(csv.DictReader(io.StringIO(export_results(rows))))[-1]["Comment"], "'=1+1")

    def test_dashboard_results_and_empty_submission(self):
        rows = analyze(read_export(b'comment\nI love this!\nThis is horrible.\nThe match is on Tuesday.\n'))
        app = AppTest.from_file(str(ROOT / "analyze_export.py"))
        app.session_state["extension_results"] = {"rows": rows, "duplicates": 0}
        app.run(timeout=30)
        self.assertFalse(app.exception)
        self.assertEqual([metric.value for metric in app.metric], ["3", "1", "1", "1"])
        app.multiselect[0].set_value(["Positive"]).run()
        self.assertEqual(len(app.dataframe[0].value), 1)
        app.button[0].click().run()
        self.assertTrue(app.error)
        self.assertEqual(len(app.metric), 0)

    def test_committed_toolkit_matches_sources(self):
        with zipfile.ZipFile(ROOT / "messi-comment-toolkit.zip") as archive:
            self.assertIsNone(archive.testzip())
            self.assertEqual(len(archive.namelist()), len(FILES))
            for name in FILES:
                expected = (ROOT / name).read_bytes()
                if name.endswith(".cmd"):
                    expected = expected.replace(b"\r\n", b"\n").replace(b"\n", b"\r\n")
                self.assertEqual(archive.read("messi-comment-toolkit/" + name), expected)


if __name__ == "__main__":
    unittest.main()
