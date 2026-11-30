// Shared poster logic: the editor preview AND the pipeline renderer (render.html in headless Chromium) both call
// applyStory(), so what the client sees in the editor is exactly what gets posted. No DOM access except
// document.fonts; `fabric` is passed in so this file has no import paths.

export const W = 1080;
export const H = 1350;

// Fields a template element can be bound to. `type: image` binds a photo frame (a Rect placeholder).
export const FIELDS = [
  { key: 'headline', label: 'Headline' },
  { key: 'kicker', label: 'Kicker / label' },
  { key: 'summary', label: 'Summary' },
  { key: 'category', label: 'Category' },
  { key: 'date', label: 'Date' },
  { key: 'source', label: 'Source' },
  { key: 'credit', label: 'Photo credit' },
  { key: 'quote', label: 'Quote' },
  { key: 'speaker', label: 'Quote speaker' },
  { key: 'stat_value', label: 'Figure (e.g. 48%)' },
  { key: 'stat_label', label: 'Figure label' },
  { key: 'key_point_1', label: 'Key point 1' },
  { key: 'key_point_2', label: 'Key point 2' },
  { key: 'key_point_3', label: 'Key point 3' },
  { key: 'photo', label: 'News photo', type: 'image' },
];

// Extra properties saved with every object (canvas.toObject(CUSTOM_PROPS)).
//   field          story field key (see FIELDS) or '' for static content
//   name           layer name shown in the editor
//   prefix/suffix  static text around the value, e.g. prefix "Source: "
//   designFontSize font size as designed; text shrinks from here down to minFontSize to fit
//   minFontSize    smallest allowed font size when shrinking
//   maxHeight      designed box height; text taller than this shrinks (0 = never shrink)
//   textCase       '' | 'upper' | 'lower'
//   hideIfEmpty    hide the element when the story has no value for its field (default true)
//   highlightFill / highlightBg   colours for the story's `highlight` phrase inside the bound text
//   photoGrayscale / photoContrast  filters for a photo frame (contrast -1..1, 0 = none)
//   photoFocusX / photoFocusY       0..1 crop focus for a photo frame (0.5 = centre)
//   showIf / hideIf  story field key: show the element only if that field has a value / hide it if it has one
//                    (e.g. a bullet shape with showIf "key_point_2", a summary with hideIf "key_point_1")
//   flowBelow / flowGap / flowMode  stack under another layer (by layer name) after the story is filled:
//                    top = that layer's bottom + flowGap ('below', default) or its top + flowGap ('top', e.g. a
//                    bullet next to its text). A hidden layer gives up its place (the next one moves up).
//   bgFill / bgPadX / bgPadY / bgRadius  "pill" behind a text: a padded box hugging the text (drawn by syncPills)
export const CUSTOM_PROPS = [
  'field', 'name', 'showIf', 'hideIf', 'flowBelow', 'flowGap', 'flowMode', 'prefix', 'suffix', 'designFontSize', 'minFontSize', 'maxHeight', 'textCase', 'hideIfEmpty',
  'highlightFill', 'highlightBg', 'bgFill', 'bgPadX', 'bgPadY', 'bgRadius', 'photoGrayscale', 'photoContrast', 'photoFocusX', 'photoFocusY',
  'selectable', 'evented', 'lockMovementX', 'lockMovementY', 'lockScalingX', 'lockScalingY', 'lockRotation', 'visible',
];

const clean = (v) => (v === null || v === undefined ? '' : String(v).replace(/\s+/g, ' ').trim());

/** Flatten a pipeline story (same shape as tpf/samples/*.json and the Worker posters) to field -> string. */
export function storyValues(s = {}) {
  const pts = Array.isArray(s.key_points) ? s.key_points : [];
  const stat = s.stat && typeof s.stat === 'object' ? s.stat : {};
  const v = {
    headline: s.headline, kicker: s.breaking ? (s.kicker || 'Breaking') : s.kicker, summary: s.summary,
    category: clean(s.category).replace(/-/g, ' '), date: s.date, source: s.source,
    credit: (s.image || s.photo) ? s.credit : '', // no photo on the poster -> no photo credit
    quote: s.quote, speaker: s.speaker, stat_value: s.stat_value ?? stat.value, stat_label: s.stat_label ?? stat.label,
    key_point_1: pts[0], key_point_2: pts[1], key_point_3: pts[2], photo: s.image || s.photo, highlight: s.highlight,
  };
  for (const k of Object.keys(v)) v[k] = clean(v[k]);
  return v;
}

const isText = (o) => o && (o.type === 'textbox' || o.type === 'Textbox' || o.type === 'i-text' || o.type === 'text');
const isFrame = (o) => o && o.field && FIELDS.find((f) => f.key === o.field)?.type === 'image';

function caseOf(text, c) {
  if (c === 'upper') return text.toUpperCase();
  if (c === 'lower') return text.toLowerCase();
  return text;
}

/** Wait until every font used by text objects is loaded, then drop Fabric's measurement cache. */
export async function ensureFonts(canvas, fabric) {
  if (typeof document === 'undefined' || !document.fonts) return;
  const want = new Set();
  canvas.getObjects().forEach((o) => {
    if (isText(o)) want.add(`${o.fontStyle || 'normal'} ${o.fontWeight || 400} 40px "${o.fontFamily}"`);
  });
  await Promise.all([...want].map((f) => document.fonts.load(f).catch(() => null)));
  await document.fonts.ready;
  fabric.cache?.clearFontCache?.();
  canvas.getObjects().forEach((o) => isText(o) && o.initDimensions && o.initDimensions());
}

/** Shrink a textbox from its designed size until it fits maxHeight and no single word is wider than the box. */
export function fitText(tb) {
  const top = tb.designFontSize || tb.fontSize;
  const min = Math.max(6, Math.min(tb.minFontSize || top, top));
  const fits = () => {
    tb.initDimensions();
    const tooTall = tb.maxHeight > 0 && tb.height > tb.maxHeight + 0.5;
    const tooWide = (tb.dynamicMinWidth || 0) > tb.width + 0.5;
    return !tooTall && !tooWide;
  };
  tb.set('fontSize', top);
  if (fits() || min >= top) return tb.fontSize;
  let lo = min, hi = top; // binary search the largest size that fits
  for (let i = 0; i < 12 && hi - lo > 0.5; i++) {
    const mid = (lo + hi) / 2;
    tb.set('fontSize', mid);
    if (fits()) lo = mid; else hi = mid;
  }
  tb.set('fontSize', Math.floor(lo));
  tb.initDimensions();
  return tb.fontSize;
}

function setHighlight(tb, phrase) {
  tb.set('styles', {});
  if (!phrase || !(tb.highlightFill || tb.highlightBg)) return;
  const i = tb.text.toLowerCase().indexOf(phrase.toLowerCase());
  if (i < 0) return;
  const style = {};
  if (tb.highlightFill) style.fill = tb.highlightFill;
  if (tb.highlightBg) style.textBackgroundColor = tb.highlightBg;
  tb.setSelectionStyles(style, i, i + phrase.length);
}

/** Load an image URL (data: URLs recommended in the renderer, so the canvas is never tainted). */
async function loadImage(fabric, url) {
  return fabric.FabricImage.fromURL(url, { crossOrigin: 'anonymous' });
}

/** Replace a photo-frame placeholder with the photo, cropped to cover the frame (honours focus + filters). */
async function fillFrame(canvas, frame, url, fabric) {
  const img = await loadImage(fabric, url);
  const fw = frame.width * (frame.scaleX || 1);
  const fh = frame.height * (frame.scaleY || 1);
  const iw = img.width, ih = img.height;
  if (!iw || !ih) throw new Error('photo has no size');
  const scale = Math.max(fw / iw, fh / ih);
  const cropW = fw / scale, cropH = fh / scale;
  const fx = frame.photoFocusX ?? 0.5, fy = frame.photoFocusY ?? 0.5;
  img.set({
    cropX: Math.max(0, (iw - cropW) * fx), cropY: Math.max(0, (ih - cropH) * fy), width: cropW, height: cropH,
    scaleX: scale, scaleY: scale, left: frame.left, top: frame.top, originX: frame.originX, originY: frame.originY,
    angle: frame.angle || 0, opacity: frame.opacity ?? 1, selectable: false, evented: false,
  });
  img.set({ field: frame.field, name: frame.name, _filledFrom: true });
  const filters = [];
  if (frame.photoGrayscale) filters.push(new fabric.filters.Grayscale());
  if (frame.photoContrast) filters.push(new fabric.filters.Contrast({ contrast: frame.photoContrast }));
  if (filters.length) { img.filters = filters; img.applyFilters(); }
  const idx = canvas.getObjects().indexOf(frame);
  canvas.insertAt(idx, img);
  frame.set('visible', false);
  return img;
}

/**
 * Fill a loaded template canvas with a story. Mutates the canvas: use it on a copy (render page, preview canvas),
 * never on the canvas being edited. Returns { missing: [fields with no value], errors: [...] }.
 */
export async function applyStory(canvas, story, fabric) {
  const v = storyValues(story);
  const missing = [], errors = [];
  await ensureFonts(canvas, fabric);
  for (const o of [...canvas.getObjects()]) {
    if ((o.showIf && !v[o.showIf]) || (o.hideIf && v[o.hideIf])) { o.set('visible', false); continue; }
    if (!o.field) continue;
    const val = v[o.field] || '';
    if (isFrame(o)) {
      if (!val) { missing.push(o.field); if (o.hideIfEmpty !== false) o.set('visible', false); continue; }
      try { await fillFrame(canvas, o, val, fabric); } catch (e) { errors.push(`${o.field}: ${e.message || e}`); }
      continue;
    }
    if (!isText(o)) continue;
    if (!val) { missing.push(o.field); if (o.hideIfEmpty !== false) o.set('visible', false); continue; }
    o.set('text', caseOf(`${o.prefix || ''}${val}${o.suffix || ''}`, o.textCase));
    if (o.field === 'headline' || o.field === 'quote') setHighlight(o, caseOf(v.highlight, o.textCase));
    if (o.type !== 'text' && o.type !== 'i-text') fitText(o);
  }
  applyFlow(canvas);
  syncPills(canvas, fabric);
  canvas.requestRenderAll?.();
  canvas.renderAll();
  return { missing, errors };
}

/** Move layers with `flowBelow` under (or level with) the named layer, so text stacks like an HTML column. */
export function applyFlow(canvas) {
  const objs = canvas.getObjects();
  const byName = new Map(objs.filter((o) => o.name && !o._pill && !o._filledFrom).map((o) => [o.name, o]));
  const done = new Set();
  const place = (o, depth) => {
    if (done.has(o) || depth > 30) return;
    done.add(o);
    const t = byName.get(o.flowBelow);
    if (!t || t === o) return;
    if (t.flowBelow) place(t, depth + 1);
    const gap = Number(o.flowGap) || 0;
    const r = t.getBoundingRect();
    let y;
    if (o.flowMode === 'top') y = r.top + gap;
    else y = t.visible ? r.top + r.height + gap : r.top;
    o.set('top', Math.round(y));
    o.setCoords();
  };
  objs.forEach((o) => o.flowBelow && place(o, 0));
}

/**
 * Draw the padded "pill" box behind every visible text that has `bgFill`. Pills are helper objects (never saved,
 * not selectable); call after any text/position change in the editor, applyStory calls it itself.
 */
export function syncPills(canvas, fabric) {
  canvas.getObjects().filter((o) => o._pill).forEach((o) => canvas.remove(o));
  const Rect = fabric.Rect;
  for (const tb of [...canvas.getObjects()]) {
    if (!isText(tb) || !tb.bgFill || !tb.visible || !tb.text) continue;
    tb.initDimensions?.();
    const n = tb._textLines?.length || 1;
    let w = 0;
    for (let i = 0; i < n; i++) w = Math.max(w, tb.getLineWidth(i));
    const sx = tb.scaleX || 1, sy = tb.scaleY || 1;
    const padX = tb.bgPadX ?? 14, padY = tb.bgPadY ?? 8;
    const h = tb.calcTextHeight ? tb.calcTextHeight() : tb.height;
    const dx = tb.textAlign === 'center' ? (tb.width - w) / 2 : tb.textAlign === 'right' ? tb.width - w : 0;
    const tl = tb.getPointByOrigin('left', 'top');
    const rect = new Rect({
      left: tl.x + dx * sx - padX, top: tl.y - padY, width: w * sx + 2 * padX, height: h * sy + 2 * padY,
      rx: tb.bgRadius || 0, ry: tb.bgRadius || 0, fill: tb.bgFill, opacity: tb.opacity ?? 1,
      selectable: false, evented: false, excludeFromExport: true, objectCaching: false,
    });
    rect._pill = true;
    canvas.insertAt(canvas.getObjects().indexOf(tb), rect);
  }
}

/** Bounding boxes of the bound fields after filling: { field: [x, y, w, h] } (for click-to-edit in dashboards). */
export function regions(canvas) {
  const out = {};
  canvas.getObjects().forEach((o) => {
    if (!o.field || !o.visible || o._pill) return;
    const r = o.getBoundingRect();
    const prev = out[o.field];
    const box = [r.left, r.top, r.left + r.width, r.top + r.height];
    out[o.field] = prev ? [Math.min(prev[0], box[0]), Math.min(prev[1], box[1]), Math.max(prev[2], box[2]), Math.max(prev[3], box[3])] : box;
  });
  for (const k of Object.keys(out)) {
    const [x0, y0, x1, y1] = out[k].map(Math.round);
    out[k] = [Math.max(0, x0), Math.max(0, y0), Math.min(W, x1) - Math.max(0, x0), Math.min(H, y1) - Math.max(0, y0)];
  }
  return out;
}

/** Template JSON -> plain object safe to save (custom props kept, filled photos never saved). */
export function serialize(canvas) {
  const json = canvas.toObject(CUSTOM_PROPS);
  json.objects = (json.objects || []).filter((o) => !o._filledFrom && !o._pill);
  json.width = W; json.height = H;
  return json;
}
