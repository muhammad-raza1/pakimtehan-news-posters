// Fabric canvas: creation, zoom, object factories, textbox scaling rule, history (undo/redo), load/export.
import { app, fabric, W, H, CUSTOM_PROPS, serialize, ensureFonts, syncPills, toast, $, isTb, fieldLabel } from './core.js';

const hist = { timer: 0 };

export function createCanvas(el) {
  const c = new fabric.Canvas(el, {
    width: W, height: H, backgroundColor: '#000000', preserveObjectStacking: true,
    selectionColor: 'rgba(229,25,45,0.12)', selectionBorderColor: '#e5192d', borderColor: '#e5192d',
    cornerColor: '#ffffff', cornerStrokeColor: '#000000', cornerSize: 10, transparentCorners: false,
  });
  app.canvas = c;
  // pill helper rects (_pill) never count as user edits; app.restoring suppresses handlers during sync
  const userObj = (e) => !app.restoring && !e.target?._pill;
  c.on('object:added', (e) => { if (!userObj(e)) return; refreshPills(); markChanged(); app.hooks.layers(); });
  c.on('object:removed', (e) => { if (!userObj(e)) return; refreshPills(); markChanged(); app.hooks.layers(); });
  c.on('object:modified', (e) => { if (!userObj(e)) return; bakeText(e.target); refreshPills(); markChanged(); app.hooks.layers(); app.hooks.props(); });
  c.on('object:moving', (e) => { if (!userObj(e)) return; snapCentre(e); refreshPills(); });
  c.on('object:scaling', (e) => { if (userObj(e)) refreshPills(); });
  c.on('text:changed', () => { refreshPills(); markChanged(); });
  c.on('editing:exited', () => { refreshPills(); markChanged(); });
  c.on('mouse:up', () => { if (app.guideX !== null || app.guideY !== null) { app.guideX = app.guideY = null; c.requestRenderAll(); } });
  ['selection:created', 'selection:updated', 'selection:cleared'].forEach((ev) => c.on(ev, () => app.hooks.select()));
  c.on('after:render', drawOverlay);
  applyZoom();
  return c;
}

// ---------- zoom ----------
function fitScale() {
  const st = $('#stage');
  if (!st || !st.clientWidth) return app.zoom;
  return Math.max(0.1, Math.min((st.clientWidth - 48) / W, (st.clientHeight - 48 - 60) / H));
}
export function applyZoom() {
  const c = app.canvas;
  if (!c) return;
  if (app.fit) app.zoom = fitScale();
  c.setDimensions({ width: W * app.zoom, height: H * app.zoom });
  c.setZoom(app.zoom);
  c.calcOffset();
  c.requestRenderAll();
  $('#zoomLabel').textContent = `${Math.round(app.zoom * 100)}%`;
}
export function zoomBy(f) { app.fit = false; app.zoom = Math.min(3, Math.max(0.1, app.zoom * f)); applyZoom(); }
export function fitZoom() { app.fit = true; applyZoom(); }

/** Run fn with the canvas at 1:1 (zoom reset), then restore the view. Used for thumbnails and PNG export. */
export function exportAt1(fn) {
  const c = app.canvas, z = app.zoom;
  c.setZoom(1);
  c.setDimensions({ width: W, height: H });
  try { return fn(c); } finally {
    c.setDimensions({ width: W * z, height: H * z });
    c.setZoom(z);
    c.calcOffset();
    c.requestRenderAll();
  }
}

export function makeThumb() {
  return exportAt1((c) => {
    let url = c.toDataURL({ format: 'jpeg', quality: 0.7, multiplier: 0.25 });
    if (url.length > 300000) url = c.toDataURL({ format: 'jpeg', quality: 0.5, multiplier: 0.25 });
    return url;
  });
}

// ---------- object factories (all objects are added on top and selected) ----------
function addObj(o) {
  const c = app.canvas;
  c.add(o);
  o.setCoords();
  c.setActiveObject(o);
  c.requestRenderAll();
  app.hooks.layers();
  return o;
}

export function addText(field = '') {
  const label = fieldLabel(field) || 'Text';
  const fam = app.fonts[0] || { family: 'Arial', weight: 400, style: 'normal' };
  const tb = new fabric.Textbox(field ? `[${label}]` : 'Text', {
    left: 80, top: 300, width: 920, fontFamily: fam.family, fontWeight: fam.weight, fontStyle: fam.style,
    fontSize: 88, lineHeight: 1.05, fill: '#ffffff', textAlign: 'left',
  });
  tb.set({
    field, name: field ? label : 'Text', designFontSize: 88, minFontSize: 53, maxHeight: 0,
    textCase: '', prefix: '', suffix: '', hideIfEmpty: true, highlightFill: '', highlightBg: '',
  });
  return addObj(tb);
}

export function addFrame() {
  const r = new fabric.Rect({ left: 60, top: 380, width: 960, height: 700, fill: '#3d3d3d', stroke: '#c7c7c7', strokeWidth: 4, strokeDashArray: [18, 12] });
  r.set({ field: 'photo', name: 'News photo', photoFocusX: 0.5, photoFocusY: 0.5, photoGrayscale: false, photoContrast: 0, hideIfEmpty: true });
  return addObj(r);
}

export function addRect() {
  const r = new fabric.Rect({ left: 80, top: 1000, width: 400, height: 200, fill: '#e5192d' });
  r.set({ name: 'Rectangle', field: '' });
  return addObj(r);
}

export function addLine() {
  const l = new fabric.Line([80, 1000, 1000, 1000], { stroke: '#e5192d', strokeWidth: 8 });
  l.set({ name: 'Line', field: '' });
  return addObj(l);
}

/** Black-to-transparent overlay band for photo legibility. */
export function addGradient(pos) {
  const top = pos === 'top';
  const fill = new fabric.Gradient({
    type: 'linear', gradientUnits: 'percentage',
    coords: { x1: 0, y1: top ? 0 : 1, x2: 0, y2: top ? 1 : 0 },
    colorStops: [{ offset: 0, color: 'rgba(0,0,0,0.85)' }, { offset: 1, color: 'rgba(0,0,0,0)' }],
  });
  const r = new fabric.Rect({ left: 0, top: top ? 0 : H - 540, width: W, height: 540, fill, strokeWidth: 0 });
  r.set({ name: top ? 'Gradient (top)' : 'Gradient (bottom)', field: '' });
  return addObj(r);
}

export async function addLogo(variant) {
  const img = await fabric.FabricImage.fromURL(`/assets/tpf-logo-${variant}.png`);
  img.scaleToWidth(240);
  img.set({ left: 60, top: 60, name: `Logo (${variant})`, field: '' });
  return addObj(img);
}

export async function addImageUrl(url, name = 'Image') {
  const img = await fabric.FabricImage.fromURL(url, { crossOrigin: 'anonymous' });
  if (img.width > 700) img.scaleToWidth(700);
  img.set({ name, field: '', left: (W - img.getScaledWidth()) / 2, top: (H - img.getScaledHeight()) / 2 });
  return addObj(img);
}

// ---------- editing operations on the active object ----------
export async function duplicateSelected() {
  const c = app.canvas, o = c.getActiveObject();
  if (!o || typeof o.clone !== 'function' || typeof o.toObject !== 'function' || o.type === 'activeselection') return;
  const copy = await o.clone(CUSTOM_PROPS);
  copy.set({ left: o.left + 24, top: o.top + 24, name: `${o.name || 'Object'} copy` });
  c.add(copy);
  copy.setCoords();
  c.setActiveObject(copy);
  c.requestRenderAll();
}

export function deleteSelected() {
  const c = app.canvas, objs = c.getActiveObjects();
  if (!objs.length) return;
  c.discardActiveObject();
  objs.forEach((o) => c.remove(o));
  c.requestRenderAll();
}

export function nudge(dx, dy) {
  const c = app.canvas, o = c.getActiveObject();
  if (!o) return;
  o.set({ left: o.left + dx, top: o.top + dy });
  o.setCoords();
  c.requestRenderAll();
  markChanged();
}

export function moveLayer(op) {
  const c = app.canvas, o = c.getActiveObject();
  if (!o) return;
  const ops = {
    up: () => c.bringObjectForward(o), down: () => c.sendObjectBackwards(o),
    front: () => c.bringObjectToFront(o), back: () => c.sendObjectToBack(o),
  };
  ops[op]?.();
  c.requestRenderAll();
  markChanged();
  app.hooks.layers();
}

/** Textbox scaling rule: bake scale into width (and font size for uniform scaling); maxHeight = resulting box height. */
export function bakeText(o) {
  if (!isTb(o)) return;
  const sx = o.scaleX || 1, sy = o.scaleY || 1;
  if (Math.abs(sx - 1) < 1e-3 && Math.abs(sy - 1) < 1e-3) return;
  const uniform = Math.abs(sx - sy) < 0.01;
  const boxH = Math.round(o.height * sy);
  if (uniform && Math.abs(sx - 1) > 1e-3) {
    const f = (v) => Math.round(v * sx * 10) / 10;
    o.set({ fontSize: f(o.fontSize), designFontSize: f(o.designFontSize || o.fontSize) });
    if (o.minFontSize) o.set({ minFontSize: f(o.minFontSize) });
  }
  o.set({ width: Math.max(20, Math.round(o.width * sx)), scaleX: 1, scaleY: 1 });
  o.initDimensions();
  if (sy !== 1 || uniform) o.set({ maxHeight: boxH });
  else if (o.maxHeight > 0) o.set({ maxHeight: Math.round(o.height) });
  o.setCoords();
}

/** Re-draw the padded boxes behind texts (fill.js syncPills). Quiet: never marks changes. */
export function refreshPills() {
  const c = app.canvas;
  if (!c) return;
  const was = app.restoring;
  app.restoring = true;
  try { syncPills(c, fabric); } finally { app.restoring = was; }
  app.hooks.layers();
}

// Centre snapping: snaps to the canvas centre lines and draws guides while moving.
function snapCentre(e) {
  const o = e.target, p = o.getCenterPoint(), T = 6;
  app.guideX = null; app.guideY = null;
  if (Math.abs(p.x - W / 2) < T) { o.set({ left: o.left + W / 2 - p.x }); app.guideX = W / 2; }
  if (Math.abs(p.y - H / 2) < T) { o.set({ top: o.top + H / 2 - p.y }); app.guideY = H / 2; }
  o.setCoords();
}

// Editor-only overlay (never serialized): "PHOTO" label on frames and centre guides.
function drawOverlay() {
  const c = app.canvas;
  if (!c || !c.contextContainer) return;
  const ctx = c.getContext(), r = c.getRetinaScaling ? c.getRetinaScaling() : 1, v = c.viewportTransform;
  const P = (x, y) => [(x * v[0] + y * v[2] + v[4]) * r, (x * v[1] + y * v[3] + v[5]) * r];
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.font = `600 ${15 * r}px system-ui, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = 'rgba(255,255,255,0.8)';
  c.getObjects().forEach((o) => {
    if (o.field !== 'photo' || o.visible === false) return;
    const b = o.getBoundingRect();
    const [x1, y1] = P(b.left, b.top), [x2, y2] = P(b.left + b.width, b.top + b.height);
    ctx.fillText('PHOTO', (x1 + x2) / 2, (y1 + y2) / 2);
  });
  ctx.strokeStyle = '#e5192d';
  ctx.lineWidth = 1 * r;
  if (app.guideX !== null) { const [a, b] = P(app.guideX, 0), [a2, b2] = P(app.guideX, H); ctx.beginPath(); ctx.moveTo(a, b); ctx.lineTo(a2, b2); ctx.stroke(); }
  if (app.guideY !== null) { const [a, b] = P(0, app.guideY), [a2, b2] = P(W, app.guideY); ctx.beginPath(); ctx.moveTo(a, b); ctx.lineTo(a2, b2); ctx.stroke(); }
  ctx.restore();
}

// ---------- history, dirty state ----------
export const snapshot = () => JSON.stringify(serialize(app.canvas));
const metaSig = () => JSON.stringify([app.tpl.name, app.tpl.meta, app.tpl.published]);

function refreshDirty() {
  app.dirty = snapshot() !== app.saved || metaSig() !== app.savedMeta;
  app.hooks.header();
}

/** Call after any user edit. Debounced so typing creates one undo step. */
export function markChanged() {
  if (app.restoring || !app.canvas) return;
  app.dirty = true;
  app.hooks.header();
  clearTimeout(hist.timer);
  hist.timer = setTimeout(flushHistory, 300);
}

export function flushHistory() {
  clearTimeout(hist.timer);
  if (app.restoring || !app.canvas || !app.last) return;
  const cur = snapshot();
  if (cur !== app.last) {
    app.undo.push(app.last);
    if (app.undo.length > 50) app.undo.shift();
    app.redo = [];
    app.last = cur;
  }
  refreshDirty();
}

export function resetHistory() {
  clearTimeout(hist.timer);
  app.undo = []; app.redo = [];
  app.last = snapshot();
  app.saved = app.last;
  app.savedMeta = metaSig();
  app.dirty = false;
  app.hooks.header();
}

export function markSaved() {
  app.saved = snapshot();
  app.savedMeta = metaSig();
  refreshDirty();
}

export async function undo() {
  flushHistory();
  if (!app.undo.length) return toast('Nothing to undo');
  app.redo.push(app.last);
  await loadJSON(JSON.parse(app.undo.pop()));
  app.last = snapshot();
  refreshDirty();
}

export async function redo() {
  flushHistory();
  if (!app.redo.length) return toast('Nothing to redo');
  app.undo.push(app.last);
  await loadJSON(JSON.parse(app.redo.pop()));
  app.last = snapshot();
  refreshDirty();
}

/** Load a template JSON into the editing canvas (never marks changes). */
export async function loadJSON(json) {
  const c = app.canvas;
  app.restoring = true;
  try {
    c.discardActiveObject();
    await c.loadFromJSON(json);
    c.backgroundColor = json.background ?? json.backgroundColor ?? '#000000';
    await ensureFonts(c, fabric);
    c.getObjects().forEach((o) => { if (isTb(o) && o.field && !String(o.text || '').trim()) o.set('text', `[${fieldLabel(o.field)}]`); });
    syncPills(c, fabric);
  } finally {
    app.restoring = false;
  }
  applyZoom();
  c.requestRenderAll();
  app.hooks.select();
}

export function setBackground(hex) {
  app.canvas.backgroundColor = hex;
  app.canvas.requestRenderAll();
  markChanged();
}
