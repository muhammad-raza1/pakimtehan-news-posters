# Editor seeds

`seeds.json` holds the starter templates the Worker seeds D1 with when the `templates` table is empty. Each record:
`{id, name, meta: {needs_photo, use_for, categories, notes}, json (Fabric 6.9.1 canvas, 1080x1350), thumb (270 px JPEG data URL)}`.

Seeds are generated, not hand-edited. Edit `build_seeds.py`, then regenerate:

    .venv/bin/python editor/seed/build_seeds.py              # rewrites seeds.json, with thumbs
    .venv/bin/python editor/seed/build_seeds.py --no-thumbs  # quicker, thumb = ""

Thumbs are rendered by the pipeline renderer (`tpf/editor_render.py`) from a sample story, so they show the real design.
Each thumb is kept under 40 KB. Thumb rendering needs Playwright Chromium, the sample photo `work/photos/p1-a.jpg`
(for the photo designs), and `editor/node_modules/fabric` (or `editor/public/vendor/fabric.mjs`).

The designs mirror `tpf/templates/tpf-*.html` and `tpf/templates/tpf.css`. Fabric has no flow layout, so each block sits
at the position the HTML gives it, and `fitText` shrinks text that is taller than its `maxHeight`. Kicker labels are pills
(`bgFill`, `bgPadX` 22, `bgPadY` 13, the HTML `.pill`). The type design's ghost pill is plain text.

Tests: `.venv/bin/python -m unittest discover -s tests` (set `TPF_SEED_PATH` to test a different seeds file).
