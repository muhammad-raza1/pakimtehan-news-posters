"""Contact sheets of every The Prime Feed layout, for reviewing the designs. LOCAL ONLY, no AI, no uploads.

    python tpf/library.py                 # every layout, each in a different skin + font -> tpf/out/library/layouts.jpg
    python tpf/library.py --skins         # one layout in all 8 skins, and all 6 fonts -> skins.jpg, fonts.jpg
    python tpf/library.py --photo x.jpg   # use this photo (default: the newest file in tpf/work/)
"""
import argparse
import io
import sys
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))

from playwright.sync_api import sync_playwright  # noqa: E402
from render import launch_chromium  # noqa: E402
from tpf.tpf_render import DESIGNS, FONTS, PI, SKINS, html_for, label as T_LABEL  # noqa: E402

STORY = {
    "kicker": "World", "breaking": False, "date": "2 Dec 2026", "source": "Reuters", "credit": "Sample / Test",
    "headline": "Leaders agree new climate fund after all-night talks", "highlight": "climate fund",
    "summary": "Negotiators settled on a shared fund for countries hit hardest by floods and heat, after talks ran through the night.",
    "key_points": ["The fund starts with pledges from 40 countries.", "Payments go first to flood-hit regions.",
                   "A review is due in twelve months."],
    "quote": "We did not leave this room until everyone had a seat at the table.", "speaker": "Summit chair",
    "stat": {"value": "$40bn", "label": "pledged on the first day"},
}


def shoot(page, html, out: Path):
    out.write_text(html, encoding="utf-8")
    page.goto(out.as_uri(), wait_until="networkidle")
    page.wait_for_selector("body[data-ready='1']", timeout=15000)
    img = Image.open(io.BytesIO(page.screenshot(type="png"))).convert("RGB")
    out.unlink()
    return img


def sheet(items, path: Path, cols=5):
    w, h, lab = 288, 360, 28
    rows = (len(items) + cols - 1) // cols
    canvas = Image.new("RGB", (cols * (w + 12) + 12, rows * (h + lab + 12) + 12), "#777")
    draw = ImageDraw.Draw(canvas)
    try:
        font = ImageFont.truetype("DejaVuSans.ttf", 15)
    except OSError:
        font = ImageFont.load_default()
    for i, (label, img) in enumerate(items):
        x, y = 12 + (i % cols) * (w + 12), 12 + (i // cols) * (h + lab + 12)
        canvas.paste(img.resize((w, h)), (x, y + lab))
        draw.text((x, y + 6), label, fill="white", font=font)
    canvas.save(path, "JPEG", quality=85)
    print(path)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--skins", action="store_true")
    ap.add_argument("--photo")
    args = ap.parse_args()
    photo = Path(args.photo) if args.photo else max((HERE / "work").glob("*.jpg"), key=lambda f: f.stat().st_mtime, default=None)
    out = HERE / "out" / "library"
    out.mkdir(parents=True, exist_ok=True)
    story = dict(STORY, image=str(photo) if photo else None)
    skins, fonts = list(SKINS), FONTS
    with sync_playwright() as pw:
        browser = launch_chromium(pw)
        page = browser.new_page(viewport={"width": 1080, "height": 1350})
        tmp = out / "_tmp.html"
        if args.skins:
            sheet([(s, shoot(page, html_for(story, {"layout": "tpf-cover", "skin": s, "font": "condensed"}, out), tmp)) for s in skins],
                  out / "skins.jpg", cols=4)
            sheet([(f, shoot(page, html_for(story, {"layout": "tpf-type", "skin": "noir", "font": f}, out), tmp)) for f in fonts],
                  out / "fonts.jpg", cols=3)
        else:
            items = []
            for i, t in enumerate(DESIGNS):
                look = {"layout": t, "skin": skins[i % len(skins)], "font": fonts[i % len(fonts)]}
                items.append((T_LABEL(t) if t in PI else f"{t[4:]} / {look['skin']} / {look['font']}", shoot(page, html_for(story, look, out), tmp)))
            sheet(items, out / "layouts.jpg", cols=7)
        browser.close()


if __name__ == "__main__":
    main()
