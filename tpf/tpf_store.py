"""Client for the TPF storage API on the editor Worker (/api/tpf/posts), where rendered Instagram posters
wait until they are approved and published. The Worker serves each stored poster at a public image_url.

Env (never hard-coded): TPF_WORKER_URL (e.g. https://tpf-editor.<sub>.workers.dev), TPF_API_TOKEN.

    upload(meta, jpeg_path)            POST  /api/tpf/posts        -> {id, image_url[, duplicate, status]}
    list_posts(status='pending', 50)   GET   /api/tpf/posts        -> [post, ...] newest first
    set_status(id, status, **fields)   PATCH /api/tpf/posts/<id>   -> the updated post

Network errors and 5xx are retried 3 times with backoff; any 4xx raises TpfStoreError at once.
Uploads are idempotent per story_url, so a retried POST cannot create a second post.
"""
import json
import os
import time
from pathlib import Path

import requests

TIMEOUT = 30
ATTEMPTS = 3
BACKOFF = 2  # seconds; waits 2, 4 between attempts


class TpfStoreError(RuntimeError):
    def __init__(self, msg, status_code=None):
        super().__init__(msg)
        self.status_code = status_code


def _base():
    url, tok = os.environ.get("TPF_WORKER_URL"), os.environ.get("TPF_API_TOKEN")
    if not (url and tok):
        raise TpfStoreError("TPF_WORKER_URL and TPF_API_TOKEN must be set")
    return url.rstrip("/"), {"Authorization": f"Bearer {tok}", "User-Agent": "tpf-store"}


def _error(r):
    try:
        return r.json().get("error") or r.text[:300]
    except ValueError:
        return r.text[:300]


def api(method, path, attempts=ATTEMPTS, **kw):
    """One Worker call with retries on network errors and 5xx. Fails at once on 4xx. Returns the JSON reply."""
    base, headers = _base()
    err = None
    for i in range(attempts):
        try:
            r = requests.request(method, base + path, headers=headers, timeout=TIMEOUT, **kw)
            if r.status_code < 400:
                return r.json()
            if r.status_code < 500:
                raise TpfStoreError(f"{method} {path}: HTTP {r.status_code} {_error(r)}", r.status_code)
            err = f"HTTP {r.status_code} {_error(r)}"
        except requests.RequestException as e:
            err = str(e)
        if i < attempts - 1:
            time.sleep(BACKOFF * 2 ** i)
    raise TpfStoreError(f"{method} {path} failed after {attempts} attempts: {err}")


def upload(meta: dict, jpeg_path) -> dict:
    """Store one 1080x1350 JPEG with its meta. A story_url already stored comes back with duplicate=True
    (Worker 200 duplicate, or 409 conflict) instead of an error; its image is never replaced."""
    data = Path(jpeg_path).read_bytes()  # bytes, not a file handle, so every retry sends the whole image
    files = {
        "meta": (None, json.dumps(meta, ensure_ascii=False), "application/json"),
        "image": (Path(jpeg_path).name, data, "image/jpeg"),
    }
    try:
        res = api("POST", "/api/tpf/posts", files=files)
    except TpfStoreError as e:
        if e.status_code == 409:
            return {"duplicate": True, "error": str(e)}
        raise
    res.setdefault("duplicate", False)
    return res


def list_posts(status="pending", limit=50, order=None):
    """Posts with this status (None = all), newest first; order='asc' gives the oldest first."""
    params = {"limit": int(limit)}
    if status:
        params["status"] = status
    if order:
        params["order"] = order
    return api("GET", "/api/tpf/posts", params=params)


def set_status(id, status, **fields):
    """Change a post's status; the Worker also accepts caption, ig_media_id and error."""
    return api("PATCH", f"/api/tpf/posts/{id}", json={"status": status, **fields})
