# TPF poster editor (local test build)

A small visual editor for TPF poster templates. The client designs templates here, and the hourly pipeline fills them with
each story and renders them the same way. Branch `automation-bot`. **Local only: nothing here is deployed.**

## Run it locally
```bash
cd editor
npm install                      # Fabric.js only
cp .dev.vars.example .dev.vars   # set EDITOR_PASSWORD, SESSION_SECRET, API_TOKEN (photo keys optional)
npm run dev                      # build + wrangler dev on http://127.0.0.1:8790
```
Open http://127.0.0.1:8790 and log in with `EDITOR_PASSWORD`. The 7 starter templates (ports of the current TPF designs)
are loaded on first start. Data lives in `editor/.wrangler/` (local D1 + R2). Delete that folder to start fresh.

Use the installed `wrangler` 4.136.x (what `npm run dev` calls). `npx wrangler` downloads 4.169.x, whose runtime crashed
(segfault) on every file-change reload on this machine; 4.136.3 reloads cleanly. Tests write their output to `../out/`.

## Use it
- **Templates** (left): new, duplicate, rename, delete, *Published* (only published templates are used by the pipeline),
  *Needs a photo*, *Use for* (any / quote / stat / breaking / no photo).
- **Toolbar**: add text (pick the story field first, e.g. Headline, or *Static text*), photo frame, rectangle, line,
  gradient overlays, logos, upload an image.
- **Properties** (right): font, size, min size (long text shrinks down to it), colours, highlight colour for the story's
  highlight phrase, a pill box behind text, photo grayscale, contrast and focus.
- **Layers**: order, lock, hide, rename.
- **Photos**: search Unsplash, Pexels and Pixabay (needs keys in `.dev.vars`), or take the photo from a news article URL (preview only;
  agency photos are usually copyrighted).
- **Preview**: fill the template with a real sample story, then download a PNG.
- Shortcuts: Ctrl+S save, Ctrl+Z / Ctrl+Shift+Z undo/redo, Ctrl+D duplicate, Delete, arrows nudge (Shift = 10 px).

## Render posters with editor templates (pipeline side)
```bash
python tpf/make_tpf.py --json tpf/samples/news-today.json --renderer editor              # seed templates
TPF_EDITOR_TOKEN=<API_TOKEN> python tpf/make_tpf.py --json tpf/samples/news-today.json \
  --renderer editor --templates http://127.0.0.1:8790                                     # live templates from the editor
```
Rendering runs in headless Chromium with the same `public/shared/fill.js` as the editor preview, so the output matches it.
If a template fails, that poster is rendered with the old HTML design (`[html]` in the log). `--renderer html` (the
default) is unchanged production behaviour.

## Tests
```bash
python -m unittest discover -s tests                              # renderer + pipeline (repo root)
node editor/test/smoke.mjs http://127.0.0.1:8790                  # API, auth, uploads, SSRF guard
python editor/test/e2e_editor.py http://127.0.0.1:8790            # editor UI in a real browser
```

See `CONTRACT.md` for the API and template format.
