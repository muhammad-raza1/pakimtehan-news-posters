"""The Prime Feed design library: every layout renders, colours stay in the brand palette, and the chooser varies the feed."""
import random
import re
import sys
import unittest
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from tpf import tpf_render as T  # noqa: E402

STORY = {"kicker": "World", "date": "2 Dec 2026", "source": "Reuters", "credit": "A / B",
         "headline": "Leaders agree new climate fund after talks", "highlight": "climate fund", "summary": "Short summary.",
         "key_points": ["One.", "Two.", "Three."], "quote": "We did it.", "speaker": "Chair",
         "stat": {"value": "$40bn", "label": "pledged"}}
# black, white, silver/greys and the TPF reds only (the logo's colours)
ALLOWED = {"#e5192d", "#9d0f1f", "#c8121f", "#7d0b18", "#050505", "#0a0a0a", "#000", "#000000", "#fff", "#ffffff",
           "#c7c7c7", "#8a8a8a", "#f4f4f2", "#141414", "#2a2a2a", "#cfcfcb", "#e4e4e1", "#d4d4d4", "#bdbdbd", "#333",
           "#9d9d9d", "#161616", "#efefef", "#555", "#dcdcdc", "#1b1b1b", "#b5b5b5", "#3a3a3a", "#4a4a4a", "#262626",
           "#e2e2e2", "#d6d6d6", "#0000", "#c8121f", "#efefef", "#d4d4d4", "#dcdcdc"}


def story(**kw):
    return dict(STORY, **kw)


class TemplatesTest(unittest.TestCase):
    def test_every_layout_skin_font_renders(self):
        for t in T.DESIGNS:
            for skin in T.SKINS:
                for img in ("/tmp/x.jpg", None):
                    html = T.html_for(story(image=img), {"layout": t, "skin": skin, "font": "serif"}, ROOT)
                    if t not in T.PI:
                        self.assertIn(f"sk-{skin}", html)
                    self.assertTrue("tpf-logo" in html or "The Prime Feed" in html, t)
                    self.assertNotRegex(re.sub(r"file:///[^\"')\s]+", "", html), r"(?i)pakimtehan\.com|Imtehan|your exam|current affairs|logo-navy|CSS &amp; PMS")

    def test_every_pak_imtehan_design_has_a_tpf_copy(self):
        import yaml
        ids = [t["id"] for t in yaml.safe_load((ROOT / "templates/catalog.yaml").read_text())["templates"]]
        self.assertEqual(sorted(f"tpf-pi-{i}" for i in ids if i not in T.PI_SKIP), sorted(T.PI))
        for t in T.PI.values():
            self.assertTrue((ROOT / "tpf/templates/pi" / f"{t['layout']}.html").exists(), "run python tpf/port_pi.py")
        for f in T.FONTS:
            self.assertIn(f"ft-{f}", T.html_for(story(), {"layout": "tpf-type", "skin": "noir", "font": f}, ROOT))

    def test_skins_and_fonts_have_css(self):
        css = (ROOT / "tpf/templates/tpf.css").read_text()
        for s in T.SKINS:
            self.assertIn(f".sk-{s} ", css)
        for f in T.FONTS:
            self.assertIn(f".ft-{f} ", css)

    def test_palette(self):
        for f in (ROOT / "tpf/templates").rglob("*.*"):
            for hexc in re.findall(r"#[0-9a-fA-F]{3,8}\b", f.read_text()):
                self.assertIn(hexc.lower(), ALLOWED, f"{f.name}: {hexc} is outside the TPF palette")


class ChooserTest(unittest.TestCase):
    def run_feed(self, n, recent, rng, **kw):
        used, looks = Counter(), []
        for _ in range(n):
            look = T.choose_look(story(**kw), True, used, recent, rng)
            for part in ("layout", "skin", "font"):
                used[f"{part}:{look[part]}"] += 1
            used[T._key(look)] += 1
            recent.append(T._key(look))
            looks.append(look)
        return looks

    def test_one_run_is_varied(self):
        looks = self.run_feed(15, [], random.Random(1))
        self.assertEqual(len({x["layout"] for x in looks}), 15)
        self.assertEqual(len({x["skin"] for x in looks}), len(T.SKINS))
        self.assertEqual(len({x["font"] for x in looks}), len(T.FONTS))

    def test_hours_do_not_repeat_looks(self):
        recent, rng = [], random.Random(1)
        hours = [self.run_feed(15, recent, rng) for _ in range(8)]
        keys = [T._key(x) for h in hours for x in h]
        self.assertEqual(len(keys), len(set(keys)), "a whole look repeated within 8 hours")
        for a, b in zip(hours, hours[1:]):   # each hour opens with a different layout than the last hour
            self.assertNotEqual(a[0]["layout"], b[0]["layout"])

    def test_requirements(self):
        rng = random.Random(1)
        for _ in range(200):
            p = story(quote="", stat={}, key_points=[])
            look = T.choose_look(p, False, None, [], rng)
            self.assertTrue(T.meets(look["layout"], p, False), look)
            self.assertNotIn(look["layout"], T.NEEDS_PHOTO)

    def test_long_headline_skips_big_type_layouts(self):
        p = story(headline="x" * 160)
        for _ in range(100):
            self.assertNotIn(T.choose_look(p, True)["layout"], T.SHORT_ONLY)

    def test_saved_look_is_kept_and_legacy_posters_keep_old_style(self):
        p = story(template="tpf-frame", look={"layout": "tpf-frame", "skin": "blood", "font": "serif"})
        self.assertEqual(T.look_for(p, True), {"layout": "tpf-frame", "skin": "blood", "font": "serif"})
        self.assertEqual(T.look_for(story(template="tpf-type"), False)["skin"], "crimson")
        # photo removed from a photo layout: a new layout, same skin and font
        new = T.look_for(p, False)
        self.assertNotIn(new["layout"], T.NEEDS_PHOTO)
        self.assertEqual((new["skin"], new["font"]), ("blood", "serif"))


if __name__ == "__main__":
    unittest.main()
