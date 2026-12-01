"""Renderer adapter for TPF posters: "html" (tpf_render, the default) or "editor" (editor templates via tpf/editor_render).

    render(posters, out_dir, base, names=None, engine=None, templates=None)

engine: argument, else env TPF_RENDERER, else "html". With "editor", any poster that fails (exception, errors from
the page, no headline region) is re-rendered with the HTML renderer and logged with the reason. Every result has
"engine": "editor" or "html".

Every rendered file is then re-encoded in place by tpf.encode.encode_instagram (1080x1350, light unsharp mask,
sRGB, MozJPEG or Pillow fallback) at quality env TPF_JPEG_QUALITY (default 88). Each result gains "encoded":
{path, bytes, width, height, sha256, encoder}.
"""
import os
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))

import tpf.tpf_render as tpf_render  # noqa: E402
from tpf.encode import DEFAULT_QUALITY, encode_instagram  # noqa: E402

ENGINES = ("html", "editor")


def _encode(results):
    quality = int(os.environ.get("TPF_JPEG_QUALITY") or DEFAULT_QUALITY)
    for r in results:
        if r.get("file"):
            r["encoded"] = encode_instagram(r["file"], r["file"], quality=quality)
    return results


def _html(posters, out_dir, base, names):
    res = tpf_render.render(posters, out_dir, base, names)
    for r in res:
        r["engine"] = "html"
    return res


def render(posters, out_dir, base, names=None, engine=None, templates=None):
    return _encode(_render(posters, out_dir, base, names, engine, templates))


def _render(posters, out_dir, base, names=None, engine=None, templates=None):
    engine = (engine or os.environ.get("TPF_RENDERER") or "html").strip().lower()
    if engine not in ENGINES:
        raise ValueError(f"unknown renderer {engine!r} (use html or editor)")
    out_dir, base = Path(out_dir), Path(base)
    if engine == "html":
        return _html(posters, out_dir, base, names)

    import tpf.editor_render as editor_render

    try:
        got = editor_render.render(posters, out_dir, base, names=names, templates=templates, collect_errors=True)
    except Exception as e:  # browser or template loading failed: every poster goes to the HTML renderer
        print(f"editor renderer unavailable, fell back to html for all posters: {e}")
        return _html(posters, out_dir, base, names)

    results, redo = [], []
    for i, r in enumerate(got):
        reason = r.get("error")
        if not reason and not (r.get("regions") or {}).get("headline"):
            reason = "no headline on the rendered poster"
        if reason:
            print(f"poster {i + 1} fell back to html: {reason}")
            redo.append(i)
        results.append(r)
    if redo:
        fallback = _html([posters[i] for i in redo], out_dir,
                         base, [names[i] for i in redo] if names else [f"{i + 1:02d}" for i in redo])
        for i, r in zip(redo, fallback):
            results[i] = r
    return results
