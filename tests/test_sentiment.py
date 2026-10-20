import csv
import io
import json
import unittest
from pathlib import Path
from unittest.mock import MagicMock, patch

import requests
from streamlit.testing.v1 import AppTest

from sentiment import (
    CommentAccessError, DEFAULT_URL, analyze_comments, clean_comments,
    extract_comments, fetch_comments, normalize_post_url, read_upload,
    results_csv, sentiment_label,
)

APP = str(Path(__file__).resolve().parents[1] / "app.py")


def embedded(data):
    return '<script type="application/json">' + json.dumps(data) + '</script>'


class SentimentTests(unittest.TestCase):
    def test_all_three_sentiments(self):
        rows = analyze_comments(["I love this! Amazing!", "This is horrible, I hate it.", "The match is on Tuesday."])
        self.assertEqual([row["Sentiment"] for row in rows], ["Positive", "Negative", "Neutral"])

    def test_thresholds(self):
        for score, expected in ((.05, "Positive"), (-.05, "Negative"), (.0499, "Neutral"), (-.0499, "Neutral")):
            self.assertEqual(sentiment_label(score), expected)

    def test_negation_changes_sentiment(self):
        self.assertEqual([row["Sentiment"] for row in analyze_comments(["This is good", "This is not good"])],
                         ["Positive", "Negative"])

    def test_empty_and_oversized_inputs(self):
        for comments in ([" ", ""], ["x"] * 5001, ["x" * 5001]):
            with self.assertRaises(ValueError):
                clean_comments(comments)

    def test_duplicate_user_comments_retained(self):
        self.assertEqual(clean_comments([" Nice ", "Nice", ""]), ["Nice", "Nice"])

    def test_url_normalization_and_host_validation(self):
        self.assertEqual(normalize_post_url(DEFAULT_URL + "?utm_source=test"), DEFAULT_URL)
        for url in ("http://instagram.com/p/abc", "https://instagram.com.evil.test/p/abc/",
                    "https://user:pass@instagram.com/p/abc/", "https://instagram.com:9000/p/abc/",
                    "https://instagram.com/accounts/login/", "https://127.0.0.1/p/abc/"):
            with self.assertRaises(ValueError):
                normalize_post_url(url)

    def test_comment_extraction_and_deduplication(self):
        data = {"edge_media_to_parent_comment": {"edges": [
            {"node": {"id": "1", "text": "Amazing!"}}, {"node": {"id": "2", "text": "Amazing!"}}
        ]}, "edge_media_to_caption": {"edges": [{"node": {"text": "Caption"}}]}}
        self.assertEqual(extract_comments(embedded(data) * 2), ["Amazing!", "Amazing!"])

    def test_jsonld_comments(self):
        data = {"@type": "SocialMediaPosting", "articleBody": "Caption",
                "comment": [{"@type": "Comment", "text": "Nice goal!"}]}
        self.assertEqual(extract_comments(embedded(data)), ["Nice goal!"])

    def test_page_text_and_caption_are_not_comments(self):
        html = '<meta property="og:description" content="Caption"><p>Log in</p><script>broken</script>'
        self.assertEqual(extract_comments(html + embedded({"description": "Caption", "text": "Not a comment"})), [])

    def test_legacy_shared_data(self):
        html = '<script>window._sharedData = ' + json.dumps({"comment": {"text": "Great"}}) + ';</script>'
        self.assertEqual(extract_comments(html), ["Great"])

    @patch("sentiment.requests.get")
    def test_fetch_success(self, get):
        response = MagicMock()
        response.status_code = 200
        response.iter_content.return_value = [embedded({"comment": {"text": "Great!"}}).encode()]
        get.return_value.__enter__.return_value = response
        self.assertEqual(fetch_comments(DEFAULT_URL), ["Great!"])
        self.assertFalse(get.call_args.kwargs["allow_redirects"])

    @patch("sentiment.requests.get")
    def test_fetch_blocked_and_empty(self, get):
        response = MagicMock()
        get.return_value.__enter__.return_value = response
        for status in (302, 403, 429):
            response.status_code = status
            with self.assertRaisesRegex(CommentAccessError, str(status)):
                fetch_comments(DEFAULT_URL)
        response.status_code = 200
        response.iter_content.return_value = [b"<html>Log in</html>"]
        with self.assertRaisesRegex(CommentAccessError, "No public comments"):
            fetch_comments(DEFAULT_URL)

    @patch("sentiment.requests.get", side_effect=requests.Timeout)
    def test_network_failure_is_actionable(self, get):
        with self.assertRaisesRegex(CommentAccessError, "Paste comments"):
            fetch_comments(DEFAULT_URL)

    def test_upload_formats(self):
        self.assertEqual(read_upload(b'comment\n"Great, Messi!"\n"Line one\nline two"\n', "comments.csv"),
                         ["Great, Messi!", "Line one\nline two"])
        self.assertEqual(read_upload(b'\xef\xbb\xbfGreat\n\nNice\n', "comments.txt"), ["Great", "Nice"])

    def test_upload_errors(self):
        for data, name in [(b"wrong\nheader", "c.csv"), (b"\xff", "c.txt"), (b"", "c.txt"),
                           (b"x" * (2 * 1024 * 1024 + 1), "c.txt")]:
            with self.assertRaises(ValueError):
                read_upload(data, name)

    def test_csv_export_escapes_formulas(self):
        rows = list(csv.DictReader(io.StringIO(results_csv(analyze_comments(["=1+1", "Great, thanks!"])))))
        self.assertEqual(rows[0]["Comment"], "'=1+1")
        self.assertEqual(rows[1]["Comment"], "Great, thanks!")


class InterfaceTests(unittest.TestCase):
    def test_paste_filter_and_empty_submission(self):
        app = AppTest.from_file(APP).run(timeout=30)
        self.assertFalse(app.exception)
        app.radio[0].set_value("Paste comments").run()
        app.text_area[0].set_value("I love this!\nThis is horrible.\nThe match is on Tuesday.")
        app.button[0].click().run(timeout=30)
        self.assertFalse(app.exception)
        self.assertEqual([item.value for item in app.metric], ["3", "1", "1", "1"])
        app.multiselect[0].set_value(["Positive"]).run()
        self.assertEqual(len(app.dataframe[0].value), 1)
        app.text_area[0].set_value("")
        app.button[0].click().run()
        self.assertTrue(app.error)
        self.assertEqual(len(app.metric), 0)

    @patch("sentiment.fetch_comments", side_effect=CommentAccessError("Access blocked; paste comments."))
    def test_fetch_failure_in_interface(self, fetch):
        app = AppTest.from_file(APP).run(timeout=30)
        app.button[0].click().run()
        self.assertFalse(app.exception)
        self.assertIn("Access blocked", app.error[0].value)
        self.assertEqual(len(app.metric), 0)


if __name__ == "__main__":
    unittest.main()
