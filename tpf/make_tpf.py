"""The Prime Feed (TPF): render Instagram posters (1080x1350, 4:5) from the SAME stories the Pak Imtehan run wrote.

Reads posters from the news Worker (read-only) and never writes back there, never posts to Instagram.
With --upload each rendered poster is stored in the TPF Worker (tpf/tpf_store.py, env TPF_WORKER_URL and
TPF_API_TOKEN) and its public image_url is printed; a story_url already stored is skipped.

    python tpf/make_tpf.py                    # every poster currently in the Worker -> tpf/out/<date>/
    python tpf/make_tpf.py --limit 6          # only the first 6
    python tpf/make_tpf.py --json file.json   # render posters from a local JSON list instead (images = local paths)
    python tpf/make_tpf.py --upload           # render, then store each poster in the TPF Worker

Reuses the story text, photo, figure and quote already checked by the fact-check gate. It does not call any AI.
Designs (tpf/templates): breaking, cover, type, light, quote, stat. Black, white and silver only, from the TPF logo.
"""
import argparse
import base64
import io
import json
import os
import re
import sys
import urllib.request
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
sys.path.insert(0, str(ROOT))

from jinja2 import Environment, FileSystemLoader, select_autoescape  # noqa: E402
from PIL import Image  # noqa: E402
import tpf.caption as captions  # noqa: E402
import tpf.renderer as renderer  # noqa: E402

DESIGNS = ["tpf-breaking", "tpf-cover", "tpf-type", "tpf-light", "tpf-quote", "tpf-stat"]
env = Environment(loader=FileSystemLoader(HERE / "templates"), autoescape=select_autoescape(["html"]))
env.filters["head"] = lambda items, n: list(items or [])[:n]


def choose(p, has_photo, used):
    """The design for a story: a quote or a figure gets its own design, else rotate so the feed never repeats a look."""
    if (p.get("quote") or "").strip():
        return "tpf-quote"
    if (p.get("stat") or {}).get("value"):
        return "tpf-stat"
    if has_photo:
        pool = ["tpf-breaking", "tpf-cover", "tpf-light"]
        if p.get("breaking"):
            return "tpf-breaking"
    else:
        pool = ["tpf-type", "tpf-light"]
    return min(pool, key=lambda t: (used[t], pool.index(t)))


def load_store():
    cfg = {}
    for line in (Path.home() / ".config/pakimtehan-posters/store.env").read_text().splitlines():
        if "=" in line:
            k, v = line.split("=", 1)
            cfg[k.strip()] = v.strip()
    return cfg["NEWS_POSTERS_STORE_URL"].rstrip("/"), cfg["NEWS_POSTERS_STORE_TOKEN"]


def get(url, token):
    req = urllib.request.Request(url, headers={"Authorization": f"Bearer {token}", "User-Agent": "tpf-local-render"})
    with urllib.request.urlopen(req, timeout=60) as r:
        return json.load(r)


def from_worker(work: Path, limit):
    url, token = load_store()
    posters = get(f"{url}/posters", token)["posters"]
    posters.sort(key=lambda x: x["id"])
    out = []
    for item in posters[:limit]:
        p = dict(item["data"])
        p["id"] = item["id"]
        try:
            b64 = get(f"{url}/posters/{item['id']}/file/photo", token).get("b64")
            if b64:
                img = work / f"{item['id']}.jpg"
                img.write_bytes(base64.b64decode(b64))
                p["image"] = str(img)
        except Exception:
            p["image"] = None
        out.append(p)
    return out


MAX_CAPTION = 2200  # Instagram caption limit, also enforced by the Worker
MAX_HASHTAGS = 30


def story_url(p):
    """The article the poster is about: story_url, else the first http(s) link or source."""
    cands = [p.get("story_url"), *(p.get("links") or []), *[(s or {}).get("url") for s in p.get("sources") or []]]
    return next((u.strip() for u in cands if isinstance(u, str) and u.strip().startswith(("http://", "https://"))), None)


def iso_date(p):
    """YYYY-MM-DD for the post (the Worker's id is sha1(story_url|date)): the story date, the Worker id's date, else today UTC."""
    for raw in (p.get("date"), str(p.get("id") or "")[:10]):
        raw = str(raw or "").strip()
        for fmt in ("%Y-%m-%d", "%d %B %Y", "%d %b %Y", "%B %d, %Y"):
            try:
                return datetime.strptime(raw, fmt).date().isoformat()
            except ValueError:
                pass
    return datetime.now(timezone.utc).date().isoformat()


_CFG = None


def _cfg():
    """The Instagram rules, read once."""
    global _CFG
    if _CFG is None:
        _CFG = captions.load_config()
    return _CFG


def hashtags(p):
    """Brand, category and topical tags (tpf/caption.py, rules in tpf/config/instagram.yaml)."""
    return captions.build_hashtags(p, _cfg())


def caption(p):
    """The caption without hashtags (tpf/caption.py): admin caption, else headline + summary + source + CTA, cut to the Instagram limit."""
    text = captions.build_caption(p, _cfg())
    return text if len(text) <= MAX_CAPTION else text[: MAX_CAPTION - 1].rstrip() + "…"


def upload(posters, results):
    """Store each rendered poster in the TPF Worker; prints its public image_url. Returns the number stored."""
    import tpf.tpf_store as tpf_store

    stored = 0
    for p, r in zip(posters, results):
        name = Path(r["file"]).name
        url = story_url(p)
        enc = r.get("encoded")
        if not url:
            print(f"skip {name}: no story_url (no http(s) link in story_url, links or sources)")
            continue
        if not enc:
            raise SystemExit(f"{name}: no encode_instagram result, cannot upload")
        meta = {
            "story_url": url, "date": iso_date(p), "headline": r.get("headline") or p.get("headline") or "",
            "caption": caption(p), "hashtags": hashtags(p), "design": r.get("template") or p.get("template") or "",
            "renderer": r.get("engine") or "html", "width": enc["width"], "height": enc["height"],
            "bytes": enc["bytes"], "sha256": enc["sha256"],
        }
        res = tpf_store.upload(meta, enc["path"])
        if res.get("duplicate"):
            print(f"skip {name}: story already stored ({res.get('status') or 'exists'})  {res.get('image_url') or ''}".rstrip())
            continue
        stored += 1
        print(f"{name}  {res['image_url']}")
    return stored


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--limit", type=int, default=100)
    ap.add_argument("--json", help="render a local JSON list instead of reading the Worker")
    ap.add_argument("--renderer", choices=["html", "editor"], default="html",
                    help="html: HTML templates (default). editor: templates from the TPF editor (falls back to html per poster)")
    ap.add_argument("--templates", help="editor templates: editor URL (/api/export) or a JSON export file; default editor/seed/seeds.json")
    ap.add_argument("--upload", action="store_true",
                    help="store each rendered poster in the TPF Worker (env TPF_WORKER_URL, TPF_API_TOKEN) and print its image_url")
    args = ap.parse_args()
    if args.upload and not (os.environ.get("TPF_WORKER_URL") and os.environ.get("TPF_API_TOKEN")):
        sys.exit("--upload needs TPF_WORKER_URL and TPF_API_TOKEN in the environment")

    work = HERE / "work"
    work.mkdir(exist_ok=True)
    posters = json.loads(Path(args.json).read_text(encoding="utf-8"))[: args.limit] if args.json else from_worker(work, args.limit)
    if args.json:  # photo paths in a JSON file are relative to that file
        for p in posters:
            if p.get("image"):
                p["image"] = str((Path(args.json).resolve().parent / p["image"]).resolve())
    if not posters:
        sys.exit("no posters to render")
    date = Path(args.json).stem if args.json else (posters[0].get("id") or "")[:10]
    out_dir = HERE / "out" / date
    out_dir.mkdir(parents=True, exist_ok=True)

    for p in posters:  # a photo that is not on disk means no photo, as before
        if p.get("image") and not Path(p["image"]).exists():
            p["image"] = None
    names = [f"{i:02d}" for i in range(1, len(posters) + 1)]
    results = renderer.render(posters, out_dir, work, names=names, engine=args.renderer, templates=args.templates)
    for r in results:
        print(f"{Path(r['file']).name}  [{r['engine']}]  <- {(r.get('headline') or '')[:70]}")
    print(f"\n{len(posters)} posters in {out_dir}")
    if args.upload:
        print(f"\n{upload(posters, results)} of {len(posters)} posters stored in the TPF Worker")


if __name__ == "__main__":
    main()
