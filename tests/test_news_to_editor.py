"""tpf/news_to_editor.py tests: story slimming, token reading, upload payload, dry run, exit codes. Run from the repo root:
python -m unittest discover -s tests -v   (rendering tests need Playwright Chromium and editor fabric; they skip otherwise)
"""
import base64
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

import tpf.editor_render as er  # noqa: E402
import tpf.news_to_editor as n2e  # noqa: E402


def chromium_ok():
    try:
        from playwright.sync_api import sync_playwright
        from render import launch_chromium
        with sync_playwright() as pw:
            launch_chromium(pw).close()
        return True
    except Exception:
        return False


needs_render = unittest.skipUnless(chromium_ok() and er._fabric_path() is not None,
                                   "needs Playwright Chromium and editor fabric")

JPEG = b"\xff\xd8\xff\xe0fake-jpeg-bytes\xff\xd9"


class FakeResponse:
    def __init__(self, payload):
        self.payload = payload

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False

    def read(self):
        return json.dumps(self.payload).encode("utf-8")


class SlimStory(unittest.TestCase):
    def test_base64_and_local_photo_are_dropped(self):
        story = {"headline": "H", "summary": "S", "image": "data:image/jpeg;base64,AAAA", "photo": "/tmp/p.jpg",
                 "credit": "AP", "key_points": ["a", "b"], "blob": "x" * 5000}
        out = n2e.slim_story(story)
        self.assertEqual(out, {"headline": "H", "summary": "S", "credit": "AP", "key_points": ["a", "b"]})

    def test_photo_url_is_kept_as_image_url(self):
        out = n2e.slim_story({"headline": "H", "image": "https://example.com/p.jpg"})
        self.assertEqual(out, {"headline": "H", "image_url": "https://example.com/p.jpg"})

    def test_input_is_not_mutated(self):
        story = {"headline": "H", "image": "data:image/jpeg;base64,AAAA"}
        n2e.slim_story(story)
        self.assertIn("image", story)


class Token(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dev = Path(self.tmp.name) / ".dev.vars"
        self.dev.write_text('EDITOR_PASSWORD=pw\nAPI_TOKEN="secret-token-123"\nPEXELS_API_KEY=\n', encoding="utf-8")
        self.env = mock.patch.dict(os.environ, {}, clear=False)
        self.env.start()
        os.environ.pop("TPF_EDITOR_TOKEN", None)

    def tearDown(self):
        self.env.stop()
        self.tmp.cleanup()

    def test_reads_api_token_from_dev_vars(self):
        self.assertEqual(n2e.api_token(self.dev), "secret-token-123")

    def test_env_token_wins(self):
        os.environ["TPF_EDITOR_TOKEN"] = "from-env"
        self.assertEqual(n2e.api_token(self.dev), "from-env")

    def test_missing_token_raises(self):
        self.dev.write_text("EDITOR_PASSWORD=pw\n", encoding="utf-8")
        with self.assertRaises(RuntimeError):
            n2e.api_token(self.dev)
        with self.assertRaises(RuntimeError):
            n2e.api_token(Path(self.tmp.name) / "missing.vars")


class Upload(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.jpg = Path(self.tmp.name) / "01-tpf-cover.jpg"
        self.jpg.write_bytes(JPEG)

    def tearDown(self):
        self.tmp.cleanup()

    def test_payload_shape(self):
        story = n2e.slim_story({"headline": "H", "image": "data:image/jpeg;base64,AAAA", "source": "Dawn"})
        with mock.patch("urllib.request.urlopen", return_value=FakeResponse({"id": "p_abc", "url": "/posters/p_abc.jpg"})) as op:
            res = n2e.upload_poster("http://127.0.0.1:8790/", "tok", story, "tpf-cover", "TPF Cover", "editor", self.jpg)
        self.assertEqual(res["id"], "p_abc")
        req = op.call_args[0][0]
        self.assertEqual(req.full_url, "http://127.0.0.1:8790/api/posters")
        self.assertEqual(req.get_method(), "POST")
        self.assertEqual(req.get_header("Authorization"), "Bearer tok")
        body = json.loads(req.data.decode("utf-8"))
        self.assertEqual(set(body), {"story", "template_id", "template_name", "engine", "image"})
        self.assertEqual((body["template_id"], body["template_name"], body["engine"]), ("tpf-cover", "TPF Cover", "editor"))
        self.assertEqual(body["story"], {"headline": "H", "source": "Dawn"})
        prefix = "data:image/jpeg;base64,"
        self.assertTrue(body["image"].startswith(prefix))
        self.assertEqual(base64.b64decode(body["image"][len(prefix):]), JPEG)

    def test_http_error_is_raised_with_status(self):
        import urllib.error
        err = urllib.error.HTTPError("u", 401, "nope", {}, None)
        err.read = lambda: b'{"error":"Unauthorized"}'
        with mock.patch("urllib.request.urlopen", side_effect=err):
            with self.assertRaises(RuntimeError) as cm:
                n2e.upload_poster("http://x", "tok", {}, "t", "T", "editor", self.jpg)
        self.assertIn("HTTP 401", str(cm.exception))

    def test_oversize_image_is_refused_before_upload(self):
        big = Path(self.tmp.name) / "big.jpg"
        big.write_bytes(b"0" * (n2e.MAX_IMAGE_BYTES + 1))
        with mock.patch("urllib.request.urlopen") as op:
            with self.assertRaises(ValueError):
                n2e.upload_poster("http://x", "tok", {}, "t", "T", "editor", big)
        op.assert_not_called()


class Run(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.src = Path(self.tmp.name) / "stories.json"
        self.src.write_text(json.dumps([
            {"headline": "Pakistan budget vote delayed again", "kicker": "Politics", "summary": "Short summary.",
             "source": "Dawn", "date": "12 Nov 2026", "category": "politics"},
            {"headline": "Quote of the day headline", "quote": "We must act now.", "speaker": "Minister",
             "source": "Geo", "date": "12 Nov 2026"},
        ]), encoding="utf-8")
        self.patches = [mock.patch.dict(os.environ, {"TPF_EDITOR_TOKEN": "tok"}),
                        mock.patch.object(er, "load_templates", return_value=er.load_templates())]
        for p in self.patches:
            p.start()

    def tearDown(self):
        for p in self.patches:
            p.stop()
        self.tmp.cleanup()

    @needs_render
    def test_dry_run_renders_and_uploads_nothing(self):
        out = Path(self.tmp.name) / "out"
        with mock.patch("urllib.request.urlopen", side_effect=AssertionError("no upload in dry run")):
            rc = n2e.run(["--json", str(self.src), "--dry-run", "--out", str(out)])
        self.assertEqual(rc, 0)
        self.assertEqual(len(list((out / "render").glob("*.jpg"))), 2)

    @needs_render
    def test_upload_failure_exits_non_zero(self):
        out = Path(self.tmp.name) / "out"
        with mock.patch.object(n2e, "upload_poster", side_effect=RuntimeError("HTTP 500")):
            rc = n2e.run(["--json", str(self.src), "--out", str(out), "--limit", "1"])
        self.assertEqual(rc, 1)

    @needs_render
    def test_uploads_each_rendered_poster(self):
        out = Path(self.tmp.name) / "out"
        with mock.patch.object(n2e, "upload_poster", return_value={"id": "p_1"}) as up:
            rc = n2e.run(["--json", str(self.src), "--out", str(out)])
        self.assertEqual(rc, 0)
        self.assertEqual(up.call_count, 2)
        self.assertEqual({c[0][5] for c in up.call_args_list}, {"editor"})

    def test_unreachable_templates_exit_2(self):
        with mock.patch.object(er, "load_templates", side_effect=OSError("connection refused")):
            rc = n2e.run(["--json", str(self.src), "--out", str(Path(self.tmp.name) / "out")])
        self.assertEqual(rc, 2)

    def test_no_stories_exit_1(self):
        self.src.write_text("[]", encoding="utf-8")
        rc = n2e.run(["--json", str(self.src), "--out", str(Path(self.tmp.name) / "out")])
        self.assertEqual(rc, 1)


if __name__ == "__main__":
    unittest.main()
