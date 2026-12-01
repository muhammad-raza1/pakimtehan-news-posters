"""instagram_caption.py tests: caption length and cut rules, admin caption, banned words, hashtag rules,
brand selection, edit recompute. Run from the repo root:
python -m unittest discover -s tests -v
"""
import io
import json
import re
import sys
import unittest
from contextlib import redirect_stdout
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

import instagram_caption as ig  # noqa: E402

CFG = ig.load_config()
PAK = ig._brand_cfg(CFG, "pakimtehan")
TPF = ig._brand_cfg(CFG, "tpf")
TAG_RE = re.compile(r"^#[A-Za-z0-9_]{1,100}$")
SAMPLES = ROOT / "samples"
TPF_SAMPLES = ROOT / "tpf" / "samples"


def samples(path):
    data = json.loads(path.read_text(encoding="utf-8"))
    return data if isinstance(data, list) else next(v for v in data.values() if isinstance(v, list))


def story(**kw):
    base = {"headline": "Two oil tankers disabled in the Strait of Hormuz, says IRGC", "kicker": "Breaking · Security",
            "highlight": "Strait of Hormuz", "summary": "Short summary. Second sentence here.", "source": "Dawn"}
    base.update(kw)
    return base


class CaptionTests(unittest.TestCase):
    def test_summary_within_limit_and_whole_sentences(self):
        s = " ".join(["This is a sentence of moderate length."] * 12)
        text = ig.build_caption(story(summary=s), PAK)
        body = text.split("\n\n")[1]
        self.assertLessEqual(len(body), CFG["caption_max_chars"])
        self.assertTrue(body.endswith("."), body)
        self.assertNotIn("…", body)

    def test_long_first_sentence_cut_at_word_boundary_with_ellipsis(self):
        words = " ".join(f"word{i}" for i in range(200))
        body = ig.build_caption(story(summary=words + "."), PAK).split("\n\n")[1]
        self.assertLessEqual(len(body), CFG["caption_max_chars"])
        self.assertTrue(body.endswith("…"))
        cut = body[:-1]
        self.assertTrue(words.startswith(cut), "cut must be a prefix of the original text")
        self.assertIn(words[len(cut)], " .", "must not cut mid-word")

    def test_no_mid_word_cut_on_samples(self):
        for p in samples(SAMPLES / "today.json"):
            text = ig.build_caption(p, PAK)
            body = text.split("\n\n")[1] if "\n\n" in text else ""
            if body.endswith("…"):
                self.assertIn(body[:-1].split()[-1], p["summary"])

    def test_source_line_max_two_names(self):
        p = story(source="Dawn, The Express Tribune, AFP")
        text = ig.build_caption(p, PAK)
        self.assertIn("Source: Dawn, The Express Tribune", text)
        self.assertNotIn("AFP", text)

    def test_source_label_from_sources_list_wins(self):
        p = story(source="Dawn", sources=[{"label": "Geo News", "url": "https://x.test/a"}])
        self.assertIn("Source: Geo News", ig.build_caption(p, PAK))

    def test_cta_and_hook_present_per_brand(self):
        text = ig.build_caption(story(), PAK)
        self.assertTrue(text.startswith("Two oil tankers"))
        self.assertTrue(text.endswith(PAK["cta"]))
        self.assertTrue(ig.build_caption(story(), TPF).endswith(TPF["cta"]))

    def test_admin_caption_wins_unchanged(self):
        admin = "  My own words.\n\nNo hashtags here  "
        self.assertEqual(ig.build_caption(story(caption=admin), PAK), admin)

    def test_empty_admin_caption_is_ignored(self):
        self.assertIn("Source: Dawn", ig.build_caption(story(caption="   "), PAK))

    def test_full_caption_limit(self):
        long_caption = "x " * 1500
        tags = [f"#Tag{i}" for i in range(30)]
        text = ig.full_caption(long_caption, tags)
        self.assertLessEqual(len(text), ig.CAPTION_LIMIT)
        short = ig.full_caption("Hello", ["#A", "#B"])
        self.assertEqual(short, "Hello\n\n#A #B")
        self.assertLessEqual(len(ig.full_caption(ig.build_caption(story(), PAK), tags)), ig.CAPTION_LIMIT)


class HashtagTests(unittest.TestCase):
    def test_banned_words_filtered(self):
        p = story(headline="Bomb blast kills dozens in Quetta attack", highlight="Quetta", hashtags=["#nsfw", "#Killed", "#Cricket"])
        tags = ig.build_hashtags(p, PAK, CFG)
        for t in tags:
            for b in CFG["banned"]:
                self.assertNotIn(b, t.lower())
        self.assertIn("#Cricket", tags)

    def test_dedupe_case_insensitive(self):
        p = story(hashtags=["#Politics", "#politics", "#POLITICS", "#ThePrimeFeed"])
        tags = ig.build_hashtags(p, PAK, CFG)
        lowered = [t.lower() for t in tags]
        self.assertEqual(len(lowered), len(set(lowered)))
        self.assertEqual(tags[0], "#Politics")

    def test_count_bounds_on_samples(self):
        for path in (SAMPLES / "today.json", TPF_SAMPLES / "tpf-sample.json"):
            for p in samples(path):
                for brand in ("pakimtehan", "tpf"):
                    tags = ig.build_hashtags(p, ig._brand_cfg(CFG, brand), CFG)
                    self.assertGreaterEqual(len(tags), 8, p["headline"])
                    self.assertLessEqual(len(tags), 12, p["headline"])

    def test_count_bounds_with_no_story_data(self):
        tags = ig.build_hashtags({"headline": "Plain words"}, PAK, CFG)
        self.assertGreaterEqual(len(tags), CFG["min_hashtags"])
        self.assertLessEqual(len(tags), CFG["max_hashtags"])

    def test_regex_valid_and_max_thirty(self):
        p = story(hashtags=[f"Tag {i} with spaces & punctuation!" for i in range(40)])
        tags = ig.build_hashtags(p, PAK, CFG)
        self.assertLessEqual(len(tags), 12)
        for t in tags:
            self.assertRegex(t, TAG_RE)
        self.assertLessEqual(len(ig.build_hashtags(p, PAK, {**CFG, "max_hashtags": 99})), 30)

    def test_admin_hashtags_come_first_and_are_normalised(self):
        tags = ig.build_hashtags(story(hashtags=["Pakistan Politics", "#Budget!"]), PAK, CFG)
        self.assertEqual(tags[:2], ["#PakistanPolitics", "#Budget"])

    def test_kicker_category_parsing(self):
        self.assertEqual(ig._category({"kicker": "Breaking · Security"}), "security-defence")
        self.assertEqual(ig._category({"kicker": "Climate · COP31"}), "climate-environment")
        self.assertEqual(ig._category({"kicker": "Energy"}), "economy")
        self.assertEqual(ig._category({"kicker": "Geopolitics · Technology"}), "science-technology")
        self.assertEqual(ig._category({"kicker": "Daily Brief"}), "default")
        self.assertEqual(ig._category({"kicker": "Layout test · Photo"}), "default")
        self.assertEqual(ig._category({"category": "Science & Tech", "kicker": "Energy"}), "science-technology")
        self.assertIn("#PakistanSecurity", ig.build_hashtags({"kicker": "Breaking · Security", "headline": "x"}, PAK, CFG))

    def test_camelcase_topical_tag(self):
        self.assertEqual(ig._camel(["Strait", "of", "Hormuz"]), "StraitOfHormuz")
        tags = ig.build_hashtags(story(highlight="", headline="Tensions rise in the Strait of Hormuz, says IRGC"), PAK, CFG)
        self.assertIn("#StraitOfHormuz", tags)
        self.assertIn("#IRGC", tags)
        self.assertNotIn("#Says", tags)
        self.assertNotIn("#The", tags)

    def test_highlight_becomes_topical_tag(self):
        tags = ig.build_hashtags(story(highlight="placer gold", headline="Punjab CM says rivers hold evidence"), PAK, CFG)
        self.assertIn("#PlacerGold", tags)
        self.assertIn("#PunjabCM", tags)

    def test_cli_prints_each_poster(self):
        buf = io.StringIO()
        with redirect_stdout(buf):
            self.assertEqual(ig.main([str(SAMPLES / "today.json")]), 0)
        out = buf.getvalue()
        self.assertEqual(out.count("=== "), 6)
        self.assertIn("#StraitOfHormuz", out)

    # --- rule 3a: non-local stories never get Pakistan tags ---
    def test_international_story_never_gets_pakistan_tags(self):
        for cat in ("international-affairs", "geopolitics"):
            p = story(category=cat, kicker="", headline="talks stall again over sanctions",
                      highlight="", summary="", source="Reuters")
            tags = ig.build_hashtags(p, PAK, CFG)
            self.assertFalse([t for t in tags if t.lower().startswith("#pakistan")], tags)
            self.assertGreaterEqual(len(tags), CFG["min_hashtags"])
            self.assertTrue(set(tags) & {"#News", "#Headlines", "#NewsUpdate", "#DailyNews"}, tags)

    def test_unknown_category_padding_still_allowed_for_local_default(self):
        tags = ig.build_hashtags({"headline": "Plain words"}, PAK, CFG)
        self.assertIn("#Pakistan", tags)

    # --- rule 3b: topical tags at most 3 words and 20 characters ---
    def test_long_phrase_is_not_a_topical_tag(self):
        p = story(headline="CIA misled investigators in Lee Harvey Oswald case", highlight="CIA misled investigators")
        tags = ig.build_hashtags(p, PAK, CFG)
        self.assertNotIn("#CIAMisledInvestigators", tags)
        self.assertIn("#CIA", tags)
        self.assertIn("#LeeHarveyOswald", tags)
        for t in tags:
            self.assertLessEqual(len(t) - 1, 30)

    def test_topical_tags_respect_word_and_length_limits(self):
        p = story(highlight="grant-based climate finance", headline="At COP31, PM Shehbaz calls for grant-based climate finance")
        tags = ig.build_hashtags(p, PAK, CFG)
        self.assertNotIn("#GrantBasedClimateFinance", tags)
        self.assertIn("#COP31", tags)
        self.assertIn("#PMShehbaz", tags)

    # --- brand selection and edit recompute ---
    def test_brand_selects_tags_and_cta(self):
        p = story(brand="tpf")
        ig_tpf = ig.for_poster(p, CFG)
        self.assertIn("#ThePrimeFeed", ig_tpf["hashtags"])
        self.assertNotIn("#PakImtehan", ig_tpf["hashtags"])
        self.assertNotIn("#CSS", ig_tpf["hashtags"])
        self.assertTrue(ig_tpf["caption"].endswith(TPF["cta"]))
        ig_pak = ig.for_poster(story(), CFG)  # default brand
        self.assertIn("#PakImtehan", ig_pak["hashtags"])
        self.assertIn("#CSS", ig_pak["hashtags"])
        self.assertTrue(ig_pak["caption"].endswith(PAK["cta"]))

    def test_unknown_brand_raises(self):
        with self.assertRaises(ValueError):
            ig.for_poster(story(brand="nope"), CFG)

    def test_refresh_recomputes_unless_custom(self):
        p = story(brand="tpf", instagram={"caption": "old", "hashtags": []})
        p["headline"] = "Fresh headline about Lahore floods"
        fresh = ig.refresh(p, CFG)
        self.assertIn("Fresh headline", fresh["caption"])
        custom = {"caption": "Admin wrote this.", "hashtags": ["#Mine"], "custom": True}
        kept = ig.refresh({**p, "instagram": custom}, CFG)
        self.assertEqual(kept, custom)



class NumberTagTest(unittest.TestCase):
    def test_figures_dropped_acronyms_kept(self):
        import instagram_caption as ic
        cfg = ic.load_config()
        p = {"brand": "pakimtehan", "category": "economy", "headline": "Exports rise 18% at COP31 summit",
             "highlight": "rise 18%", "summary": "x.", "source": "Dawn"}
        tags = ic.for_poster(p, cfg)["hashtags"]
        self.assertNotIn("#Rise18", tags)
        self.assertFalse(any(t[1:2].isdigit() for t in tags))


if __name__ == "__main__":
    unittest.main()


class ForeignStoryTagTest(unittest.TestCase):
    def test_foreign_story_in_local_category_gets_no_pakistan_tags(self):
        import instagram_caption as ic
        cfg = ic.load_config()
        p = {"brand": "tpf", "category": "economy", "headline": "ADNOC signs five deals in Japan for crude storage",
             "summary": "The Abu Dhabi company agreed supply deals with Japanese firms.", "source": "Reuters"}
        tags = ic.for_poster(p, cfg)["hashtags"]
        self.assertFalse([t for t in tags if t.lower().startswith("#pakistan")], tags)

    def test_pakistan_story_keeps_pakistan_tags(self):
        import instagram_caption as ic
        cfg = ic.load_config()
        p = {"brand": "tpf", "category": "economy", "headline": "Pakistan's exports rise as textile orders recover",
             "summary": "Pakistan's exports rose.", "source": "Dawn"}
        tags = ic.for_poster(p, cfg)["hashtags"]
        self.assertTrue([t for t in tags if t.lower().startswith("#pakistan")], tags)

