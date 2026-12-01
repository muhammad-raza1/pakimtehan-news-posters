"""Instagram-ready JPEG encoding for TPF posters.

    encode_instagram(png_or_pil, out_path, quality=88) -> {path, bytes, width, height, sha256, encoder}

Input is a PIL image, a file path (PNG or JPEG) or raw image bytes. The image is converted to sRGB RGB (no alpha,
transparent areas go on white), resized to exactly 1080x1350 with LANCZOS when needed, given a light unsharp mask and
encoded with MozJPEG's `cjpeg` (found via env MOZJPEG_CJPEG, else `cjpeg` on PATH). Without cjpeg, Pillow encodes
with the same settings and a warning is logged. out_path may be the input file: it is replaced atomically.
"""
import hashlib
import io
import logging
import os
import shutil
import subprocess
import tempfile
from pathlib import Path

from PIL import Image, ImageFilter

log = logging.getLogger(__name__)

WIDTH, HEIGHT = 1080, 1350
DEFAULT_QUALITY = 88
UNSHARP_RADIUS = 1.2
UNSHARP_PERCENT = 60
UNSHARP_THRESHOLD = 2
BACKGROUND = (255, 255, 255)


def find_cjpeg():
    """Path to MozJPEG's cjpeg: env MOZJPEG_CJPEG (if it exists), else `cjpeg` on PATH, else None."""
    env = os.environ.get("MOZJPEG_CJPEG", "").strip()
    if env:
        found = shutil.which(env) or (env if Path(env).is_file() else None)
        if found:
            return found
        log.warning("MOZJPEG_CJPEG=%r not found, looking for cjpeg on PATH", env)
    return shutil.which("cjpeg")


def _load(src):
    if isinstance(src, Image.Image):
        img = src
    elif isinstance(src, (bytes, bytearray)):
        img = Image.open(io.BytesIO(src))
    else:
        img = Image.open(src)
    img.load()  # read fully now, so out_path may overwrite the source file
    return img


def _to_srgb_rgb(img):
    icc = img.info.get("icc_profile")
    if icc:
        try:
            from PIL import ImageCms
            src = ImageCms.ImageCmsProfile(io.BytesIO(icc))
            dst = ImageCms.createProfile("sRGB")
            mode = img.mode if img.mode in ("RGB", "RGBA") else "RGBA" if "A" in img.getbands() else "RGB"
            img = ImageCms.profileToProfile(img.convert(mode), src, dst, outputMode=mode)
        except Exception as e:  # broken or unsupported profile: treat the pixels as sRGB
            log.warning("could not convert ICC profile to sRGB (%s); using pixels as-is", e)
    if img.mode in ("RGBA", "LA", "PA") or (img.mode == "P" and "transparency" in img.info):
        rgba = img.convert("RGBA")
        flat = Image.new("RGB", rgba.size, BACKGROUND)
        flat.paste(rgba, mask=rgba.getchannel("A"))
        return flat
    return img.convert("RGB")


def _prepare(src):
    img = _to_srgb_rgb(_load(src))
    if img.size != (WIDTH, HEIGHT):
        img = img.resize((WIDTH, HEIGHT), Image.LANCZOS)
    return img.filter(ImageFilter.UnsharpMask(radius=UNSHARP_RADIUS, percent=UNSHARP_PERCENT,
                                              threshold=UNSHARP_THRESHOLD))


def _cjpeg(img, cjpeg, quality):
    ppm = io.BytesIO()
    img.save(ppm, "PPM")
    cmd = [cjpeg, "-quality", str(quality), "-optimize", "-progressive", "-sample", "2x2"]
    res = subprocess.run(cmd, input=ppm.getvalue(), capture_output=True, timeout=60)
    if res.returncode != 0 or not res.stdout:
        raise RuntimeError(f"cjpeg exited {res.returncode}: {res.stderr.decode(errors='replace').strip()}")
    return res.stdout


def _pillow(img, quality):
    buf = io.BytesIO()
    img.save(buf, "JPEG", quality=quality, optimize=True, progressive=True, subsampling=2)
    return buf.getvalue()


def encode_instagram(png_or_pil, out_path, quality=DEFAULT_QUALITY):
    quality = int(quality)
    if not 1 <= quality <= 100:
        raise ValueError(f"quality must be 1-100, got {quality}")
    img = _prepare(png_or_pil)

    data, encoder = None, "pillow"
    cjpeg = find_cjpeg()
    if cjpeg:
        try:
            data, encoder = _cjpeg(img, cjpeg, quality), "mozjpeg"
        except Exception as e:
            log.warning("MozJPEG cjpeg failed (%s); falling back to Pillow JPEG", e)
    else:
        log.warning("MozJPEG cjpeg not found (set MOZJPEG_CJPEG or put cjpeg on PATH); falling back to Pillow JPEG")
    if data is None:
        data = _pillow(img, quality)

    out = Path(out_path)
    out.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=out.parent, prefix=f".{out.name}.", suffix=".tmp")
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(data)
        os.replace(tmp, out)
    except BaseException:
        Path(tmp).unlink(missing_ok=True)
        raise
    return {"path": str(out), "bytes": len(data), "width": WIDTH, "height": HEIGHT,
            "sha256": hashlib.sha256(data).hexdigest(), "encoder": encoder}
