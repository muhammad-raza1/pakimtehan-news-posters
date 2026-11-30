"""Render news posters with the editor's live templates and publish them to the editor's Posters API.

    python tpf/news_to_editor.py                          # 8 newest posters from the production Worker (read-only)
    python tpf/news_to_editor.py --json tpf/samples/news-today.json --limit 4
    python tpf/news_to_editor.py --dry-run                # render only, upload nothing

Stories come from the production posters Worker (read only, the same reader as tpf/make_tpf.py) or a JSON list.
Templates come from the editor (GET /api/export). Each JPEG is POSTed to /api/posters with the slimmed story.
Renders go to tpf/out/news-to-editor/ (gitignored). Tokens are never printed.

Env: TPF_EDITOR_URL (default http://127.0.0.1:8790), TPF_EDITOR_TOKEN (else API_TOKEN from editor/.dev.vars).
"""
import argparse
import base64
import json
import os
import re
import sys
import urllib.error
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
sys.path.insert(0, str(ROOT))

import tpf.editor_render as er  # noqa: E402
import tpf.make_tpf as mk  # noqa: E402  (from_worker: read-only Worker reader shared with make_tpf)
import tpf.renderer as renderer  # noqa: E402

DEFAULT_EDITOR = "http://127.0.0.1:8790"
OUT = ROOT / "tpf" / "out" / "news-to-editor"
DEV_VARS = ROOT / "editor" / ".dev.vars"
MAX_IMAGE_BYTES = 3 * 1024 * 1024


def read_dev_var(path, key):
    for line in Path(path).read_text(encoding="utf-8").splitlines():
        m = re.match(rf"^\s*{re.escape(key)}\s*=\s*(.*?)\s*$", line)
        if m:
            return m.group(1).strip().strip('"').strip("'")
    return None


def api_token(dev_vars=None):
    """TPF_EDITOR_TOKEN, else API_TOKEN from the editor's .dev.vars. Raises RuntimeError when neither exists."""
    tok = os.environ.get("TPF_EDITOR_TOKEN")
    if tok:
        return tok
    path = Path(dev_vars or os.environ.get("TPF_DEV_VARS") or DEV_VARS)
    tok = read_dev_var(path, "API_TOKEN") if path.is_file() else None
    if not tok:
        raise RuntimeError("no editor token: set TPF_EDITOR_TOKEN or API_TOKEN in editor/.dev.vars")
    return tok


def slim_story(p):
    """Story for the Posters API: no base64 or data: blobs, no local photo path. A photo URL is kept as image_url."""
    out = {}
    for k, v in p.items():
        if k in ("image", "photo"):
            if isinstance(v, str) and re.match(r"^https?://", v):
                out["image_url"] = v
            continue
        if isinstance(v, str) and (v.startswith("data:") or len(v) > 4000):
            continue
        out[k] = v
    return out


def upload_poster(editor, token, story, template_id, template_name, engine, jpeg_path, timeout=120):
    raw = Path(jpeg_path).read_bytes()
    if len(raw) > MAX_IMAGE_BYTES:
        raise ValueError(f"image is {len(raw)} bytes (max 3 MB)")
    body = {"story": story, "template_id": template_id, "template_name": template_name, "engine": engine,
            "image": "data:image/jpeg;base64," + base64.b64encode(raw).decode("ascii")}
    req = urllib.request.Request(editor.rstrip("/") + "/api/posters", data=json.dumps(body).encode("utf-8"),
                                 method="POST", headers={"Authorization": "Bearer " + token,
                                                         "Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return json.load(r)
    except urllib.error.HTTPError as e:
        raise RuntimeError(f"HTTP {e.code} {e.read()[:200].decode('utf-8', 'replace')}") from e


def load_json_stories(src, limit):
    src = Path(src)
    posters = json.loads(src.read_text(encoding="utf-8"))[:limit]
    for p in posters:  # photo paths in a JSON file are relative to that file (as make_tpf does)
        img = p.get("image")
        if img and "://" not in img:
            cand = (src.parent / img).resolve()
            p["image"] = str(cand) if cand.is_file() else None
    return posters


def run(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--json", help="stories from a JSON list instead of the production Worker")
    ap.add_argument("--limit", type=int, default=8)
    ap.add_argument("--editor", help=f"editor URL (default TPF_EDITOR_URL or {DEFAULT_EDITOR})")
    ap.add_argument("--dry-run", action="store_true", help="render only, upload nothing")
    ap.add_argument("--out", default=str(OUT), help="render output folder (default tpf/out/news-to-editor)")
    args = ap.parse_args(argv)

    editor = (args.editor or os.environ.get("TPF_EDITOR_URL") or DEFAULT_EDITOR).rstrip("/")
    os.environ.setdefault("TPF_EDITOR_URL", editor)
    try:
        token = api_token()
    except RuntimeError as e:
        print(e, file=sys.stderr)
        return 2
    os.environ.setdefault("TPF_EDITOR_TOKEN", token)
    try:
        templates = er.load_templates(editor)
    except Exception as e:
        print(f"cannot load editor templates from {editor}: {e}", file=sys.stderr)
        return 2

    out = Path(args.out)
    photos = out / "photos"
    photos.mkdir(parents=True, exist_ok=True)
    try:
        if args.json:
            posters, base, source = load_json_stories(args.json, args.limit), Path(args.json).resolve().parent, args.json
        else:
            posters, base, source = mk.from_worker(photos, args.limit), photos, "production posters Worker (read-only)"
    except Exception as e:
        print(f"cannot read stories from {args.json or 'the production Worker'}: {e}", file=sys.stderr)
        return 2
    if not posters:
        print(f"no stories from {source}", file=sys.stderr)
        return 1
    print(f"{len(posters)} stories from {source}; editor {editor}; {len(templates)} templates")

    names = [f"{i + 1:02d}" for i in range(len(posters))]
    results = renderer.render(posters, out / "render", base, names=names, engine="editor", templates=templates)
    names_by_id = {t["id"]: t["name"] for t in templates}
    rendered = uploaded = 0
    for p, r in zip(posters, results):
        headline = (p.get("headline") or "")[:90]
        if r.get("error") or not r.get("file"):
            print(f"[failed] {headline}  {r.get('error', '')}")
            continue
        rendered += 1
        tid, engine = r["template"], r["engine"]
        if args.dry_run:
            print(f"[{engine}] {tid}  {headline}  (dry run)")
            continue
        try:
            res = upload_poster(editor, token, slim_story(p), tid, names_by_id.get(tid, tid), engine, r["file"])
            uploaded += 1
            print(f"[{engine}] {tid}  {headline}  -> {res.get('id')}")
        except Exception as e:
            print(f"[upload failed] {headline}  {e}")
    print(f"rendered {rendered}/{len(posters)}; " + ("dry run, nothing uploaded" if args.dry_run else f"uploaded {uploaded}"))
    if args.dry_run:
        return 0 if rendered else 1
    return 0 if uploaded else 1


if __name__ == "__main__":
    sys.exit(run())
