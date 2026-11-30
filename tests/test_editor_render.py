"""Editor template renderer tests (tpf/editor_render.py, tpf/renderer.py). Run:  python -m unittest discover -s tests -v

Rendering tests need Playwright's Chromium and editor/node_modules/fabric; they are skipped when either is missing.
"""
import json
import sys
import tempfile
import unittest
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from PIL import Image  # noqa: E402

import tpf.editor_render as er  # noqa: E402
from tpf.renderer import render as adapter_render  # noqa: E402

PHOTO = ROOT / "work" / "photos" / "p1-a.jpg"
SEEDS = er.load_templates()
BY_ID = {t["id"]: t for t in SEEDS}


def story(**kw):
    base = {"headline": "PM Shehbaz calls for grant-based climate finance for vulnerable countries",
            "highlight": "grant-based climate finance", "kicker": "Climate COP31",
            "summary": "Speaking in Antalya, the prime minister said climate-vulnerable nations need timely support.",
            "key_points": ["First point.", "Second point, a little longer to test wrapping.", "Third point."],
            "source": "Dawn", "credit": "AP", "date": "12 Nov 2026", "category": "climate environment"}
    base.update(kw)
    return base


def chromium_ok():
    try:
        from playwright.sync_api import sync_playwright
        from render import launch_chromium
        with sync_playwright() as pw:
            launch_chromium(pw).close()
        return True
    except Exception:
        return False


CHROMIUM = chromium_ok()
FABRIC = er._fabric_path() is not None
needs_render = unittest.skipUnless(CHROMIUM and FABRIC, "needs Playwright Chromium and editor fabric (npm install in editor/)")


def fake(tid, *, needs_photo=False, use_for="any"):
    return {"id": tid, "name": tid, "meta": {"needs_photo": needs_photo, "use_for": use_for}, "json": {"objects": []}}


class Serving(unittest.TestCase):
    def test_unknown_paths_are_404(self):
        for p in ("/nope", "/api/export", "/shared/../../render.py", "/fonts/../../secret.woff2", "/assets/x.png"):
            self.assertEqual(er.serve(p)[0], 404, p)

    def test_render_page_and_shared_modules_are_served(self):
        status, ctype, body = er.serve("/render.html")
        self.assertEqual((status, ctype.split(";")[0]), (200, "text/html"))
        status, ctype, _ = er.serve("/shared/fill.js")
        self.assertEqual((status, ctype.split(";")[0]), (200, "text/javascript"))

    def test_fonts_css_and_files(self):
        status, ctype, body = er.serve("/fonts/fonts.css")
        css = body.decode()
        self.assertEqual(status, 200)
        self.assertIn('font-family: "Playfair Display"', css)
        self.assertIn('font-family: "DM Serif Display"', css)
        self.assertIn("font-display: block", css)
        self.assertIn("font-style: italic", css)
        self.assertEqual(er.serve("/fonts/Anton-400-normal.woff2")[:2], (200, "font/woff2"))

    def test_logos_served(self):
        self.assertEqual(er.serve("/assets/tpf-logo-white.png")[:2], (200, "image/png"))

    def test_family_names(self):
        for raw, want in [("PlayfairDisplay", "Playfair Display"), ("DMSerifDisplay", "DM Serif Display"),
                          ("SpaceGrotesk", "Space Grotesk"), ("ArchivoBlack", "Archivo Black"), ("Inter", "Inter")]:
            self.assertEqual(er.font_family(raw), want)


class Templates(unittest.TestCase):
    def test_seeds_are_fabric_canvases(self):
        self.assertEqual(len(SEEDS), 7)
        for t in SEEDS:
            js = t["json"]
            self.assertEqual((js["width"], js["height"]), (1080, 1350), t["id"])
            self.assertEqual(js["version"], "6.9.1")
            self.assertTrue(js["objects"], t["id"])
            self.assertLessEqual({o["type"] for o in js["objects"]}, {"Textbox", "Rect", "Image"}, t["id"])
            for o in js["objects"]:
                if o["type"] == "Textbox" and o.get("field"):
                    self.assertGreater(o.get("minFontSize", 0), 0, f"{t['id']} {o['name']} needs minFontSize")
                if o["type"] == "Image":
                    self.assertTrue(o["src"].startswith("/assets/"), t["id"])

    def test_seeds_json_matches_build_script(self):
        on_disk = json.loads(er.SEED_PATH.read_text(encoding="utf-8"))
        self.assertEqual([r["id"] for r in on_disk], [t["id"] for t in SEEDS])

    def test_default_source_is_the_seed_file(self):
        self.assertEqual(len(er.load_templates()), 7)

    def test_export_list_and_records_without_id(self):
        with tempfile.TemporaryDirectory() as d:
            p = Path(d) / "export.json"
            rec = {"name": "My Layout", "meta": json.dumps({"use_for": "any"}), "json": json.dumps({"objects": []})}
            p.write_text(json.dumps([rec]), encoding="utf-8")
            got = er.load_templates(str(p))
            self.assertEqual(got[0]["id"], "my-layout")
            self.assertEqual(got[0]["meta"]["use_for"], "any")


class Choose(unittest.TestCase):
    def setUp(self):
        self.tpls = SEEDS

    def pick(self, s, used=None):
        return er.choose_template(s, self.tpls, used).get("id")

    def test_quote_and_stat_get_their_own_design(self):
        self.assertEqual(self.pick(story(quote="We must act now.", speaker="PM")), "tpf-quote")
        self.assertEqual(self.pick(story(stat={"value": "48%", "label": "x"})), "tpf-stat")
        self.assertEqual(self.pick(story(stat_value="48%")), "tpf-stat")

    def test_breaking_with_photo(self):
        self.assertEqual(self.pick(story(image="x.jpg", breaking=True)), "tpf-breaking")

    def test_photo_rotates_over_photo_designs_only(self):
        used, seen = Counter(), set()
        for _ in range(6):
            t = self.pick(story(image="x.jpg"), used)
            used[t] += 1
            seen.add(t)
        self.assertEqual(seen, {"tpf-breaking", "tpf-cover", "tpf-light"})

    def test_no_photo_never_picks_photo_designs(self):
        used, seen = Counter(), set()
        for _ in range(6):
            t = self.pick(story(), used)
            used[t] += 1
            seen.add(t)
        self.assertEqual(seen, {"tpf-type", "tpf-light-text"})

    def test_explicit_template_is_honoured_when_it_fits(self):
        self.assertEqual(self.pick(story(image="x.jpg", template="tpf-cover")), "tpf-cover")
        self.assertEqual(self.pick(story(image="x.jpg", template="TPF Cover")), "tpf-cover")

    def test_explicit_template_that_does_not_fit_is_ignored(self):
        self.assertNotEqual(self.pick(story(template="tpf-breaking")), "tpf-breaking")
        self.assertNotEqual(self.pick(story(image="x.jpg", template="tpf-type")), "tpf-type")
        self.assertNotEqual(self.pick(story(template="tpf-quote")), "tpf-quote")

    def test_raises_when_nothing_fits(self):
        only_photo = [fake("p", needs_photo=True, use_for="any")]
        with self.assertRaises(er.EditorRenderError):
            er.choose_template(story(), only_photo)
        with self.assertRaises(er.EditorRenderError):
            er.choose_template(story(), [fake("q", use_for="quote")])


class AdapterFallback(unittest.TestCase):
    def test_editor_failure_falls_back_to_html(self):
        if not CHROMIUM:
            self.skipTest("needs Playwright Chromium")
        broken = {"id": "broken", "name": "broken", "meta": {"needs_photo": False, "use_for": "any"},
                  "json": {"version": "6.9.1", "width": 1080, "height": 1350, "background": "#050505",
                           "objects": [{"type": "Image", "src": "/uploads/missing.png", "left": 0, "top": 0}]}}
        posters = [story(template="tpf-type")]
        with tempfile.TemporaryDirectory() as d:
            got = adapter_render(posters, Path(d), ROOT / "work", engine="editor", templates=[broken])
            self.assertEqual(len(got), 1)
            self.assertEqual(got[0]["engine"], "html")
            self.assertTrue(Path(got[0]["file"]).exists())

    def test_unknown_engine_is_rejected(self):
        with self.assertRaises(ValueError):
            adapter_render([], ROOT, ROOT, engine="canva")


class Rendering(unittest.TestCase):
    """Every seed rendered with the stories it is meant for. Output is checked for size, headline and errors."""

    def assert_good(self, res, tid):
        self.assertNotIn("error", res, res.get("error"))
        self.assertEqual(res["engine"], "editor")
        self.assertEqual(res["template"], tid)
        self.assertIn("headline", res["regions"])
        with Image.open(res["file"]) as img:
            self.assertEqual(img.size, (1080, 1350))
            self.assertEqual(img.format, "JPEG")
        self.assertLess(Path(res["file"]).stat().st_size, 1_000_000)

    def run_seed(self, tid, stories):
        with tempfile.TemporaryDirectory() as d:
            got = er.render(stories, Path(d), ROOT / "work", templates=[BY_ID[tid]])
            for r in got:
                self.assert_good(r, tid)

    @needs_render
    def test_photo_seeds(self):
        if not PHOTO.exists():
            self.skipTest("sample photo missing (work/photos)")
        photo = str(PHOTO)
        self.run_seed("tpf-breaking", [story(image=photo, breaking=True), story(image=photo, headline="X " * 150)])
        self.run_seed("tpf-cover", [story(image=photo), story(image=photo, key_points=[])])
        self.run_seed("tpf-light", [story(image=photo), story(image=photo, credit="")])

    @needs_render
    def test_text_seeds(self):
        self.run_seed("tpf-type", [story(), story(headline="LONG " * 120, summary="")])
        self.run_seed("tpf-light-text", [story(), story(summary="", credit="", source="")])

    @needs_render
    def test_quote_and_stat_seeds(self):
        self.run_seed("tpf-quote", [story(quote="We cannot wait for the next disaster to act.", speaker="PM Shehbaz")])
        self.run_seed("tpf-stat", [story(stat={"value": "48%", "label": "of households affected"})])


class PillsAndSources(unittest.TestCase):
    @needs_render
    def test_kicker_pill_is_drawn_behind_the_text(self):
        # tpf-light-text: pill box at x=60..., y=170..218 (48 px tall); the text starts 22 px in, at x=82.
        with tempfile.TemporaryDirectory() as d:
            res = er.render([story()], Path(d), ROOT / "work", templates=[BY_ID["tpf-light-text"]])
            self.assertNotIn("error", res[0])
            with Image.open(res[0]["file"]) as im:
                im = im.convert("RGB")
                inside_pad = im.getpixel((64, 190))  # left padding of the pill, outside the glyphs
                above_text = im.getpixel((120, 176))  # top padding of the pill
                outside = im.getpixel((40, 190))  # left of the pill: paper background
                below = im.getpixel((64, 240))  # below the pill: paper background
        def is_red(c):
            return c[0] > 190 and c[1] < 90 and c[2] < 90
        self.assertTrue(is_red(inside_pad), inside_pad)
        self.assertTrue(is_red(above_text), above_text)
        self.assertFalse(is_red(outside), outside)
        self.assertFalse(is_red(below), below)

    @needs_render
    def test_serialize_never_saves_pills(self):
        from playwright.sync_api import sync_playwright
        from render import launch_chromium
        tpl = BY_ID["tpf-light-text"]["json"]
        with sync_playwright() as pw:
            browser = launch_chromium(pw)
            try:
                page = er._open_page(browser)
                got = page.evaluate("""async (tpl) => {
                    const fabric = await import('/vendor/fabric.mjs');
                    const fill = await import('/shared/fill.js');
                    const c = new fabric.StaticCanvas(document.createElement('canvas'), { width: 1080, height: 1350 });
                    await c.loadFromJSON(tpl);
                    await fill.applyStory(c, { headline: 'Hi', kicker: 'Kick', summary: 'x', source: 'Dawn' }, fabric);
                    const json = fill.serialize(c);
                    return { pills: c.getObjects().filter((o) => o._pill).length,
                             saved: json.objects.filter((o) => o._pill).length,
                             count: json.objects.length, orig: tpl.objects.length };
                }""", tpl)
            finally:
                browser.close()
        self.assertGreater(got["pills"], 0)
        self.assertEqual(got["saved"], 0)
        self.assertEqual(got["count"], got["orig"])

    @needs_render
    def test_templates_source_path_is_loaded(self):
        with tempfile.TemporaryDirectory() as d:
            export = Path(d) / "export.json"
            export.write_text(json.dumps([{"id": "t_abc123", "name": "TPF Type", "meta": BY_ID["tpf-type"]["meta"],
                                           "json": BY_ID["tpf-type"]["json"]}]), encoding="utf-8")
            res = er.render([story()], Path(d), ROOT / "work", templates=str(export))
            self.assertNotIn("error", res[0])
            self.assertEqual(res[0]["template"], "t_abc123")
            self.assertEqual(Path(res[0]["file"]).name, "01-tpf-type.jpg")


if __name__ == "__main__":
    unittest.main()
