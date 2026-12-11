"""Step 1 — collect today's headlines from the client's channels via RSS (free, no tokens)."""
import calendar
import html
import re
import socket
import time
from concurrent.futures import ThreadPoolExecutor
from urllib.parse import quote_plus, urljoin, urlparse

import feedparser
import requests
import yaml

socket.setdefaulttimeout(20)  # feedparser has no timeout of its own; one stuck feed must not hang the run
UA = "Mozilla/5.0 (X11; Linux x86_64) PakImtehanNewsBot/1.0"


def clean(text, limit=300):
    text = html.unescape(re.sub(r"<[^>]+>", " ", text or ""))
    text = re.sub(r"\s+", " ", text).strip()
    return text[:limit]


IMG_EXT = re.compile(r"\.(jpe?g|png|webp)(\?|$)", re.I)


def _entry_image(e):
    """The picture an RSS entry carries itself (media tags, image enclosure, or the first <img> in its HTML), or ''."""
    for key in ("media_content", "media_thumbnail"):
        for m in e.get(key) or []:
            if m.get("url") and (m.get("medium", "image") == "image" or IMG_EXT.search(m["url"])):
                return m["url"]
    for l in e.get("links") or []:
        if l.get("rel") == "enclosure" and str(l.get("type", "")).startswith("image/"):
            return l.get("href", "")
    html_bits = [e.get("summary") or "", *[c.get("value", "") for c in e.get("content") or []]]
    m = re.search(r'<img[^>]+src=["\']([^"\']+)', " ".join(html_bits))
    return m.group(1) if m else ""


def _og_image(link, site):
    """The article's og:image, accepted only when the page really belongs to the outlet's own domain (Google News links
    redirect elsewhere and would give Google's logo)."""
    try:
        r = requests.get(link, headers={"User-Agent": UA}, timeout=12)
        host = urlparse(r.url).netloc.lower()
        domain = site.split("/")[0].lower().removeprefix("www.")
        if r.status_code != 200 or not (host == domain or host.endswith("." + domain)):
            return ""
        for pat in (r'<meta[^>]+property=["\']og:image["\'][^>]+content=["\']([^"\']+)',
                    r'<meta[^>]+content=["\']([^"\']+)["\'][^>]+property=["\']og:image',
                    r'<meta[^>]+name=["\']twitter:image["\'][^>]+content=["\']([^"\']+)'):
            m = re.search(pat, r.text)
            if m:
                return urljoin(r.url, html.unescape(m.group(1)))
    except Exception:  # noqa: BLE001 - a missing picture must never stop the run
        pass
    return ""


def full_size(url):
    """Many CMSs link a thumbnail like name-600x450.webp; the same name without the size is the original."""
    url = re.sub(r"/standard/\d{2,4}/", "/standard/976/", url or "")   # BBC: the feed gives a 240 px thumbnail
    return re.sub(r"-\d{3,4}x\d{3,4}(?=\.\w+(\?|$))", "", url)


def google_news_url(site):
    return f"https://news.google.com/rss/search?q={quote_plus(f'site:{site} when:1d')}&hl=en-PK&gl=PK&ceid=PK:en"


def _parse(url):
    f = feedparser.parse(url, agent=UA)
    return f.entries if not f.bozo or f.entries else []


def google_query_url(query, days=1):
    return f"https://news.google.com/rss/search?q={quote_plus(f'{query} when:{days}d')}&hl=en-PK&gl=PK&ceid=PK:en"


def fetch_source(src, max_age_hours, max_items):
    """Direct RSS first; if it is missing, broken or stale, fall back to Google News for that site.
    A `query` source is a Google News search over any outlet."""
    if src.get("query"):
        return src["name"], "google-news", _collect(src, _parse(google_query_url(src["query"], -(-int(src.get("max_age_hours", max_age_hours)) // 24))),
                                                    "google-news", src.get("max_age_hours", max_age_hours), max_items)
    items = _collect(src, _parse(src["rss"]), "rss", max_age_hours, max_items) if src.get("rss") else []
    if items or not src.get("site"):
        return src["name"], "rss", items
    gn = _collect(src, _parse(google_news_url(src["site"])), "google-news", max_age_hours, max_items)
    return src["name"], "google-news", gn


def _collect(src, entries, via, max_age_hours, max_items):
    cutoff = time.time() - src.get("max_age_hours", max_age_hours) * 3600
    items = []
    for e in entries:
        ts = e.get("published_parsed") or e.get("updated_parsed")
        epoch = calendar.timegm(ts) if ts else None
        if epoch and epoch < cutoff:
            continue
        title = clean(e.get("title"), 200)
        outlet = src["name"]
        if via == "google-news":  # Google News appends " - Outlet"
            m = re.search(r"\s+-\s+([^-]+)$", title)
            if m and src.get("query"):
                outlet = m.group(1).strip()
            title = re.sub(r"\s+-\s+[^-]+$", "", title)
        items.append({
            "source": outlet,
            "title": title,
            "summary": clean(e.get("summary") or e.get("description")) if via == "rss" else "",
            "link": e.get("link"),
            "published": epoch,
        })
        if src.get("own_images") and via == "rss":
            img = _entry_image(e) or _og_image(e.get("link") or "", src.get("site", ""))
            if img:
                items[-1]["image"] = img
        if src.get("section"):
            items[-1]["section"] = src["section"]
        if src.get("hide_source"):
            items[-1]["hide_source"] = True
        if src.get("lang"):
            items[-1]["lang"] = src["lang"]
        if len(items) >= max_items:
            break
    return items


def fetch_all(config_path="config/sources.yaml", verbose=True):
    cfg = yaml.safe_load(open(config_path, encoding="utf-8"))
    s = cfg["settings"]
    with ThreadPoolExecutor(max_workers=8) as ex:
        results = list(ex.map(lambda src: fetch_source(src, s["max_age_hours"], s["max_per_source"]), cfg["sources"]))
    all_items, seen = [], set()
    for name, via, items in results:
        if verbose:
            print(f"  {name:32s} {len(items):3d} items via {via}")
        for it in items:
            key = re.sub(r"\W+", "", it["title"].lower())[:80]
            if key and key not in seen:
                seen.add(key)
                all_items.append(it)
    return all_items, cfg


if __name__ == "__main__":
    items, _ = fetch_all()
    print(f"\n{len(items)} unique headlines")
