"""Instagram caption and hashtag builder for TPF ("The Prime Feed") posters.

Pure functions, no AI calls: every word comes from the story fields (headline, summary, key_points,
source, highlight, kicker/category) so nothing new is invented. Rules live in config/instagram.yaml.

CLI:  python tpf/caption.py tpf/samples/news-today.json
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

import yaml

DEFAULT_CONFIG = Path(__file__).resolve().parent / "config" / "instagram.yaml"
CAPTION_LIMIT = 2200  # Instagram caption limit, also enforced by the Worker
HASHTAG_LIMIT = 30  # Worker maximum
TAG_RE = re.compile(r"^#[A-Za-z0-9_]{1,100}$")
FALLBACK_TAGS = ["#PakistanNews", "#BreakingNews", "#NewsUpdate", "#Headlines"]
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
    "politics": "politics", "political": "politics",
    "economy": "economy", "economic": "economy", "business": "economy", "energy": "economy",
    "finance": "economy", "markets": "economy",
    "world": "world", "international": "world", "geopolitics": "world", "diplomacy": "world",
    "security": "security", "defence": "security", "defense": "security",
    "science-tech": "science-tech", "science and tech": "science-tech", "science": "science-tech",
    "technology": "science-tech", "tech": "science-tech",
    "climate": "climate", "climate change": "climate", "environment": "climate",
    "education": "education",
    "society": "society",
    "general": "general", "daily brief": "general", "brief": "general",
    "breaking": "breaking",
}


def load_config(path=None) -> dict:
    """Read the Instagram rules yaml (default: tpf/config/instagram.yaml)."""
    with open(path or DEFAULT_CONFIG, encoding="utf-8") as f:
        return yaml.safe_load(f) or {}


def _one_line(x) -> str:
    return "" if x is None else re.sub(r"\s+", " ", str(x)).strip()


def _norm_category(raw) -> str | None:
    key = _one_line(raw).lower().replace("&", "and")
    key = re.sub(r"\s+", " ", key).strip()
    return CATEGORY_ALIASES.get(key) or CATEGORY_ALIASES.get(key.replace(" ", "-"))


def _category(p, cfg) -> str:
    """Category key: p["category"], else the kicker ("Breaking · Security" -> security), else "default"."""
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


def _topical(p, banned) -> list[str]:
    """Up to 5 topical tags: the highlight phrase first, then proper-noun runs from the headline."""
    found = []
    words = re.findall(r"[A-Za-z0-9]+", _one_line(p.get("highlight")))
    while words and words[0].lower() in STOPWORDS:
        words.pop(0)
    while words and words[-1].lower() in STOPWORDS:
        words.pop()
    if words and len(words) <= 4:
        found.append(_camel(words))
    found += [_camel(run) for run in _proper_runs(_one_line(p.get("headline")))]
    out = []
    for raw in found:
        tag = _clean_tag(raw, min_len=3, max_len=30)
        if tag and not _is_banned(tag, banned) and tag.lower() not in {t.lower() for t in out}:
            out.append(tag)
    return out[:5]


def build_hashtags(p, cfg=None) -> list[str]:
    """Admin hashtags, brand tags, category tags, topical tags; deduped, banned removed, padded to min."""
    cfg = cfg or load_config()
    banned = [str(b).lower() for b in cfg.get("banned") or []]
    max_n = min(int(cfg.get("max_hashtags", 12)), HASHTAG_LIMIT)
    min_n = min(int(cfg.get("min_hashtags", 8)), max_n)
    cat_tags = cfg.get("category_tags") or {}
    default = list(cat_tags.get("default") or [])

    admin = p.get("hashtags") or []
    if isinstance(admin, str):
        admin = admin.split()
    out, seen = [], set()

    def add(raw, min_len=1):
        if len(out) >= max_n:
            return
        tag = _clean_tag(raw, min_len=min_len)
        if not tag or _is_banned(tag, banned) or tag.lower() in seen:
            return
        seen.add(tag.lower())
        out.append(tag)

    for raw in admin:
        add(raw)
    for raw in cfg.get("brand_tags") or []:
        add(raw)
    for raw in cat_tags.get(_category(p, cfg)) or default:
        add(raw)
    for raw in _topical(p, banned):
        add(raw, min_len=3)
    for raw in default + FALLBACK_TAGS:  # padding up to min_hashtags only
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


def _summary_body(p, cfg) -> str:
    """One or two whole sentences from summary (else the first key point), within caption_max_chars."""
    limit = int(cfg.get("caption_max_chars", 300))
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
        n = _one_line(s.get("name") if isinstance(s, dict) else s)
        if n:
            names.append(n)
    if not names:
        names = [x.strip() for x in re.split(r",|/|&|\band\b", str(p.get("source") or "")) if x.strip()]
    unique = []
    for n in names:
        if n.lower() not in {u.lower() for u in unique}:
            unique.append(n)
    return unique[:2]


def build_caption(p, cfg=None) -> str:
    """Hook (headline), summary, Source line, CTA. An admin caption (p["caption"]) is returned unchanged."""
    admin = p.get("caption")
    if isinstance(admin, str) and admin.strip():
        return admin
    cfg = cfg or load_config()
    hook = _one_line(p.get("headline"))
    body = _summary_body(p, cfg)
    names = _source_names(p)
    rest = [x for x in [body, f"Source: {', '.join(names)}" if names else "", _one_line(cfg.get("cta"))] if x]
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


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description="Print the Instagram caption and hashtags for each story.")
    ap.add_argument("stories", help="story JSON (a list, or a dict holding a list)")
    ap.add_argument("--config", help="rules yaml (default tpf/config/instagram.yaml)")
    args = ap.parse_args(argv)
    data = json.loads(Path(args.stories).read_text(encoding="utf-8"))
    stories = data if isinstance(data, list) else next((v for v in data.values() if isinstance(v, list)), [])
    cfg = load_config(args.config)
    for i, p in enumerate(stories, 1):
        print(f"=== {i} ===")
        print(build_caption(p, cfg))
        print()
        print(" ".join(build_hashtags(p, cfg)))
        print()
    return 0


if __name__ == "__main__":
    sys.exit(main())
