"""The Prime Feed (TPF): render Instagram posters (1080x1350, 4:5) from the SAME stories the Pak Imtehan run wrote.

LOCAL ONLY: reads posters from the Cloudflare Worker (read-only) and never writes back, never uploads, never posts.

    python tpf/make_tpf.py                    # every poster currently in the Worker -> tpf/out/<date>/
    python tpf/make_tpf.py --limit 6          # only the first 6
    python tpf/make_tpf.py --json file.json   # render posters from a local JSON list instead (images = local paths)
    python tpf/make_tpf.py --json f --fresh   # ignore each poster's saved design and pick new looks

Reuses the story text, photo, figure and quote already checked by the fact-check gate. It does not call any AI.
Designs: see tpf/tpf_render.py (20 layouts x 8 skins x 6 fonts). `python tpf/library.py` shows them all.
"""
import argparse
import base64
import json
import sys
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
sys.path.insert(0, str(ROOT))

from tpf.tpf_render import render  # noqa: E402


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


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--limit", type=int, default=100)
    ap.add_argument("--json", help="render a local JSON list instead of reading the Worker")
    ap.add_argument("--fresh", action="store_true", help="pick new looks instead of each poster's saved one")
    args = ap.parse_args()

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

    if args.fresh:
        for p in posters:
            p.pop("template", None), p.pop("look", None)
    for p in posters:
        if p.get("image") and not Path(p["image"]).exists():
            p["image"] = None
    render(posters, out_dir, work)
    print(f"\n{len(posters)} posters in {out_dir}")


if __name__ == "__main__":
    main()
