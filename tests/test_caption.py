"""tpf/caption.py tests: caption length and cut rules, admin caption, banned words, hashtag rules. Run from the repo root:
python -m unittest discover -s tests -v
"""
import json
import re
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

import tpf.caption as cap  # noqa: E402

CFG = cap.load_config()
TAG_RE = re.compile(r"^#[A-Za-z0-9_]{1,100}$")
SAMPLES = ROOT / "tpf" / "samples"


def samples(name):
    data = json.loads((SAMPLES / name).read_text(encoding="utf-8"))
    return data if isinstance(data, list) else next(v for v in data.values() if isinstance(v, list))


def story(**kw):
    base = {"headline": "Two oil tankers disabled in the Strait of Hormuz, says IRGC", "kicker": "Breaking · Security",
            "highlight": "Strait of Hormuz", "summary": "Short summary. Second sentence here.", "source": "Dawn"}
    base.update(kw)
    return base


class CaptionTests(unittest.TestCase):
    def test_summary_within_limit_and_whole_sentences(self):
        s = " ".join(["This is a sentence of moderate length."] * 12)
        text = cap.build_caption(story(summary=s), CFG)
        body = text.split("\n\n")[1]
        self.assertLessEqual(len(body), CFG["caption_max_chars"])
        self.assertTrue(body.endswith("."), body)
        self.assertNotIn("…", body)

    def test_long_first_sentence_cut_at_word_boundary_with_ellipsis(self):
        words = " ".join(f"word{i}" for i in range(200))
        body = cap.build_caption(story(summary=words + "."), CFG).split("\n\n")[1]
        self.assertLessEqual(len(body), CFG["caption_max_chars"])
        self.assertTrue(body.endswith("…"))
        cut = body[:-1]
        self.assertTrue(words.startswith(cut), "cut must be a prefix of the original text")
        self.assertIn(words[len(cut)], " .", "must not cut mid-word")

    def test_no_mid_word_cut_on_samples(self):
        for p in samples("news-today.json"):
            text = cap.build_caption(p, CFG)
            body = text.split("\n\n")[1] if "\n\n" in text else ""
            if body.endswith("…"):
                self.assertIn(body[:-1].split()[-1], p["summary"])

    def test_source_line_max_two_names(self):
        p = story(source="Dawn, The Express Tribune, AFP")
        text = cap.build_caption(p, CFG)
        self.assertIn("Source: Dawn, The Express Tribune", text)
        self.assertNotIn("AFP", text)

    def test_cta_and_hook_present(self):
        text = cap.build_caption(story(), CFG)
        self.assertTrue(text.startswith("Two oil tankers"))
        self.assertTrue(text.endswith(CFG["cta"]))

    def test_admin_caption_wins_unchanged(self):
        admin = "  My own words.\n\nNo hashtags here  "
        self.assertEqual(cap.build_caption(story(caption=admin), CFG), admin)

    def test_empty_admin_caption_is_ignored(self):
        self.assertIn("Source: Dawn", cap.build_caption(story(caption="   "), CFG))

    def test_full_caption_limit(self):
        long_caption = "x " * 1500
        tags = [f"#Tag{i}" for i in range(30)]
        text = cap.full_caption(long_caption, tags)
        self.assertLessEqual(len(text), cap.CAPTION_LIMIT)
        short = cap.full_caption("Hello", ["#A", "#B"])
        self.assertEqual(short, "Hello\n\n#A #B")
        self.assertLessEqual(len(cap.full_caption(cap.build_caption(story(), CFG), tags)), cap.CAPTION_LIMIT)


class HashtagTests(unittest.TestCase):
    def test_banned_words_filtered(self):
        p = story(headline="Bomb blast kills dozens in Quetta attack", highlight="Quetta", hashtags=["#nsfw", "#Killed", "#Cricket"])
        tags = cap.build_hashtags(p, CFG)
        for t in tags:
            for b in CFG["banned"]:
                self.assertNotIn(b, t.lower())
        self.assertIn("#Cricket", tags)

    def test_dedupe_case_insensitive(self):
        p = story(hashtags=["#Politics", "#politics", "#POLITICS", "#ThePrimeFeed"])
        tags = cap.build_hashtags(p, CFG)
        lowered = [t.lower() for t in tags]
        self.assertEqual(len(lowered), len(set(lowered)))
        self.assertEqual(tags[0], "#Politics")

    def test_count_bounds_on_samples(self):
        for name in ("news-today.json", "tpf-sample.json"):
            for p in samples(name):
                tags = cap.build_hashtags(p, CFG)
                self.assertGreaterEqual(len(tags), 8, p["headline"])
                self.assertLessEqual(len(tags), 12, p["headline"])

    def test_count_bounds_with_no_story_data(self):
        tags = cap.build_hashtags({"headline": "Plain words"}, CFG)
        self.assertGreaterEqual(len(tags), CFG["min_hashtags"])
        self.assertLessEqual(len(tags), CFG["max_hashtags"])

    def test_regex_valid_and_max_thirty(self):
        p = story(hashtags=[f"Tag {i} with spaces & punctuation!" for i in range(40)])
        tags = cap.build_hashtags(p, CFG)
        self.assertLessEqual(len(tags), 12)
        for t in tags:
            self.assertRegex(t, TAG_RE)
        self.assertLessEqual(len(cap.build_hashtags(p, {**CFG, "max_hashtags": 99})), 30)

    def test_admin_hashtags_come_first_and_are_normalised(self):
        tags = cap.build_hashtags(story(hashtags=["Pakistan Politics", "#Budget!"]), CFG)
        self.assertEqual(tags[:2], ["#PakistanPolitics", "#Budget"])

    def test_kicker_category_parsing(self):
        self.assertEqual(cap._category({"kicker": "Breaking · Security"}, CFG), "security")
        self.assertEqual(cap._category({"kicker": "Climate · COP31"}, CFG), "climate")
        self.assertEqual(cap._category({"kicker": "Energy"}, CFG), "economy")
        self.assertEqual(cap._category({"kicker": "Geopolitics · Technology"}, CFG), "science-tech")
        self.assertEqual(cap._category({"kicker": "Daily Brief"}, CFG), "general")
        self.assertEqual(cap._category({"kicker": "Layout test · Photo"}, CFG), "default")
        self.assertEqual(cap._category({"category": "Science & Tech", "kicker": "Energy"}, CFG), "science-tech")
        self.assertIn("#PakistanSecurity", cap.build_hashtags({"kicker": "Breaking · Security", "headline": "x"}, CFG))

    def test_camelcase_topical_tag(self):
        self.assertEqual(cap._camel(["Strait", "of", "Hormuz"]), "StraitOfHormuz")
        tags = cap.build_hashtags(story(highlight="", headline="Tensions rise in the Strait of Hormuz, says IRGC"), CFG)
        self.assertIn("#StraitOfHormuz", tags)
        self.assertIn("#IRGC", tags)
        self.assertNotIn("#Says", tags)
        self.assertNotIn("#The", tags)

    def test_highlight_becomes_topical_tag(self):
        tags = cap.build_hashtags(story(highlight="placer gold", headline="Punjab CM says rivers hold evidence"), CFG)
        self.assertIn("#PlacerGold", tags)
        self.assertIn("#PunjabCM", tags)

    def test_cli_prints_each_story(self):
        import io
        from contextlib import redirect_stdout
        buf = io.StringIO()
        with redirect_stdout(buf):
            self.assertEqual(cap.main([str(SAMPLES / "news-today.json")]), 0)
        out = buf.getvalue()
        self.assertEqual(out.count("=== "), 6)
        self.assertIn("#StraitOfHormuz", out)


if __name__ == "__main__":
    unittest.main()
