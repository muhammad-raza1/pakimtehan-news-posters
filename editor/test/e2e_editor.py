"""End-to-end test for the TPF editor (Playwright, Chromium).

Usage: .venv/bin/python editor/test/e2e_editor.py [BASE]   (default BASE http://127.0.0.1:8790)
The password is read from editor/.dev.vars (EDITOR_PASSWORD=...). Exits 1 on any failed check or browser error.
Screenshot: editor/test/out/editor.png
"""
import json
import os
import sys
import time
from pathlib import Path

from playwright.sync_api import sync_playwright

EDITOR = Path(__file__).resolve().parents[1]
BASE = (sys.argv[1] if len(sys.argv) > 1 else os.environ.get("BASE", "http://127.0.0.1:8790")).rstrip("/")
OUT = EDITOR.parent / "out" / "editor-e2e"  # repo-level, gitignored (never inside editor/: wrangler reloads on writes)
results = []
console_errors = []


def check(ok, msg):
    results.append((bool(ok), msg))
    print(("PASS " if ok else "FAIL ") + msg, flush=True)


def read_password():
    for line in (EDITOR / ".dev.vars").read_text(encoding="utf-8").splitlines():
        if line.startswith("EDITOR_PASSWORD="):
            return line.split("=", 1)[1].strip().strip('"').strip("'")
    raise SystemExit("EDITOR_PASSWORD missing from editor/.dev.vars")


def objects(page):
    return page.evaluate("""() => window.__tpf.canvas.getObjects().map(o => ({
        type: o.type, field: o.field || '', name: o.name || '', text: o.text || '', fontSize: o.fontSize,
        designFontSize: o.designFontSize, fontFamily: o.fontFamily, fontWeight: o.fontWeight,
        fill: typeof o.fill === 'string' ? o.fill : 'gradient', src: (o.toObject(['src']).src || ''), bgFill: o.bgFill || ''
    }))""")


def wait_idle(page, ms=450):
    # history is debounced (300 ms); wait so each action is its own undo step
    page.wait_for_timeout(ms)


def main():
    password = read_password()
    name = f"e2e-{int(time.time())}"
    OUT.mkdir(parents=True, exist_ok=True)
    with sync_playwright() as p:
        browser = p.chromium.launch()
        ctx = browser.new_context(viewport={"width": 1366, "height": 768})
        page = ctx.new_page()
        page.on("console", lambda m: console_errors.append(m.text) if m.type == "error" and "status of 401" not in m.text and "favicon" not in (m.location.get("url", "") if m.location else "") else None)
        page.on("pageerror", lambda e: console_errors.append(f"pageerror: {e}"))

        page.goto(BASE + "/", wait_until="domcontentloaded")
        page.wait_for_function("() => window.__tpf !== undefined", timeout=20000)
        page.wait_for_selector("#login:not([hidden])", timeout=10000)
        page.fill("#loginPw", "wrong-password-xyz")
        page.click("#loginForm button[type=submit]")
        page.wait_for_selector("#loginErr:has-text('Wrong password')", timeout=10000)
        check(True, "wrong password shows login error")
        page.fill("#loginPw", password)
        page.click("#loginForm button[type=submit]")
        page.wait_for_selector("#login[hidden]", state="attached", timeout=10000)
        check(True, "login succeeded")

        # --- new template, settings, background ---
        page.click("#btnNew")
        check(page.evaluate("() => window.__tpf.state.tpl.id === null"), "New creates an unsaved template")
        page.click("#btnTemplate")
        page.fill("#sName", name)
        page.select_option("#sUse", "quote")
        page.click("#setDone")
        page.fill("#bgColor", "#0a0a0a")
        check(page.evaluate("() => window.__tpf.canvas.backgroundColor") == "#0a0a0a", "background colour applied")

        # --- headline textbox bound to a field, font size and colour ---
        page.click("[data-menu=text]")
        page.click(".menu-pop [data-field=headline]")
        wait_idle(page)
        page.fill("#propsBody input[data-k=fontSize]", "120")
        fams = page.evaluate("() => [...new Set(window.__tpf.state.fonts.map(f => f.family))]")
        other = next((f for f in fams if f != "Anton"), fams[0])
        page.select_option("#propsBody select[data-k=family]", other)
        page.wait_for_function(f"() => window.__tpf.canvas.getObjects().some(o => o.field === 'headline' && o.fontFamily === '{other}')", timeout=15000)
        page.click("#propsBody button[data-sw=fill][data-val='#e5192d']")
        wait_idle(page)
        objs = objects(page)
        head = [o for o in objs if o["field"] == "headline"]
        check(len(head) == 1 and head[0]["designFontSize"] == 120, "bound headline textbox with designFontSize 120")
        check(bool(head) and head[0]["fill"] == "#e5192d", "headline colour swatch applied")
        check(bool(head) and head[0]["fontFamily"] == other, f"font family set to {other}")
        page.evaluate("() => { const c = window.__tpf.canvas; c.setActiveObject(c.getObjects().find(o => o.field === 'headline')); }")
        page.click("#propsBody button[data-sw=bgFill][data-val='#262626']")
        wait_idle(page)
        check(page.evaluate("() => window.__tpf.canvas.getObjects().filter(o => o._pill).length") == 1, "pill rect exists for textbox with bgFill")

        # --- photo frame, rectangle, logo ---
        page.click("button[data-add=frame]")
        page.click("[data-menu=shape]")
        page.click(".menu-pop [data-add=rect]")
        page.click("[data-menu=logo]")
        page.click(".menu-pop [data-add=logo-white]")
        page.wait_for_function("() => window.__tpf.canvas.getObjects().some(o => (o.toObject(['src']).src||'').includes('tpf-logo-white'))", timeout=15000)
        wait_idle(page)
        objs = objects(page)
        check(any(o["field"] == "photo" for o in objs), "photo frame added")
        check(any(o["type"].lower() == "rect" and o["field"] == "" for o in objs), "rectangle added")
        check(any(o["src"].endswith("tpf-logo-white.png") for o in objs), "logo added")

        # --- undo / redo ---
        n = len(objects(page))
        page.click("[data-menu=shape]")
        page.click(".menu-pop [data-add=line]")
        wait_idle(page)
        check(len(objects(page)) == n + 1, "line added")
        page.keyboard.press("Control+z")
        wait_idle(page)
        check(len(objects(page)) == n, "Ctrl+Z undoes the line")
        page.keyboard.press("Control+Shift+z")
        wait_idle(page)
        check(len(objects(page)) == n + 1, "Ctrl+Shift+Z redoes the line")
        page.keyboard.press("Control+z")
        wait_idle(page)

        # --- save, reload, reopen ---
        check(page.evaluate("() => document.querySelector('#btnSave').classList.contains('primary')"), "Save button red when dirty")
        page.click("#btnSave")
        page.wait_for_function("() => window.__tpf.state.tpl.id && !window.__tpf.state.dirty", timeout=15000)
        check(True, "saved (dirty cleared, id assigned)")
        page.screenshot(path=str(OUT / "editor.png"))
        page.reload(wait_until="domcontentloaded")
        page.wait_for_function("() => window.__tpf !== undefined", timeout=20000)
        page.wait_for_selector(f"#tplList .tpl:has-text('{name}')", timeout=15000)
        page.click(f"#tplList .tpl:has-text('{name}')")
        page.wait_for_function("() => window.__tpf.state.tpl.id && window.__tpf.canvas.getObjects().length > 0", timeout=15000)
        wait_idle(page)
        objs = objects(page)
        head = [o for o in objs if o["field"] == "headline"]
        check(len(head) == 1 and head[0]["designFontSize"] == 120 and head[0]["fill"] == "#e5192d",
              "headline persisted after reload (size, colour)")
        check(bool(head) and head[0]["fontFamily"] == other, "headline font persisted")
        check(any(o["field"] == "photo" for o in objs), "photo frame persisted")
        check(any(o["src"].endswith("tpf-logo-white.png") for o in objs), "logo persisted")
        check(page.evaluate("() => window.__tpf.canvas.backgroundColor") == "#0a0a0a", "background persisted")
        check(page.evaluate("() => window.__tpf.state.tpl.meta.use_for") == "quote", "template meta persisted")
        check(bool(head) and head[0]["bgFill"] == "#262626", "pill colour persisted (bgFill)")
        check(page.evaluate("() => window.__tpf.canvas.getObjects().filter(o => o._pill).length") == 1, "pill rebuilt after load")
        check(page.evaluate("() => window.__tpf.canvas.getObjects().filter(o => o._pill).length") == 1 and page.evaluate("() => !window.__tpf.canvas.getObjects().some(o => o._pill && o.selectable)"), "pill not selectable and not in layers")
        check(page.evaluate("() => [...document.querySelectorAll('#layerList .lname')].length") == page.evaluate("() => window.__tpf.canvas.getObjects().filter(o => !o._pill).length"), "layers list hides pills")

        # --- thumbnails: seeds without thumb get one generated in the background ---
        for _ in range(120):
            missing = page.evaluate("async () => (await (await fetch('/api/templates')).json()).filter(t => !t.thumb).length")
            if missing == 0:
                break
            page.wait_for_timeout(1000)
        check(missing == 0, f"all library templates have thumbnails ({missing} still empty)")

        # --- fit at 1440x900: canvas inside viewport height and stage ---
        page.set_viewport_size({"width": 1440, "height": 900})
        page.wait_for_timeout(500)
        fit = page.evaluate("""() => { const s = document.querySelector('#stage').getBoundingClientRect();
            const c = document.querySelector('#c').getBoundingClientRect();
            return { top: c.top, bottom: c.bottom, left: c.left, right: c.right, sb: s.bottom, st: s.top, sr: s.right, sl: s.left, vh: innerHeight, vw: innerWidth }; }""")
        check(fit["top"] >= 0 and fit["bottom"] <= fit["vh"] and fit["bottom"] <= fit["sb"] + 1 and fit["top"] >= fit["st"] - 1,
              f"edit canvas fits viewport height at 1440x900 ({round(fit['top'])}..{round(fit['bottom'])} of {fit['vh']})")
        check(fit["right"] <= fit["sr"] + 1 and fit["left"] >= fit["sl"] - 1, "edit canvas fits width at 1440x900")
        check(page.evaluate("() => !document.querySelector('#btnSave').classList.contains('primary')"), "Save button neutral when saved")

        # --- preview with a sample story ---
        page.click("#btnPreview")
        page.wait_for_function("() => document.querySelector('#pvReport').textContent.length > 0 && !document.querySelector('#pvReport').textContent.includes('Rendering')", timeout=20000)
        check(page.locator("#pvReport .err").count() == 0, "preview reports no errors")
        story = page.evaluate("() => window.__tpf.state.previewCanvas ? window.__tpf.state.previewCanvas.getObjects().map(o => o.text || '') : []")
        samples = page.evaluate("async () => (await (await fetch('/samples.json')).json())")
        headline = samples[0].get("headline", "")
        check(any(headline.lower()[:30] in (t or "").lower() for t in story), "preview shows the sample headline")
        page.click("#btnEdit")

        # --- posters: POST one via the session, grid, lightbox, delete ---
        page.screenshot(path=str(OUT / "templates.png"))
        page.click("[data-section=posters]")
        poster_headline = f"e2e poster {int(time.time())}"
        pid = page.evaluate("""async ([headline, tid]) => {
            const c = document.createElement('canvas'); c.width = 40; c.height = 50;
            const x = c.getContext('2d'); x.fillStyle = '#e5192d'; x.fillRect(0, 0, 40, 50);
            const r = await fetch('/api/posters', { method: 'POST', credentials: 'same-origin',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ story: { headline, kicker: 'E2E', category: 'test', source: 'test', date: '2026-11-30' },
                    template_id: tid, template_name: 'e2e', engine: 'editor', image: c.toDataURL('image/jpeg') }) });
            return (await r.json()).id;
        }""", [poster_headline, page.evaluate("() => window.__tpf.state.tpl.id")])
        check(bool(pid), "poster POSTed via session")
        page.click("#btnPostersRefresh")
        page.wait_for_selector(f".pcard[data-id='{pid}']", timeout=15000)
        check(True, "poster appears in the grid")
        page.screenshot(path=str(OUT / "posters.png"))
        page.click(f".pcard[data-id='{pid}'] .pimg")
        page.wait_for_selector("#lightbox:not([hidden])", timeout=5000)
        check(page.inner_text("#lbHead") == poster_headline, "lightbox opens with the poster headline")
        page.screenshot(path=str(OUT / "poster-lightbox.png"))
        page.click("#lbDelete")
        page.click("#modal [data-ok]")
        page.wait_for_function(f"() => !document.querySelector(`.pcard[data-id='{pid}']`)", timeout=10000)
        check(True, "poster deleted from the grid")
        page.click("[data-section=templates]")

        # --- delete the template ---
        page.click("#btnTemplate")
        page.click("#setDelete")
        page.click("#modal [data-ok]")
        page.wait_for_function(f"() => ![...document.querySelectorAll('#tplList .tplname')].some(e => e.textContent === '{name}')", timeout=15000)
        check(True, "template deleted")

        browser.close()

    check(not console_errors, "no browser console errors" + (f": {console_errors[:5]}" if console_errors else ""))
    failed = [m for ok, m in results if not ok]
    print(f"\n{len(results) - len(failed)}/{len(results)} checks passed. Screenshot: {OUT / 'editor.png'}")
    return 1 if failed else 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as e:  # report instead of crashing without context
        import traceback
        traceback.print_exc()
        print(f"FAIL exception: {str(e).splitlines()[0]}")
        print(f"console errors so far: {console_errors[:5]}")
        sys.exit(1)
