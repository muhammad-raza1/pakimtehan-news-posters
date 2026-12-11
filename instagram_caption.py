"""Instagram caption and hashtags for every poster (Pak Imtehan and The Prime Feed "tpf").

Pure functions, no AI calls: every word comes from the story fields (headline, summary, highlight,
source/sources, category or kicker), so nothing new is invented. Rules live in config/instagram.yaml.
The server posts these; no keys or tokens belong in this repo.

CLI:  python instagram_caption.py posters/<date>/posters.json
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parent
DEFAULT_CONFIG = ROOT / "config" / "instagram.yaml"
CAPTION_LIMIT = 2200  # Instagram caption limit, also enforced by the Worker
HASHTAG_LIMIT = 30  # Worker maximum
DEFAULT_BRAND = "pakimtehan"
TOPICAL_MAX_WORDS = 3  # a topical tag is at most 3 words ...
TOPICAL_MAX_CHARS = 20  # ... and at most 20 characters once CamelCased
TAG_RE = re.compile(r"^#[A-Za-z0-9_]{1,100}$")
# Categories whose posters must never carry Pakistan-specific tags (#Pakistan, #PakistanNews, ...).
NON_LOCAL = {"international-affairs", "geopolitics"}
FALLBACK_NEUTRAL = ["#NewsUpdate", "#Headlines", "#DailyNews", "#News"]
CATEGORY_IDS = ["pakistan-affairs", "international-affairs", "politics-governance", "economy", "geopolitics",
                "security-defence", "science-technology", "climate-environment", "education",
                "sports", "fuel-prices", "food-dining", "weather"]
STOPWORDS = {
    "a", "an", "the", "and", "or", "of", "in", "on", "at", "to", "for", "from", "by", "with", "as",
    "after", "before", "over", "amid", "into", "about", "against", "between", "than", "without",
    "is", "are", "was", "were", "be", "says", "say", "said", "new", "breaking", "this", "that",
    "these", "those", "it", "its", "how", "why", "what", "when", "where", "who", "two", "three",
    "four", "one", "first", "latest", "live", "update", "news", "pakistan", "here", "more", "not",
    "no", "but", "will", "can", "may", "could", "would", "also", "now", "today", "daily", "brief",
    "up", "out", "de", "s",
}
CONNECTORS = {"of", "the", "and", "de", "for"}  # allowed inside a proper-noun run, e.g. "Strait of Hormuz"
CATEGORY_ALIASES = {
    "pakistan": "pakistan-affairs", "pakistan affairs": "pakistan-affairs",
    "international": "international-affairs", "international affairs": "international-affairs",
    "world": "international-affairs",
    "politics": "politics-governance", "political": "politics-governance", "governance": "politics-governance",
    "politics and governance": "politics-governance",
    "economy": "economy", "economic": "economy", "business": "economy", "energy": "economy",
    "finance": "economy", "markets": "economy",
    "geopolitics": "geopolitics", "diplomacy": "geopolitics",
    "security": "security-defence", "defence": "security-defence", "defense": "security-defence",
    "security and defence": "security-defence", "security and defense": "security-defence",
    "science": "science-technology", "technology": "science-technology", "tech": "science-technology",
    "science and tech": "science-technology", "science and technology": "science-technology",
    "climate": "climate-environment", "climate change": "climate-environment", "environment": "climate-environment",
    "climate and environment": "climate-environment",
    "education": "education",
}
CATEGORY_ALIASES.update({c: c for c in CATEGORY_IDS})


def load_config(path=None) -> dict:
    """Read the Instagram rules yaml (default: config/instagram.yaml)."""
    with open(path or DEFAULT_CONFIG, encoding="utf-8") as f:
        return yaml.safe_load(f) or {}


def _one_line(x) -> str:
    return "" if x is None else re.sub(r"\s+", " ", str(x)).strip()


def _norm_category(raw) -> str | None:
    key = _one_line(raw).lower().replace("&", "and")
    key = re.sub(r"\s+", " ", key).strip()
    return CATEGORY_ALIASES.get(key) or CATEGORY_ALIASES.get(key.replace(" ", "-"))


def _category(p) -> str:
    """Category id: p["category"], else the kicker ("Breaking · Security" -> security-defence), else "default"."""
    cat = _norm_category(p.get("category"))
    if cat:
        return cat
    segments = [s.strip() for s in re.split(r"[·•|]", str(p.get("kicker") or "")) if s.strip()]
    for seg in segments[1:] + segments[:1]:  # the part after "·" first, then the first part
        cat = _norm_category(seg)
        if cat:
            return cat
    return "default"


def _clean_tag(raw, min_len=1, max_len=HASHTAG_LIMIT):
    """'#Foo Bar' -> '#FooBar'; None if the body is not min_len..max_len characters."""
    body = re.sub(r"[^A-Za-z0-9_]", "", str(raw or "").lstrip("#").strip())
    if not (min_len <= len(body) <= max_len):
        return None
    return "#" + body


def _is_banned(tag: str, banned) -> bool:
    low = tag.lstrip("#").lower()
    return any(b in low for b in banned)


def _tag_allowed(tag: str, banned, non_local: bool) -> bool:
    if _is_banned(tag, banned):
        return False
    return not (non_local and tag.lstrip("#").lower().startswith("pakistan"))


def _is_proper(tok: str) -> bool:
    return tok[:1].isupper() and tok.lower() not in STOPWORDS


def _proper_runs(text: str) -> list[list[str]]:
    """Runs of capitalised words, e.g. 'Two oil tankers ... the Strait of Hormuz, says IRGC' -> [[Strait, of, Hormuz], [IRGC]]."""
    runs, cur, pending = [], [], []
    for tok in re.findall(r"[A-Za-z0-9]+|[^\sA-Za-z0-9]", text):  # punctuation breaks a run
        if not tok[0].isalnum():
            if cur:
                runs.append(cur)
            cur, pending = [], []
        elif _is_proper(tok):
            cur.extend(pending)
            pending = []
            cur.append(tok)
        elif tok.lower() in CONNECTORS and cur:
            pending.append(tok)
        else:
            if cur:
                runs.append(cur)
            cur, pending = [], []
    if cur:
        runs.append(cur)
    return runs


def _camel(words) -> str:
    return "".join(w[:1].upper() + w[1:] for w in words)


def _topical_tag(words) -> str | None:
    """A topical tag from up to 3 words, at most 20 characters once CamelCased; None otherwise."""
    if not 1 <= len(words) <= TOPICAL_MAX_WORDS:
        return None
    tag = _clean_tag(_camel(words), min_len=3, max_len=TOPICAL_MAX_CHARS)
    # Numbers only as part of an acronym (#COP31, #G20); figures like '22GW' or 'rise 18%' make poor tags.
    if tag and any(c.isdigit() for c in tag) and not re.fullmatch(r"#[A-Z]+\d+", tag):
        return None
    return tag


def _topical(p, banned, non_local) -> list[str]:
    """Up to 5 topical tags: the highlight phrase first, then proper-noun runs from the headline."""
    candidates = []
    words = re.findall(r"[A-Za-z0-9]+", _one_line(p.get("highlight")))
    while words and words[0].lower() in STOPWORDS:
        words.pop(0)
    while words and words[-1].lower() in STOPWORDS:
        words.pop()
    if words:
        candidates.append(words)
    candidates += _proper_runs(_one_line(p.get("headline")))
    out = []
    for words in candidates:
        tag = _topical_tag(words)
        if tag and _tag_allowed(tag, banned, non_local) and tag.lower() not in {t.lower() for t in out}:
            out.append(tag)
    return out[:5]


def _brand_cfg(cfg: dict, brand=None) -> dict:
    """Shared rules merged with the brand's own section (brand_tags, extra_tags, cta)."""
    key = brand or DEFAULT_BRAND
    section = (cfg.get("brands") or {}).get(key)
    if section is None:
        raise ValueError(f"no Instagram rules for brand {key!r} (config/instagram.yaml)")
    return {**cfg, **section}


def build_hashtags(p, brand_cfg, cfg=None) -> list[str]:
    """Admin hashtags, brand tags, exam tags, category tags, topical tags; deduped, banned removed, padded to min.

    brand_cfg: the brand section merged with the shared rules (see for_poster); cfg: shared rules (optional).
    """
    cfg = cfg or brand_cfg
    banned = [str(b).lower() for b in cfg.get("banned") or []]
    max_n = min(int(cfg.get("max_hashtags", 12)), HASHTAG_LIMIT)
    min_n = min(int(cfg.get("min_hashtags", 8)), max_n)
    cat_tags = cfg.get("category_tags") or {}
    category = _category(p)
    # Pakistan tags only for stories about Pakistan: an international category, or (The Prime Feed, an international
    # feed) a story whose text never mentions Pakistan (e.g. Turkey's S-400s filed under security) counts as non-local.
    text = " ".join(str(p.get(k) or "") for k in ("headline", "summary", "why", "kicker", "highlight")).lower()
    non_local = category in NON_LOCAL or (p.get("brand") == "tpf" and "pakistan" not in text)
    default = list(cat_tags.get("default") or [])
    neutral = list(cfg.get("neutral_tags") or [])

    admin = p.get("hashtags") or []
    if isinstance(admin, str):
        admin = admin.split()
    out, seen = [], set()

    def add(raw, min_len=1):
        if len(out) >= max_n:
            return
        tag = _clean_tag(raw, min_len=min_len)
        if not tag or not _tag_allowed(tag, banned, non_local) or tag.lower() in seen:
            return
        seen.add(tag.lower())
        out.append(tag)

    for raw in admin:
        add(raw)
    for raw in brand_cfg.get("brand_tags") or []:
        add(raw)
    for raw in brand_cfg.get("extra_tags") or []:
        add(raw)
    for raw in cat_tags.get(category) or default:
        add(raw)
    for raw in _topical(p, banned, non_local):
        add(raw, min_len=3)
    # Padding up to min_hashtags only. Non-local stories get neutral tags, never Pakistan ones.
    pad = (neutral if non_local else default + neutral) + FALLBACK_NEUTRAL
    for raw in pad:
        if len(out) >= min_n:
            break
        add(raw)
    return out


def _cut_words(text: str, limit: int) -> str:
    """Longest run of whole words that fits in limit-1 chars, plus an ellipsis; "" if none fits."""
    out = ""
    for w in text.split():
        cand = f"{out} {w}" if out else w
        if len(cand) > limit - 1:
            break
        out = cand
    return out.rstrip(" ,;:-–—") + "…" if out else ""


def _sentences(text: str) -> list[str]:
    return [s.strip() for s in re.split(r"(?<=[.!?])\s+", text) if s.strip()]


def _summary_body(p, limit: int) -> str:
    """One or two whole sentences from summary (else the first key point), within limit characters."""
    text = _one_line(p.get("summary"))
    if not text:
        kps = p.get("key_points") or []
        text = _one_line(kps[0]) if kps else ""
    if not text:
        return ""
    sents = _sentences(text)
    chosen, total = [], 0
    for s in sents[:2]:
        need = len(s) + (1 if chosen else 0)
        if total + need > limit:
            break
        chosen.append(s)
        total += need
    if chosen:
        return " ".join(chosen)
    return _cut_words(sents[0], limit)  # the first sentence alone is too long: cut at a word boundary


def _source_names(p) -> list[str]:
    names = []
    for s in p.get("sources") or []:
        n = _one_line((s.get("label") or s.get("name")) if isinstance(s, dict) else s)
        if n:
            names.append(n)
    if not names:
        names = [x.strip() for x in re.split(r",|/|&|\band\b", str(p.get("source") or "")) if x.strip()]
    unique = []
    for n in names:
        if n.lower() not in {u.lower() for u in unique}:
            unique.append(n)
    return unique[:2]


def build_caption(p, brand_cfg) -> str:
    """Hook (headline), summary, Source line, CTA. An admin caption (p["caption"]) is returned unchanged."""
    admin = p.get("caption")
    if isinstance(admin, str) and admin.strip():
        return admin
    hook = _one_line(p.get("headline"))
    body = _summary_body(p, int(brand_cfg.get("caption_max_chars", 300)))
    names = _source_names(p)
    rest = [x for x in [body, f"Source: {', '.join(names)}" if names else "", _one_line(brand_cfg.get("cta"))] if x]
    text = "\n\n".join([hook, *rest] if hook else rest)
    if len(text) > CAPTION_LIMIT and hook:
        room = CAPTION_LIMIT - len("\n\n".join(rest)) - 2
        text = "\n\n".join([_cut_words(hook, room), *rest])
    return text


def full_caption(caption: str, hashtags) -> str:
    """caption + blank line + hashtags, at most 2200 chars (trailing hashtags dropped first)."""
    tags = list(hashtags or [])
    while True:
        tail = " ".join(tags)
        text = f"{caption}\n\n{tail}" if caption and tail else (caption or tail)
        if len(text) <= CAPTION_LIMIT or not tags:
            break
        tags.pop()
    if len(text) > CAPTION_LIMIT:
        text = _cut_words(caption, CAPTION_LIMIT)
    return text


def for_poster(p, cfg=None) -> dict:
    """{"caption": str, "hashtags": [...]} for one poster, using the rules of p["brand"] (default pakimtehan)."""
    cfg = cfg or load_config()
    bc = _brand_cfg(cfg, p.get("brand"))
    return {"caption": build_caption(p, bc), "hashtags": build_hashtags(p, bc, cfg)}


def refresh(p, cfg=None) -> dict:
    """The instagram dict to store after an edit: recomputed, unless an admin wrote the caption (custom)."""
    current = p.get("instagram") if isinstance(p.get("instagram"), dict) else {}
    if current.get("custom") is True:
        return current
    return for_poster(p, cfg)


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description="Print the Instagram caption and hashtags for each poster.")
    ap.add_argument("posters", help="posters.json (a list, or a dict holding a list)")
    ap.add_argument("--config", help="rules yaml (default config/instagram.yaml)")
    args = ap.parse_args(argv)
    data = json.loads(Path(args.posters).read_text(encoding="utf-8"))
    items = data if isinstance(data, list) else next((v for v in data.values() if isinstance(v, list)), [])
    cfg = load_config(args.config)
    for i, p in enumerate(items, 1):
        ig = for_poster(p, cfg)
        print(f"=== {i} [{p.get('brand') or DEFAULT_BRAND}] {_one_line(p.get('headline'))[:70]}")
        print(ig["caption"])
        print()
        print(" ".join(ig["hashtags"]))
        print()
    return 0


if __name__ == "__main__":
    sys.exit(main())
