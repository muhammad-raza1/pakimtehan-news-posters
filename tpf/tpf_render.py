"""Render The Prime Feed (TPF) posters (1080x1350) from stories the Pak Imtehan run already wrote and fact-checked.

Same input and same return shape as render.render(), so build.py, edit.py and make_tpf.py share one renderer.
Palette from the logo: black, white, silver and the TPF red. No AI is called here.

A poster's look = LAYOUT (tpf/templates/<layout>.html) + SKIN (colours, photo treatment) + FONT (headline type):
18 TPF layouts x 8 skins x 6 fonts, plus TPF copies of every Pak Imtehan design (tpf/templates/pi/). The chooser spreads a run over as many layouts as possible and avoids the looks used
in recent runs (`recent`, kept in the Worker state `recent_tpf_looks`), so the feed looks different every hour.
"""
import io
import random
import re
from collections import Counter
from pathlib import Path

import yaml
from jinja2 import Environment, FileSystemLoader, select_autoescape
from PIL import Image
from playwright.sync_api import sync_playwright

from render import JPEG_OPTS, headline_html, launch_chromium, to_uri

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent

# layout -> what the story must have: "photo", "quote", "stat", "points" (2+ key points). Order = dashboard order.
LAYOUTS = {
    "tpf-breaking": {"photo"}, "tpf-cover": {"photo"}, "tpf-light": set(), "tpf-type": set(),
    "tpf-quote": {"quote"}, "tpf-stat": {"stat"},
    "tpf-frame": {"photo"}, "tpf-band": {"photo"}, "tpf-circle": {"photo"},
    "tpf-base": {"photo"}, "tpf-mosaic": {"photo", "points"}, "tpf-stat-photo": {"stat", "photo"},
    "tpf-quote-photo": {"quote", "photo"}, "tpf-newsprint": set(), "tpf-index": {"points"},
    "tpf-ticker": set(), "tpf-sidebar": set(), "tpf-minimal": set(), "tpf-quote-solemn": {"quote", "photo"},
    "tpf-gazette": set(),
}
# Layouts made for a short headline (they set it very large).
SHORT_ONLY = {"tpf-ticker": 90, "tpf-minimal": 110, "tpf-type": 140}
# Every Pak Imtehan design, recoloured for TPF by tpf/port_pi.py (tpf/templates/pi/). They keep their own colour theme,
# so the skin and font of the look do not apply to them. Id = "tpf-pi-<Pak Imtehan catalog id>".
# Client rules for TPF: no repeated designs in other colours (one colour version per layout), and these are out:
# quote cards (tpf-quote-solemn replaces them), explainer circles, the light statement, the old newspaper (tpf-gazette replaces it).
PI_SKIP = {"quote-blue", "quote-navy", "circle-navy", "circle-deep", "newspaper",
           "bold-navy", "bold-ice", "statement-ice", "data-navy", "data-ice", "notes-sky", "notes-blue",
           "cover-navy", "dossier-ice", "tech-blue", "notebook-sky",
           "sports-navy", "fuel-navy", "weather-night", "menu-navy"}
PI = {f"tpf-pi-{t['id']}": t for t in
      yaml.safe_load((ROOT / "templates" / "catalog.yaml").read_text(encoding="utf-8"))["templates"] if t["id"] not in PI_SKIP}
for _id, _t in PI.items():
    LAYOUTS[_id] = ({"photo"} if _t.get("photo") == "required" else set()) | {"stat" if n == "stat" else "quote" for n in _t.get("needs") or []}
    if _t.get("chars"):
        SHORT_ONLY[_id] = _t["chars"][1] + 20
DESIGNS = list(LAYOUTS)
NEEDS_PHOTO = {t for t, need in LAYOUTS.items() if "photo" in need}
_WORDS = {"blue": "red", "Blue": "Red", "navy": "black", "Navy": "Black", "sky": "silver", "ice": "light"}


def label(layout):
    """Name shown in the dashboard's design list."""
    if layout in PI:
        return "TPF " + re.sub(r"[A-Za-z]+", lambda m: _WORDS.get(m.group(0), m.group(0)), PI[layout]["label"])
    return "TPF " + layout[4:].replace("-", " ").title()
SKINS = {  # id -> dark background (white logo)?
    "noir": True, "paper": False, "crimson": True, "silver": False,
    "colour": True, "white": False, "graphite": True, "blood": True,
}
FONTS = ["condensed", "heavy", "serif", "editorial", "grotesk", "oswald"]
# Posters made before the skins existed keep their old look when an admin edits them.
LEGACY = {"tpf-type": "crimson", "tpf-light": "paper"}
RECENT_KEEP = 150   # looks remembered across runs (about 10 hourly runs of 15 posters)

env = Environment(loader=FileSystemLoader(HERE / "templates"), autoescape=select_autoescape(["html"]))
env.filters["head"] = lambda items, n: list(items or [])[:n]

REGIONS_JS = """() => {
  const out = {};
  document.querySelectorAll('[data-field]').forEach(el => {
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return;
    const k = el.dataset.field, o = out[k];
    out[k] = o ? [Math.min(o[0], r.left), Math.min(o[1], r.top), Math.max(o[2], r.right), Math.max(o[3], r.bottom)] : [r.left, r.top, r.right, r.bottom];
  });
  return Object.fromEntries(Object.entries(out).map(([k, v]) => [k, [Math.round(Math.max(0, v[0])), Math.round(Math.max(0, v[1])), Math.round(Math.min(1080, v[2]) - Math.max(0, v[0])), Math.round(Math.min(1350, v[3]) - Math.max(0, v[1]))]]));
}"""


def _has(p, has_photo):
    return {"photo": has_photo, "quote": bool((p.get("quote") or "").strip()),
            "stat": bool((p.get("stat") or {}).get("value")), "points": len(p.get("key_points") or []) >= 2}


def meets(layout, p, has_photo):
    """The story has what the layout needs (photo, quote, figure, key points)."""
    have = _has(p, has_photo)
    return all(have[n] for n in LAYOUTS[layout])


def fits(layout, p, has_photo):
    """meets() and, for the very-large-type layouts, a short enough headline (automatic choice only)."""
    if not meets(layout, p, has_photo):
        return False
    return len(p.get("headline") or "") <= SHORT_ONLY.get(layout, 10_000)


def _key(look):
    return f"{look['layout']}|{look['skin']}|{look['font']}"


def choose_look(p, has_photo, used=None, recent=(), rng=None):
    """Pick layout, skin and font for one story.

    `used` counts what this run already picked (Counter of "layout:x", "skin:x", "font:x", and full keys);
    `recent` is the list of "layout|skin|font" keys from earlier runs, oldest first. Least used wins, ties are random,
    and a figure, a quote or breaking news pulls its own layouts forward without forcing them."""
    used = used if used is not None else Counter()
    rng = rng or random.Random()
    recent = list(recent)
    age = {}   # how recently each part was used in earlier runs: 1.0 = last poster, 0.63 = 15 posters ago (one run)
    for i, k in enumerate(recent):
        w = 0.97 ** (len(recent) - 1 - i)
        for part, v in zip(("layout", "skin", "font"), k.split("|")):
            age[(part, v)] = age.get((part, v), 0) + w
    have = _has(p, has_photo)
    layouts = [t for t in DESIGNS if fits(t, p, has_photo)]
    # topic-desk designs (sports, fuel, weather, restaurants) carry only their own topic, and always win it
    layouts = [t for t in layouts if not (t in PI and PI[t].get("exclusive") and p.get("category") not in PI[t]["categories"])]
    own = [t for t in layouts if t in PI and PI[t].get("exclusive")]
    layouts = own or layouts or ["tpf-light"]

    def score(part, v, bonus=0.0):
        return used[f"{part}:{v}"] * 10 + 3 * age.get((part, v), 0) - bonus + rng.random() * 0.8

    def bonus(t):
        b = 0.0
        if have["quote"] and t in ("tpf-quote", "tpf-quote-photo", "tpf-quote-solemn"):
            b += 0.8
        if have["stat"] and t in ("tpf-stat", "tpf-stat-photo"):
            b += 0.8
        if p.get("breaking") and t in ("tpf-breaking", "tpf-band", "tpf-ticker"):
            b += 0.6
        if has_photo and t not in NEEDS_PHOTO:
            b -= 0.6   # a photo should usually be seen
        return b

    layout = min(layouts, key=lambda t: score("layout", t, bonus(t)))
    skin = min(SKINS, key=lambda s: score("skin", s))
    font = min(FONTS, key=lambda f: score("font", f))
    look = {"layout": layout, "skin": skin, "font": font}
    tries = 0
    while (_key(look) in recent[-RECENT_KEEP:] or used[_key(look)]) and tries < 20:   # never repeat a whole look
        look["skin"], look["font"] = rng.choice(list(SKINS)), rng.choice(FONTS)
        tries += 1
    return look


def choose(p, has_photo, used=None, recent=()):
    """The layout only (kept for edit.py's "Best fit (automatic)")."""
    return choose_look(p, has_photo, used, recent)["layout"]


def look_for(p, has_photo, used=None, recent=(), rng=None):
    """The look to render: the poster's own when it still fits, else a new one.
    An admin can set `template` (layout) by hand; the skin and font are kept."""
    t = p.get("template")
    look = p.get("look") if isinstance(p.get("look"), dict) else None
    if t not in LAYOUTS or not meets(t, p, has_photo):   # unset, unknown, or e.g. the photo was removed
        new = choose_look(p, has_photo, used, recent, rng)
        if look and look.get("skin") in SKINS and look.get("font") in FONTS:
            new.update(skin=look["skin"], font=look["font"])
        return new
    if look and look.get("skin") in SKINS and look.get("font") in FONTS:
        return {"layout": t, "skin": look["skin"], "font": look["font"]}
    return {"layout": t, "skin": LEGACY.get(t, "noir"), "font": "condensed"}   # poster from before the skins


def html_for(p, look, base: Path):
    data = dict(p, headline_html=headline_html(p), image=to_uri(p.get("image"), base))
    if look["layout"] in PI:   # a recoloured Pak Imtehan design: its own theme, no exam (syllabus) tags
        entry = PI[look["layout"]]
        data.update(syllabus=[], edition="", why="")
        return env.get_template(f"pi/{entry['layout']}.html").render(p=data, root=ROOT.as_uri(), theme=entry.get("theme"))
    assets = ROOT.as_uri() + "/tpf/assets"
    dark = SKINS[look["skin"]]
    return env.get_template(f"{look['layout']}.html").render(
        p=data, look=look, root=ROOT.as_uri(),
        logo=f"{assets}/tpf-logo-{'white' if dark else 'black'}.png", logo_w=f"{assets}/tpf-logo-white.png", logo_k=f"{assets}/tpf-logo-black.png",
        logo_ghost=f"{assets}/tpf-logo-{'black' if look['skin'] in ('crimson', 'blood') or not dark else 'white'}.png")


def render(posters, out_dir: Path, base: Path, names=None, recent=None):
    """Render each poster to out_dir/<name>-<layout>.jpg. `names` gives each file's prefix (default 01, 02, ...).
    `recent`: list of looks from earlier runs; the new looks are appended to it (the caller saves it)."""
    out_dir.mkdir(parents=True, exist_ok=True)
    recent = recent if recent is not None else []
    used, results = Counter(), []
    with sync_playwright() as pw:
        browser = launch_chromium(pw)
        page = browser.new_page(viewport={"width": 1080, "height": 1350}, device_scale_factor=1)
        for i, p in enumerate(posters):
            look = look_for(p, bool(p.get("image")), used, recent)
            for part in ("layout", "skin", "font"):
                used[f"{part}:{look[part]}"] += 1
            used[_key(look)] += 1
            recent.append(_key(look))
            t = look["layout"]
            name = names[i] if names else f"{i + 1:02d}"
            hp = out_dir / f"{name}-{t}.html"
            hp.write_text(html_for(p, look, base), encoding="utf-8")
            page.goto(hp.as_uri(), wait_until="networkidle")
            page.wait_for_selector("body[data-ready='1']", timeout=15000)
            regions = page.evaluate(REGIONS_JS)
            img = out_dir / f"{name}-{t}.jpg"
            Image.open(io.BytesIO(page.screenshot(type="png"))).convert("RGB").save(img, "JPEG", **JPEG_OPTS)
            hp.unlink()
            results.append({"file": str(img), "template": t, "look": look, "regions": regions,
                            **{k: p.get(k) for k in ("headline", "source")}})
            print(f"rendered {img.name}  ({look['skin']}, {look['font']})")
        browser.close()
    del recent[:-RECENT_KEEP]
    return results
