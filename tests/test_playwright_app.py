import json
import shutil
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from playwright.sync_api import sync_playwright
from streamlit.testing.v1 import AppTest

from messi_playwright import Collector, DEFAULT_URL, advance, post_identity


class CollectorTests(unittest.TestCase):
    def setUp(self):
        self.collector = Collector(DEFAULT_URL)

    def test_scoped_requests(self):
        def response(url, data=None):
            return SimpleNamespace(url=url, request=SimpleNamespace(post_data=data))
        target = self.collector.media_id
        self.assertTrue(self.collector.relevant_request(response(f"https://www.instagram.com/api/v1/media/{target}/comments/")))
        self.assertFalse(self.collector.relevant_request(response("https://www.instagram.com/api/v1/media/999/comments/")))
        self.assertFalse(self.collector.relevant_request(response(f"https://evil.test/api/v1/media/{target}/comments/")))
        variables = json.dumps({"variables": json.dumps({"media_id": target})})
        self.assertTrue(self.collector.relevant_request(response("https://www.instagram.com/graphql/query", variables)))

    def test_replies_ids_and_exclusion_of_captions(self):
        data = {"comments": [{"pk": "1", "text": "Great!", "child_comments": [
            {"pk": "2", "text": "Great!"}]}], "caption": {"id": "3", "text": "Caption"}}
        self.collector.ingest(data)
        self.collector.ingest(data)
        self.assertEqual(set(self.collector.rows), {"1", "2"})

    def test_graphql_edges(self):
        self.collector.ingest({"data": {"xdt_api__v1__media__media_id__comments__connection": {
            "edges": [{"node": {"pk": "7", "text": "Awful, I hate it!"}}]}}})
        self.assertEqual(self.collector.rows["7"]["Sentiment"], "Negative")

    def test_no_five_thousand_cap(self):
        for number in range(5001):
            self.collector.add({"id": str(number), "text": "Nice"})
        self.assertEqual(len(self.collector.rows), 5001)

    def test_stop_on_restricted_response(self):
        response = SimpleNamespace(url=f"https://www.instagram.com/api/v1/media/{self.collector.media_id}/comments/",
                                   status=429, request=SimpleNamespace(post_data=None))
        self.collector.on_response(response)
        self.assertIn("429", self.collector.blocked)
        self.collector.on_response(SimpleNamespace(url=DEFAULT_URL, status=403))
        self.assertIn("403", self.collector.blocked)

    def test_url_validation(self):
        for url in ("https://evil.test/p/abc/", "https://instagram.com.evil.test/p/abc/", "http://instagram.com/p/abc/"):
            with self.assertRaises(ValueError):
                post_identity(url)

    def test_checkpoint_and_dashboard(self):
        self.collector.add({"id": "1", "text": "I love it!"})
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "results.json"
            with patch("messi_playwright.OUTPUT", path):
                self.collector.save("Stopped at time limit.")
                self.assertFalse(json.loads(path.read_text())["complete"])
                app = AppTest.from_string("from messi_playwright import dashboard\ndashboard()").run(timeout=30)
                self.assertFalse(app.exception)
                self.assertEqual([metric.value for metric in app.metric], ["1", "1", "0", "0"])
                self.assertIn("not verified", app.warning[0].value)


class BrowserTests(unittest.TestCase):
    def test_browser_expands_reply_and_excludes_caption(self):
        collector = Collector(DEFAULT_URL)
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(headless=True, executable_path=shutil.which("chromium"))
            page = browser.new_page()
            page.set_content('''<main><ul>
                <li><span dir="auto">A caption</span></li>
                <li><h3><a href="/user/">Person</a></h3><span dir="auto">Amazing!</span>
                  <a href="https://www.instagram.com/p/DctWzhYxElg/c/123/">2d</a></li>
                </ul><button onclick="document.querySelector('ul').insertAdjacentHTML('beforeend',
                  '&lt;li&gt;&lt;span dir=auto&gt;Horrible&lt;/span&gt;&lt;a href=https://www.instagram.com/p/DctWzhYxElg/c/456/&gt;1d&lt;/a&gt;&lt;/li&gt;');this.remove();">
                  View replies (1)</button></main>''')
            collector.read_visible(page)
            self.assertEqual(set(collector.rows), {"123"})
            advance(page)
            collector.read_visible(page)
            self.assertEqual(set(collector.rows), {"123", "456"})
            self.assertEqual(collector.rows["456"]["Sentiment"], "Negative")
            browser.close()


if __name__ == "__main__":
    unittest.main()
