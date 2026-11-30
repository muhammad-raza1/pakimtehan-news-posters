"""Generate editor/seed/seeds.json: the six TPF designs (tpf/templates/*.html) as Fabric 6.9.1 canvas JSON, plus one
text-only light variant. Each record gets a `thumb` (270 px JPEG data URL) rendered by the editor renderer itself.

    python editor/seed/build_seeds.py                 # rewrites editor/seed/seeds.json (with thumbs)
    python editor/seed/build_seeds.py --no-thumbs     # faster, thumb = ''
    python editor/seed/build_seeds.py --out X.json    # write elsewhere

Coordinates and sizes come from tpf/templates/tpf.css and each tpf-*.html (1080x1350). Fabric has no flow layout, so
each text block is placed where the HTML puts it (top, or bottom for blocks that sit at the foot), and fitText() shrinks
anything taller than its maxHeight. Pills (kicker labels) are Textboxes with bgFill/bgPadX/bgPadY, drawn by fill.js
syncPills(), padded like the HTML .pill (13px 22px). Logos are Images at their natural size, scaled to the CSS height.
"""
import argparse
import base64
import io
import json
import os
import sys
import tempfile
from pathlib import Path

from PIL import Image

HERE = Path(__file__).resolve().parent
REPO = Path(os.environ.get("TPF_REPO_ROOT") or HERE.parents[1])
sys.path.insert(0, str(REPO))
ASSETS = REPO / "tpf" / "assets"
OUT = HERE / "seeds.json"

WHITE, BLACK, RED, SILVER, PAPER = "#ffffff", "#050505", "#e5192d", "#c7c7c7", "#f4f4f2"
VERSION = "6.9.1"
PILL = (RED, 22, 13)  # HTML .pill: red box, padding 13px 22px
THUMB_PX, THUMB_MAX_BYTES = 270, 40_000
SAMPLE_TEXT = {  # placeholder text shown in the editor until a story fills the field
    "headline": "Headline", "kicker": "Kicker", "summary": "Summary text", "date": "12 Nov 2026", "source": "Dawn",
    "credit": "Photo credit", "quote": "Quote text", "speaker": "Speaker", "stat_value": "48%", "stat_label": "Figure label",
    "key_point_1": "Key point one", "key_point_2": "Key point two", "key_point_3": "Key point three",
}


def obj(kind, **kw):
    base = {"type": kind, "version": VERSION, "originX": "left", "originY": "top", "left": 0, "top": 0, "angle": 0,
            "opacity": 1, "scaleX": 1, "scaleY": 1, "flipX": False, "flipY": False, "skewX": 0, "skewY": 0,
            "stroke": None, "strokeWidth": 0, "shadow": None, "visible": True}
    base.update(kw)
    return base


def text(name, field, left, top, width, size, *, font="Inter", weight=400, style="normal", fill=WHITE, lh=1.1,
         align="left", case="", char=0, maxh=0, minf=None, text_value=None, pill=None, prefix="", origin_y="top", hl=None):
    """A Fabric Textbox. A bound text (field) shrinks from designFontSize to minFontSize to fit maxHeight.
    pill=(colour, padX, padY): a padded box behind the text (fill.js syncPills draws it)."""
    value = text_value if text_value is not None else (prefix + SAMPLE_TEXT.get(field, name) if field else None)
    o = obj("Textbox", left=left, top=top, width=width, height=maxh or round(size * lh, 1), text=value or name,
            fontSize=size, fontFamily=font, fontWeight=weight, fontStyle=style, lineHeight=lh, fill=fill,
            textAlign=align, charSpacing=char, styles={}, originY=origin_y, name=name)
    if field:
        o.update(field=field, prefix=prefix, suffix="", designFontSize=size, minFontSize=minf if minf is not None else round(size * 0.6),
                 maxHeight=maxh, textCase=case, hideIfEmpty=True, highlightFill=hl[0] if hl else "", highlightBg=hl[1] if hl else "")
    if pill:
        o.update(bgFill=pill[0], bgPadX=pill[1], bgPadY=pill[2], bgRadius=0)
    return o


def rect(name, left, top, width, height, fill, *, field="", grad=None):
    o = obj("Rect", left=left, top=top, width=width, height=height, fill=grad or fill, rx=0, ry=0, name=name)
    if field == "photo":  # photo frame: the story photo is cropped to cover it, filtered like the HTML templates
        o.update(field="photo", hideIfEmpty=True, photoGrayscale=True, photoContrast=0.1, photoFocusX=0.5,
                 photoFocusY=0.5)
    return o


def gradient(height, stops):
    """Vertical linear gradient over a box of `height` px. stops: [(offset 0..1, css colour)]."""
    return {"type": "linear", "coords": {"x1": 0, "y1": 0, "x2": 0, "y2": height}, "gradientUnits": "pixels",
            "colorStops": [{"offset": o, "color": c} for o, c in stops]}


def logo(variant, left, top, height):
    """White or black TPF logo at CSS height `height`, at its natural aspect ratio."""
    w, h = Image.open(ASSETS / f"tpf-logo-{variant}.png").size
    s = height / h
    return obj("Image", src=f"/assets/tpf-logo-{variant}.png", left=left, top=top, width=w, height=h, scaleX=s,
               scaleY=s, name=f"Logo ({variant})")


def canvas(objects, background):
    return {"version": VERSION, "width": 1080, "height": 1350, "background": background, "objects": objects}


def footer(rule, brand, src_colour, credit_colour):
    """Foot strip at y=1250: rule, brand, source (left) and photo credit (right)."""
    return [
        rect("Footer rule", 60, 1250, 960, 4, rule),
        text("Brand", "", 60, 1292, 260, 20, font="Inter", weight=800, char=200, fill=brand, lh=1.0,
             text_value="THE PRIME FEED"),
        text("Source", "source", 330, 1292, 300, 20, font="Inter", weight=600, fill=src_colour, lh=1.0, maxh=24,
             minf=12, prefix="Source: "),
        text("Photo credit", "credit", 640, 1296, 380, 14, font="Inter", weight=400, fill=credit_colour, lh=1.3,
             align="right", maxh=20, minf=10, prefix="Photo: "),
    ]


def top_bar(logo_variant, logo_top, logo_h, date_fill, date_top):
    """Logo at the left and the date at the right, as in .top (flex, space-between)."""
    return [logo(logo_variant, 60, logo_top, logo_h),
            text("Date", "date", 540, date_top, 480, 20, font="Inter", weight=700, fill=date_fill, lh=1.0,
                 align="right", case="upper", char=140)]


def kicker(top_pill, fill=WHITE, pill=PILL):
    """Kicker label. The pill box (HTML .pill, 48 px tall) starts at x=60, y=top_pill; the text sits inside its padding."""
    pad_x, pad_y = (pill[1], pill[2]) if pill else (0, 0)
    return text("Kicker", "kicker", 60 + pad_x, top_pill + pad_y, 916 - 2 * pad_x, 22, font="Inter", weight=800,
                fill=fill, lh=1.0, case="upper", char=140, minf=14, pill=pill)


# ---- the designs ----

def breaking():
    """Full-bleed photo under a black fade, giant white headline, highlight as a red block."""
    fade = gradient(1350, [(0, "rgba(0,0,0,0.7)"), (0.24, "rgba(0,0,0,0)"), (0.42, "rgba(0,0,0,0.3)"),
                           (0.68, "rgba(0,0,0,0.93)"), (1, "#000000")])
    objs = [rect("Photo", 0, 0, 1080, 1350, "#1b1b1b", field="photo"), rect("Fade", 0, 0, 1080, 1350, BLACK, grad=fade)]
    objs += top_bar("white", 52, 66, WHITE, 75)
    objs += [kicker(600),
             text("Headline", "headline", 60, 672, 960, 112, font="Anton", lh=1.08, fill=WHITE, case="upper", maxh=380,
                  minf=56, hl=(WHITE, RED)),
             text("Summary", "summary", 60, 1220, 960, 28, font="Inter", weight=500, lh=1.42, fill="#e6e6e6", maxh=150,
                  minf=20, origin_y="bottom")]
    objs += footer(RED, WHITE, SILVER, "#9a9a9a")
    return canvas(objs, BLACK)


def cover():
    """Photo band on top with a fade into the black panel; headline and three key points below (HTML .pts)."""
    fade = gradient(600, [(0, "rgba(0,0,0,0.65)"), (0.3, "rgba(0,0,0,0)"), (0.7, "rgba(0,0,0,0)"), (1, BLACK)])
    objs = [rect("Photo", 0, 0, 1080, 600, "#1b1b1b", field="photo"), rect("Fade", 0, 0, 1080, 600, BLACK, grad=fade)]
    objs += top_bar("white", 52, 66, WHITE, 75)
    objs += [kicker(566),
             text("Headline", "headline", 60, 636, 960, 88, font="Anton", lh=1.08, fill=WHITE, case="upper", maxh=290,
                  minf=52, hl=(WHITE, RED))]
    # HTML: li line-height 27*1.38 = 37.3 px, li + li margin 14 px -> 51 px pitch. The list follows a 2-line headline.
    # Points stack under the headline (flowBelow), so a 3-line headline pushes them down like the HTML column does.
    for i, top in enumerate((860, 911, 962), 1):
        objs.append(dict(rect(f"Bullet {i}", 60, top + 12, 14, 14, RED), showIf=f"key_point_{i}",
                         flowBelow=f"Key point {i}", flowMode="top", flowGap=12))
        objs.append(dict(text(f"Key point {i}", f"key_point_{i}", 94, top, 926, 27, font="Inter", weight=500, lh=1.38,
                              fill="#e8e8e8", maxh=51, minf=20),
                         flowBelow="Headline" if i == 1 else f"Key point {i - 1}", flowGap=30 if i == 1 else 14))
    # HTML falls back to the summary when a story has no key points
    # Drawn at y=1040 in the editor (clear of the points); flowBelow moves it under the headline when filled.
    objs.append(dict(text("Summary", "summary", 60, 1040, 960, 28, font="Inter", weight=500, lh=1.42, fill="#e8e8e8",
                          maxh=200, minf=20), hideIf="key_point_1", flowBelow="Headline", flowGap=30))
    objs += footer(RED, WHITE, SILVER, "#9a9a9a")
    return canvas(objs, BLACK)


def light(photo):
    """Off-white card with black type. The photo variant has a photo band; the text variant has none."""
    top = 650 if photo else 170  # .txt top; the pill box is 48 px tall, the headline follows 22 px below it
    objs = [logo("black", 60, 52, 66), text("Date", "date", 540, 75, 480, 20, font="Inter", weight=700, fill="#555555",
                                            lh=1.0, align="right", case="upper", char=140)]
    if photo:
        objs.append(rect("Photo", 60, 150, 960, 470, "#000000", field="photo"))
    objs += [kicker(top, fill=WHITE),
             text("Headline", "headline", 60, top + 70, 960, 88 if photo else 124, font="Anton", lh=1.08, fill=BLACK,
                  case="upper", maxh=330 if photo else 640, minf=52, hl=(WHITE, RED)),
             text("Summary", "summary", 60, 1230, 960, 27, font="Inter", weight=500, lh=1.42, fill="#333333",
                  maxh=150 if photo else 260, minf=20, origin_y="bottom")]
    objs += footer(RED, BLACK, "#555555", "#555555")
    return canvas(objs, PAPER)


def type_only():
    """Red poster, black bar, huge headline, logo as a black watermark, key points at the foot. No photo."""
    w_logo, h_logo = Image.open(ASSETS / "tpf-logo-black.png").size
    scale = 760 / w_logo
    wm = obj("Image", src="/assets/tpf-logo-black.png", left=410, top=round(1350 - 90 - h_logo * scale, 1),
             width=w_logo, height=h_logo, scaleX=scale, scaleY=scale, opacity=0.14, name="Watermark")
    objs = [wm] + top_bar("white", 56, 78, WHITE, 85)
    objs += [rect("Bar", 60, 190, 120, 10, BLACK),
             text("Kicker", "kicker", 60, 245, 960, 22, font="Inter", weight=800, fill=WHITE, lh=1.0, case="upper",
                  char=140, minf=14),
             text("Headline", "headline", 60, 310, 960, 128, font="Anton", lh=1.08, fill=WHITE, case="upper", maxh=600,
                  minf=60, hl=(WHITE, BLACK)),
             text("Summary", "summary", 60, 940, 960, 31, font="Inter", weight=500, lh=1.42, fill=WHITE, maxh=130,
                  minf=22)]
    # HTML .pts sits at the bottom of the text column (bottom 1220), 37 px lines with 14 px gaps.
    for i, bottom in enumerate((1118, 1169, 1220), 1):
        objs.append(dict(rect(f"Bullet {i}", 60, bottom - 25, 14, 14, BLACK), showIf=f"key_point_{i}"))
        objs.append(text(f"Key point {i}", f"key_point_{i}", 94, bottom, 926, 27, font="Inter", weight=500, lh=1.38,
                         fill=WHITE, maxh=37, minf=18, origin_y="bottom"))
    objs += footer(BLACK, WHITE, WHITE, WHITE)
    return canvas(objs, RED)


def quote():
    """A quotation in large serif italic on black, speaker below, the headline as context."""
    objs = top_bar("white", 56, 66, WHITE, 79)
    objs += [text("Quote mark", "", 50, 170, 400, 420, font="Anton", lh=1.0, fill=RED, text_value="“"),
             text("Quote", "quote", 60, 400, 960, 78, font="Instrument Serif", style="italic", lh=1.12, fill=WHITE,
                  maxh=520, minf=40),
             rect("Speaker bar", 60, 972, 80, 8, RED),
             text("Speaker", "speaker", 162, 960, 858, 26, font="Inter", weight=800, lh=1.2, fill=WHITE, case="upper",
                  char=140, maxh=31, minf=14),
             text("Context", "headline", 60, 1030, 960, 28, font="Inter", weight=500, lh=1.4, fill="#cfcfcf", maxh=130,
                  minf=20)]
    objs += footer(RED, WHITE, SILVER, "#9a9a9a")
    return canvas(objs, BLACK)


def stat():
    """One big red figure, its label, a red rule, the headline and the summary."""
    objs = top_bar("white", 56, 66, WHITE, 79)
    objs += [text("Figure", "stat_value", 50, 190, 980, 330, font="Anton", lh=1.0, fill=RED, maxh=330, minf=150,
                  char=-10),
             text("Figure label", "stat_label", 60, 520, 960, 30, font="Inter", weight=800, lh=1.3, fill=SILVER,
                  case="upper", char=120, maxh=90, minf=20),
             rect("Rule", 60, 640, 120, 10, RED),
             text("Headline", "headline", 60, 690, 960, 84, font="Anton", lh=1.1, fill=WHITE, case="upper", maxh=330,
                  minf=44, hl=(WHITE, RED)),
             text("Summary", "summary", 60, 1040, 960, 26, font="Inter", weight=500, lh=1.42, fill="#d8d8d8", maxh=160,
                  minf=20)]
    objs += footer(RED, WHITE, WHITE, "#9a9a9a")
    return canvas(objs, BLACK)


def light_text():
    return light(photo=False)


SEEDS = [
    ("tpf-breaking", "TPF Breaking", {"needs_photo": True, "use_for": "breaking", "categories": ["breaking"],
                                      "notes": "Breaking news: full-bleed photo, giant headline. Needs a photo."}, breaking),
    ("tpf-cover", "TPF Cover", {"needs_photo": True, "use_for": "any", "categories": [],
                                "notes": "Photo band, headline and three key points. Needs a photo."}, cover),
    ("tpf-light", "TPF Light", {"needs_photo": True, "use_for": "any", "categories": [],
                                "notes": "Off-white card with a photo band. Needs a photo."}, lambda: light(True)),
    ("tpf-light-text", "TPF Light (text)", {"needs_photo": False, "use_for": "no_photo", "categories": [],
                                            "notes": "Off-white card, type only (no photo)."}, light_text),
    ("tpf-type", "TPF Type", {"needs_photo": False, "use_for": "no_photo", "categories": [],
                              "notes": "Red type-only poster for stories without a photo."}, type_only),
    ("tpf-quote", "TPF Quote", {"needs_photo": False, "use_for": "quote", "categories": [],
                                "notes": "A quotation in serif italic. Needs a quote."}, quote),
    ("tpf-stat", "TPF Stat", {"needs_photo": False, "use_for": "stat", "categories": [],
                              "notes": "One big figure. Needs a stat value."}, stat),
]


# ---- thumbnails: rendered by the same renderer the pipeline uses, so they show the real design ----

def sample_story(tid, meta):
    s = {"headline": "PM Shehbaz calls for grant-based climate finance for vulnerable countries",
         "highlight": "grant-based climate finance", "kicker": "Climate COP31",
         "summary": "Speaking in Antalya, the prime minister said climate-vulnerable nations need timely support.",
         "key_points": ["First point, short.", "Second point, a little longer to test wrapping on two lines.", "Third point."],
         "source": "Dawn", "credit": "AP", "date": "12 Nov 2026", "category": "climate environment"}
    if tid == "tpf-breaking":
        s["breaking"] = True
    if tid == "tpf-quote":
        s.update(quote="We cannot wait for the next disaster to act.", speaker="PM Shehbaz")
    if tid == "tpf-stat":
        s["stat"] = {"value": "48%", "label": "of households affected"}
    if meta.get("needs_photo"):
        s["image"] = str(REPO / "work" / "photos" / "p1-a.jpg")
        if not Path(s["image"]).exists():
            raise SystemExit(f"thumb for {tid} needs a sample photo at {s['image']}")
    return s


def thumb_data_url(jpeg_path):
    """270 px wide JPEG, quality lowered until the file is under THUMB_MAX_BYTES."""
    with Image.open(jpeg_path) as im:
        im = im.convert("RGB")
        im = im.resize((THUMB_PX, round(THUMB_PX * im.height / im.width)), Image.LANCZOS)
        for q in (72, 65, 58, 50, 42):
            buf = io.BytesIO()
            im.save(buf, "JPEG", quality=q, optimize=True, progressive=True)
            if buf.tell() <= THUMB_MAX_BYTES:
                break
    return "data:image/jpeg;base64," + base64.b64encode(buf.getvalue()).decode("ascii")


def add_thumbs(records):
    from tpf import editor_render as er

    for r in records:
        with tempfile.TemporaryDirectory() as d:
            res = er.render([sample_story(r["id"], r["meta"])], Path(d), REPO, templates=[r])
            if not res or res[0].get("error") or not res[0].get("file"):
                raise SystemExit(f"thumb render failed for {r['id']}: {res[0].get('error') if res else 'no result'}")
            r["thumb"] = thumb_data_url(res[0]["file"])
        print(f"thumb {r['id']}: {len(r['thumb']) * 3 // 4 // 1000} KB")


def build(thumbs=True):
    records = [{"id": tid, "name": name, "meta": meta, "json": make(), "thumb": ""} for tid, name, meta, make in SEEDS]
    if thumbs:
        add_thumbs(records)
    return records


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default=os.environ.get("TPF_SEED_OUT") or str(OUT))
    ap.add_argument("--no-thumbs", action="store_true")
    args = ap.parse_args()
    Path(args.out).write_text(json.dumps(build(thumbs=not args.no_thumbs), ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    print(f"wrote {args.out} ({len(SEEDS)} templates)")
