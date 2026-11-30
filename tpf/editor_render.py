"""Render TPF posters from editor templates (Fabric JSON) with the SAME fill.js the editor preview uses.

No server and no build step: Playwright routes http://tpf-editor.local/** to editor/public (render.html, shared/fill.js),
editor/public/vendor or node_modules (fabric), assets/fonts (generated fonts.css) and tpf/assets (logos).
Same return shape as tpf_render.render(): [{file, template, regions, headline, source, engine}].

    from tpf.editor_render import render, load_templates
    render(posters, out_dir, base, templates=load_templates("https://.../api/export"))

Env: TPF_EDITOR_URL + TPF_EDITOR_TOKEN are needed only when a template references /uploads/... images
(or when `templates` is a URL). Errors raise EditorRenderError; tpf/renderer.py falls back to the HTML renderer.
"""
import base64
import io
import json
import os
import re
import sys
import urllib.request
from collections import Counter
from pathlib import Path
from urllib.parse import urlparse

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
sys.path.insert(0, str(ROOT))

from PIL import Image, ImageFilter, ImageOps  # noqa: E402
from playwright.sync_api import sync_playwright  # noqa: E402
from render import JPEG_OPTS, launch_chromium  # noqa: E402

ORIGIN = "http://tpf-editor.local"
EDITOR_DIR = ROOT / "editor"
PUBLIC = EDITOR_DIR / "public"
FABRIC_CANDIDATES = [PUBLIC / "vendor" / "fabric.mjs", EDITOR_DIR / "node_modules" / "fabric" / "dist" / "index.min.mjs"]
FONT_DIR = ROOT / "assets" / "fonts"
ASSET_DIR = HERE / "assets"
SEED_PATH = Path(os.environ.get("TPF_SEED_PATH") or EDITOR_DIR / "seed" / "seeds.json")
PHOTO_MAX_PX = 2000
PER_POSTER_TIMEOUT_MS = 30000
CONTENT_TYPES = {".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
                 ".mjs": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".woff2": "font/woff2",
                 ".png": "image/png", ".jpg": "image/jpeg", ".json": "application/json"}


class EditorRenderError(RuntimeError):
    pass


# ---------- templates ----------

def slugify(text):
    return re.sub(r"[^a-z0-9]+", "-", str(text or "").lower()).strip("-") or "template"


def _normalize(rec):
    name = rec.get("name") or rec.get("id") or "template"
    meta = rec.get("meta") or {}
    js = rec.get("json")
    if isinstance(meta, str):
        meta = json.loads(meta or "{}")
    if isinstance(js, str):
        js = json.loads(js)
    if not isinstance(js, dict) or not isinstance(js.get("objects"), list):
        raise EditorRenderError(f"template {name!r} has no Fabric objects")
    return {"id": rec.get("id") or slugify(name), "name": name, "meta": meta, "json": js}


def _get_json(url, token=None):
    headers = {"User-Agent": "tpf-editor-render"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    req = urllib.request.Request(url, headers=headers)
    with urllib.request.urlopen(req, timeout=60) as r:
        return json.load(r)


def load_templates(source=None):
    """Templates from the editor URL (/api/export), a JSON file (export list) or editor/seed/seeds.json (default)."""
    if source and re.match(r"^https?://", source):
        url = source.rstrip("/")
        if not url.endswith("/api/export"):
            url += "/api/export"
        data = _get_json(url, os.environ.get("TPF_EDITOR_TOKEN"))
    else:
        data = json.loads(Path(source or SEED_PATH).read_text(encoding="utf-8"))
    if not isinstance(data, list):
        raise EditorRenderError("templates source must be a JSON list")
    return [_normalize(r) for r in data]


def choose_template(story, templates, used=None):
    """The editor template for a story, mirroring tpf_render.choose(): quote -> quote, figure -> stat, photo -> photo
    designs (breaking first for breaking stories), no photo -> text-only designs. Rotates by least-used.
    An explicit story["template"] (id or name) is honoured when it fits the story."""
    used = used if used is not None else Counter()
    has_photo = bool(story.get("image") or story.get("photo"))
    stat = story.get("stat") if isinstance(story.get("stat"), dict) else {}
    want = None
    if str(story.get("quote") or "").strip():
        want = "quote"
    elif stat.get("value") or story.get("stat_value"):
        want = "stat"

    def use_for(t):
        return t["meta"].get("use_for") or "any"

    def photo_ok(t):
        if t["meta"].get("needs_photo") and not has_photo:
            return False
        return not (has_photo and use_for(t) == "no_photo")

    if want:
        base = [t for t in templates if use_for(t) == want and photo_ok(t)]
    else:
        base = [t for t in templates if use_for(t) not in ("quote", "stat") and photo_ok(t)]
    if not base:
        raise EditorRenderError(f"no editor template fits this story (quote={bool(want == 'quote')}, photo={has_photo})")
    explicit = story.get("template")
    for t in base:
        if explicit and explicit in (t["id"], t["name"]):
            return t
    cands = base
    if not want:
        if has_photo and story.get("breaking"):
            cands = [t for t in base if use_for(t) == "breaking"] or base
        elif not has_photo:
            cands = [t for t in base if use_for(t) == "no_photo"] or base
    index = {t["id"]: i for i, t in enumerate(templates)}
    return min(cands, key=lambda t: (used[t["id"]], index[t["id"]]))


# ---------- images ----------

def _downscale(raw):
    """Image bytes -> data: URL (<= PHOTO_MAX_PX long side). Alpha images stay PNG, the rest JPEG q90."""
    im = ImageOps.exif_transpose(Image.open(io.BytesIO(raw)))
    im.thumbnail((PHOTO_MAX_PX, PHOTO_MAX_PX), Image.LANCZOS)
    buf = io.BytesIO()
    if im.mode in ("RGBA", "LA") or (im.mode == "P" and "transparency" in im.info):
        im.save(buf, "PNG", optimize=True)
        mime = "image/png"
    else:
        im.convert("RGB").save(buf, "JPEG", quality=90, optimize=True)
        mime = "image/jpeg"
    return f"data:{mime};base64," + base64.b64encode(buf.getvalue()).decode("ascii")


def _editor_fetch(path):
    url = os.environ.get("TPF_EDITOR_URL", "").rstrip("/")
    if not url:
        raise EditorRenderError(f"template uses {path} but TPF_EDITOR_URL is not set")
    req = urllib.request.Request(url + path, headers={"Authorization": f"Bearer {os.environ.get('TPF_EDITOR_TOKEN', '')}",
                                                      "User-Agent": "tpf-editor-render"})
    with urllib.request.urlopen(req, timeout=60) as r:
        return r.read()


def _resolve_image(src, base, cache):
    """Story photo (local path against base, http(s) URL or data URL) -> data URL, or None when the file is missing."""
    if not src:
        return None
    if src in cache:
        return cache[src]
    if src.startswith("data:"):
        out = src
    elif re.match(r"^https?://", src):
        req = urllib.request.Request(src, headers={"User-Agent": "tpf-editor-render"})
        with urllib.request.urlopen(req, timeout=60) as r:
            out = _downscale(r.read())
    else:
        p = Path(src)
        p = p if p.is_absolute() else Path(base) / p
        if not p.is_file():
            return None
        out = _downscale(p.read_bytes())
    cache[src] = out
    return out


def _inline_uploads(js, cache):
    """Replace /uploads/... image sources in a template with data URLs fetched from the editor."""
    js = json.loads(json.dumps(js))
    for o in js.get("objects", []):
        src = o.get("src") or ""
        if src.startswith("/uploads/"):
            if src not in cache:
                cache[src] = _downscale(_editor_fetch(src))
            o["src"] = cache[src]
    return js


# ---------- served files ----------

def font_family(raw):
    """'PlayfairDisplay' -> 'Playfair Display', 'DMSerifDisplay' -> 'DM Serif Display' (same rule as the backend build)."""
    return re.sub(r"(?<=[a-z])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])", " ", raw)


_FONT_RE = re.compile(r"^(?P<fam>[A-Za-z0-9]+)-(?P<w>\d{3})-(?P<s>normal|italic)\.woff2$")


def font_css():
    rules = []
    for f in sorted(FONT_DIR.glob("*.woff2")):
        m = _FONT_RE.match(f.name)
        if not m:
            continue
        rules.append(
            '@font-face { font-family: "%s"; font-style: %s; font-weight: %s; font-display: block; '
            'src: url(/fonts/%s) format("woff2"); }' % (font_family(m["fam"]), m["s"], int(m["w"]), f.name))
    return "\n".join(rules) + "\n"


def _fabric_path():
    for p in FABRIC_CANDIDATES:
        if p.is_file():
            return p
    return None


def _file_in(root, rel):
    p = (root / rel.lstrip("/")).resolve()
    if not p.is_relative_to(root.resolve()) or not p.is_file():
        return 404, "text/plain; charset=utf-8", b"not found"
    return 200, CONTENT_TYPES.get(p.suffix, "application/octet-stream"), p.read_bytes()


def serve(path):
    """(status, content-type, body) for a path on the fake origin. Unknown paths are 404."""
    if path == "/render.html":
        return _file_in(PUBLIC, "render.html")
    if path.startswith("/shared/"):
        return _file_in(PUBLIC, path)
    if path == "/vendor/fabric.mjs":
        f = _fabric_path()
        return (200, CONTENT_TYPES[".mjs"], f.read_bytes()) if f else (404, "text/plain; charset=utf-8", b"fabric missing")
    if path == "/fonts/fonts.css":
        return 200, CONTENT_TYPES[".css"], font_css().encode("utf-8")
    m = re.fullmatch(r"/fonts/([A-Za-z0-9-]+\.woff2)", path)
    if m:
        return _file_in(FONT_DIR, m.group(1))
    m = re.fullmatch(r"/assets/(tpf-logo-[a-z]+\.png)", path)
    if m:
        return _file_in(ASSET_DIR, m.group(1))
    return 404, "text/plain; charset=utf-8", b"not found"


def _handle(route, request):
    status, ctype, body = serve(urlparse(request.url).path)
    route.fulfill(status=status, content_type=ctype, body=body, headers={"Cache-Control": "no-store"})


# ---------- render ----------

_CALL_JS = """([t, s, ms]) => Promise.race([
  window.renderPoster(t, s),
  new Promise((_, rej) => setTimeout(() => rej(new Error('render timed out')), ms))])"""


def _open_page(browser):
    page = browser.new_page(viewport={"width": 1080, "height": 1350}, device_scale_factor=1)
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.route(f"{ORIGIN}/**", _handle)
    page.goto(f"{ORIGIN}/render.html", wait_until="load")
    try:
        page.wait_for_function("() => window.renderReady !== undefined", timeout=30000)
    except Exception as e:
        raise EditorRenderError(f"render page did not load: {e}; {errors[:3]}") from e
    if page.evaluate("() => window.renderReady") is not True:
        raise EditorRenderError(f"render page failed: {page.evaluate('() => window.renderError')}")
    return page


def _sharpen(img):
    return img.filter(ImageFilter.UnsharpMask(radius=1.2, percent=60, threshold=2))


def _prepare_story(p, base, cache):
    story = dict(p)
    src = p.get("image") or p.get("photo")
    story.pop("photo", None)
    story["image"] = None
    if src:
        try:
            story["image"] = _resolve_image(src, base, cache)
        except Exception as e:
            raise EditorRenderError(f"photo {src!r} could not be loaded: {e}") from e
    return story


def _render_one(page, p, story, t, name, out_dir):
    try:
        res = page.evaluate(_CALL_JS, [_inline_uploads(t["json"], _CACHE), story, PER_POSTER_TIMEOUT_MS])
    except Exception as e:
        raise EditorRenderError(f"{t['id']}: {str(e).splitlines()[0]}") from e
    if res.get("errors"):
        raise EditorRenderError(f"{t['id']}: {'; '.join(res['errors'])}")
    if not res.get("png"):
        raise EditorRenderError(f"{t['id']}: no image produced")
    img = Image.open(io.BytesIO(base64.b64decode(res["png"].split(",", 1)[1]))).convert("RGB")
    out = out_dir / f"{name}-{slugify(t['name'])}.jpg"
    _sharpen(img).save(out, "JPEG", **JPEG_OPTS)
    print(f"rendered {out.name}")
    return {"file": str(out), "template": t["id"], "regions": res.get("regions") or {},
            "headline": p.get("headline"), "source": p.get("source"), "engine": "editor"}


_CACHE = {}


def render(posters, out_dir, base, names=None, templates=None, collect_errors=False):
    """Render each poster to out_dir/<name>-<template id>.jpg with the editor templates. One browser per batch.
    collect_errors=True: a failed poster is returned as {"error": ..., "file": None} instead of raising."""
    out_dir = Path(out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    base = Path(base)
    # templates: list of records, or a source (editor URL / export file path) for load_templates, or None = seeds
    tpls = load_templates(str(templates) if templates else None) if templates is None or isinstance(templates, (str, Path)) else templates
    tpls = [_normalize(t) for t in tpls]
    if not tpls:
        raise EditorRenderError("no editor templates to render with")
    used, results = Counter(), []
    _CACHE.clear()
    with sync_playwright() as pw:
        browser = launch_chromium(pw)
        try:
            page = _open_page(browser)
            for i, p in enumerate(posters):
                name = names[i] if names else f"{i + 1:02d}"
                try:
                    story = _prepare_story(p, base, _CACHE)
                    t = choose_template(story, tpls, used)
                    used[t["id"]] += 1
                    results.append(_render_one(page, p, story, t, name, out_dir))
                except Exception as e:
                    if not collect_errors:
                        raise
                    results.append({"error": str(e), "file": None, "template": None, "regions": {}, "engine": "editor",
                                    "headline": p.get("headline"), "source": p.get("source")})
                    print(f"editor render failed for {name}: {e}")
        finally:
            browser.close()
    return results
