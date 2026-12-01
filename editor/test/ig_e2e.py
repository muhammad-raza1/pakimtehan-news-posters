"""Browser e2e for the Instagram tab: needs wrangler dev on :8793 with IG_GRAPH_BASE -> test/ig_mock.mjs, PUBLIC_BASE_URL=https://example.test,
EDITOR_PASSWORD=x, and posters queued (make_tpf.py --upload). Run from the repo root. Screenshots go to editor/test/out/."""
import re, sys
from playwright.sync_api import sync_playwright
B = "http://127.0.0.1:8793"; OUT = "editor/test/out/"
errs = []
with sync_playwright() as pw:
    br = pw.chromium.launch(); pg = br.new_page(viewport={"width": 1440, "height": 900})
    pg.on("console", lambda m: m.type == "error" and errs.append(m.text))
    pg.on("pageerror", lambda e: errs.append(str(e)))
    pg.route("https://example.test/**", lambda r: r.fulfill(response=pg.request.get(r.request.url.replace("https://example.test", B))))
    pg.goto(B + "/"); pg.wait_for_selector("#login:not([hidden])")
    pg.fill("#loginPw", "x"); pg.click("#loginForm button[type=submit]")
    pg.wait_for_selector("#login", state="hidden")
    pg.click("[data-section=instagram]")
    pg.wait_for_function("document.querySelectorAll('#igGrid img').length >= 2")
    pg.wait_for_timeout(1500); pg.screenshot(path=OUT + "e2e-ig-grid.png")
    pg.locator("#igGrid img").first.click()
    pg.wait_for_selector("#igDetail:not([hidden])"); pg.wait_for_timeout(800)
    pg.screenshot(path=OUT + "e2e-ig-detail.png")
    print("PREVIEW:", pg.inner_text("#igPreview"))
    pg.click("#btnIgPublish")
    pg.wait_for_selector("#modalFoot [data-ok]", state="visible"); pg.click("#modalFoot [data-ok]")
    pg.wait_for_function("document.querySelector('#igDetMsg').textContent.includes('Posted') || document.querySelector('#igDetMsg').className.includes('err')", timeout=60000)
    print("MSG:", pg.inner_text("#igDetMsg"), "| permalink visible:", pg.is_visible("#igPermalink"))
    pg.screenshot(path=OUT + "e2e-ig-posted.png")
    br.close()
print("CONSOLE ERRORS:", [e for e in errs if "/api/me" not in e and "401" not in e])
