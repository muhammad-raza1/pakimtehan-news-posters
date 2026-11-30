// Inspector "Design" tab: grouped sections for the selected object, or the canvas settings when nothing is selected.
// Inputs apply live through delegated listeners (data-k = property, data-sw = colour swatch target).
import { app, $, esc, PALETTE, FIELDS, families, variants, isTb, isImg, isLine, isFrame, typeOf, fieldLabel } from './core.js';
import { markChanged, refreshPills, setBackground } from './canvas.js';

const num = (v, d = 0) => (Number.isFinite(parseFloat(v)) ? parseFloat(v) : d);
const hex = (c) => (/^#[0-9a-f]{6}$/i.test(c || '') ? c : '#000000');
const f = (label, html) => `<label class="f"><span>${label}</span>${html}</label>`;
const txt = (k, v) => `<input data-k="${k}" type="text" value="${esc(v)}">`;
const numIn = (k, v, unit = '', attrs = '') => (unit
  ? `<span class="unit"><input data-k="${k}" type="number" value="${esc(v)}" ${attrs}><em>${unit}</em></span>`
  : `<input data-k="${k}" type="number" value="${esc(v)}" ${attrs}>`);
const sel = (k, opts, cur) => `<select data-k="${k}">${opts.map(([v, l]) => `<option value="${esc(v)}"${String(v) === String(cur) ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select>`;
const chk = (k, label, on) => `<label class="chk"><input data-k="${k}" type="checkbox"${on ? ' checked' : ''}> ${label}</label>`;
const range = (k, v, min, max, step) => `<input data-k="${k}" type="range" min="${min}" max="${max}" step="${step}" value="${v}">`;
const sec = (title, body) => `<section class="sec"><h4>${title}</h4>${body}</section>`;
const colour = (k, label, v) => f(label, `<div class="colorrow">
  <input data-k="${k}" type="color" value="${hex(v)}" aria-label="${label}">
  <div class="sw">${PALETTE.map((p) => `<button type="button" class="swatch" style="background:${p}" data-sw="${k}" data-val="${p}" title="${p}" aria-label="${label} ${p}"></button>`).join('')}
  <button type="button" class="swatch none" data-sw="${k}" data-val="" title="Remove" aria-label="${label}: none"></button></div></div>`);

function emptyState() {
  const bg = app.canvas?.backgroundColor || '#000000';
  return `<div class="empty">
      <svg class="ic"><use href="#i-sliders"/></svg>
      <h3>Select an element to edit it</h3>
      <p>Click an element on the canvas, or pick one in Layers. Press Delete to remove, Ctrl+D to duplicate.</p>
    </div>
    ${sec('Canvas', f('Background', `<div class="colorrow">
      <input id="bgColor" data-canvas-bg type="color" value="${hex(bg)}" aria-label="Canvas background">
      <div class="sw">${['#050505', '#0a0a0a', '#ffffff', '#262626', '#8a8a8a', '#e5192d', '#9d0f1f']
        .map((c) => `<button type="button" class="swatch" style="background:${c}" data-bg="${c}" title="${c}" aria-label="Background ${c}"></button>`).join('')}</div></div>`))}`;
}

export function renderProps() {
  const host = $('#propsBody');
  const o = app.canvas?.getActiveObject();
  if (!o) { host.innerHTML = emptyState(); return; }
  if (typeOf(o) === 'activeselection') {
    host.innerHTML = `<div class="empty"><svg class="ic"><use href="#i-layers"/></svg><h3>${app.canvas.getActiveObjects().length} elements selected</h3><p>Arrow keys move them together. Delete removes them.</p></div>`;
    return;
  }
  const tb = isTb(o), img = isImg(o), line = isLine(o), frame = isFrame(o);
  const gradient = typeof o.fill === 'object' && o.fill !== null;
  const shape = !tb && !img && !line;
  const fieldOpts = tb
    ? [['', 'Static text'], ...FIELDS.filter((x) => x.type !== 'image').map((x) => [x.key, x.label])]
    : shape ? [['', 'Static'], ['photo', 'News photo (frame)']] : [['', 'Static']];
  const kind = tb ? 'Text' : img ? 'Image' : line ? 'Line' : frame ? 'Photo frame' : gradient ? 'Overlay' : 'Shape';

  let h = `<div class="kind-head"><span class="badge">${kind}</span><span class="muted">${esc(o.name || '')}</span></div>`;
  h += sec('Content', [
    f('Layer name', txt('name', o.name || '')),
    f('Bound to', sel('field', fieldOpts, o.field || '')),
    tb ? f('Text (sample or static)', `<textarea data-k="text" rows="2">${esc(o.text)}</textarea>`) : '',
    tb ? `<div class="grid2">${f('Prefix', txt('prefix', o.prefix || ''))}${f('Suffix', txt('suffix', o.suffix || ''))}</div>` : '',
  ].join(''));

  if (tb) {
    const fams = families(), cur = o.fontFamily;
    const famOpts = fams.includes(cur) || !cur ? fams : [cur, ...fams];
    const vars = variants(cur);
    const varOpts = vars.length
      ? vars.map((v) => [`${v.weight}|${v.style}`, `${v.weight} ${v.style === 'italic' ? 'italic' : 'normal'}`])
      : [[`${o.fontWeight}|${o.fontStyle || 'normal'}`, `${o.fontWeight} ${o.fontStyle || 'normal'}`]];
    h += sec('Typography', [
      f('Font', sel('family', famOpts.map((x) => [x, x]), cur)),
      f('Weight and style', sel('variant', varOpts, `${o.fontWeight}|${o.fontStyle || 'normal'}`)),
      `<div class="grid2">${f('Size', numIn('fontSize', o.designFontSize || o.fontSize, 'px', 'min="6" step="1"'))}
        ${f('Min size', numIn('minFontSize', o.minFontSize || '', 'px', 'min="6" step="1"'))}</div>`,
      `<div class="grid2">${f('Line height', numIn('lineHeight', o.lineHeight, '', 'step="0.01" min="0.5" max="2"'))}
        ${f('Tracking', numIn('charSpacing', o.charSpacing || 0, '', 'step="10"'))}</div>`,
      `<div class="grid2">${f('Align', sel('textAlign', [['left', 'Left'], ['center', 'Centre'], ['right', 'Right'], ['justify', 'Justify']], o.textAlign))}
        ${f('Case', sel('textCase', [['', 'As typed'], ['upper', 'UPPER'], ['lower', 'lower']], o.textCase || ''))}</div>`,
      f('Max box height', numIn('maxHeight', o.maxHeight || 0, 'px', 'min="0" step="1"')),
    ].join(''));
    h += sec('Fill and box', [
      colour('fill', 'Text colour', o.fill),
      colour('highlightFill', 'Highlight colour', o.highlightFill),
      colour('highlightBg', 'Highlight background', o.highlightBg),
      colour('bgFill', 'Box behind text', o.bgFill),
      `<div class="grid2">${f('Box pad X', numIn('bgPadX', o.bgPadX ?? 14, 'px', 'min="0" step="1"'))}
        ${f('Box pad Y', numIn('bgPadY', o.bgPadY ?? 8, 'px', 'min="0" step="1"'))}</div>`,
      f('Box corner radius', numIn('bgRadius', o.bgRadius || 0, 'px', 'min="0" step="1"')),
      `<p class="hint">Highlight applies to the story's highlight phrase (headline and quote).</p>`,
      colour('stroke', 'Outline', o.stroke),
      f('Outline width', numIn('strokeWidth', o.strokeWidth || 0, 'px', 'min="0" step="1"')),
    ].join(''));
  }
  if (shape || line) {
    h += sec('Fill and outline', [
      gradient ? `<p class="hint">Gradient overlay: black fading to transparent.</p>` : colour('fill', line ? 'Line colour' : 'Fill', o.fill),
      colour('stroke', 'Outline', o.stroke),
      f('Outline width', numIn('strokeWidth', o.strokeWidth || 0, 'px', 'min="0" step="1"')),
      !line && !gradient ? f('Corner radius', numIn('rx', o.rx || 0, 'px', 'min="0" step="1"')) : '',
    ].join(''));
  }
  if (frame) {
    h += sec('Photo', [
      chk('photoGrayscale', 'Grayscale', o.photoGrayscale),
      f('Contrast', range('photoContrast', o.photoContrast || 0, -1, 1, 0.05)),
      `<div class="grid2">${f('Focus X', range('photoFocusX', o.photoFocusX ?? 0.5, 0, 1, 0.01))}
        ${f('Focus Y', range('photoFocusY', o.photoFocusY ?? 0.5, 0, 1, 0.01))}</div>`,
      `<p class="hint">Applies to the preview and rendered posters only.</p>`,
    ].join(''));
  }

  const pos = [
    `<div class="grid2">${f('X', numIn('x', Math.round(o.left), 'px'))}${f('Y', numIn('y', Math.round(o.top), 'px'))}</div>`,
    line ? '' : `<div class="grid2">${f('Width', numIn('w', Math.round(o.getScaledWidth()), 'px'))}${tb ? '' : f('Height', numIn('h', Math.round(o.getScaledHeight()), 'px'))}</div>`,
    f('Opacity', range('opacity', o.opacity ?? 1, 0, 1, 0.01)),
    chk('hideIfEmpty', 'Hide when the story has no value', o.hideIfEmpty !== false),
  ].join('');
  h += sec('Layout', pos);

  // Story rules: applied when a story is filled in (preview + rendered posters), not while editing.
  const storyFields = [['', 'Always'], ...FIELDS.map((x) => [x.key, x.label])];
  const layers = [['', 'None (fixed position)'], ...app.canvas.getObjects()
    .filter((x) => x !== o && x.name && !x._pill).map((x) => [x.name, x.name])];
  h += sec('Story rules', [
    f('Show only if story has', sel('showIf', storyFields, o.showIf || '')),
    f('Hide if story has', sel('hideIf', [['', 'Never'], ...FIELDS.map((x) => [x.key, x.label])], o.hideIf || '')),
    f('Place below layer', sel('flowBelow', layers, o.flowBelow || '')),
    o.flowBelow ? `<div class="grid2">${f('Gap', numIn('flowGap', Math.round(o.flowGap || 0), 'px'))}
      ${f('Position', sel('flowMode', [['', 'Under it'], ['top', 'Level with it']], o.flowMode || ''))}</div>` : '',
    `<p class="hint">"Place below" moves this element under another one when the story is filled in, so long headlines push the text down instead of overlapping it.</p>`,
  ].join(''));
  host.innerHTML = h;
}

const SIMPLE = {
  name: 's', text: 's', prefix: 's', suffix: 's', hideIfEmpty: 'b', minFontSize: 'n', maxHeight: 'n', lineHeight: 'n',
  charSpacing: 'n', textAlign: 's', textCase: 's', strokeWidth: 'n', fill: 's', stroke: 's', highlightFill: 's', highlightBg: 's',
  photoGrayscale: 'b', photoContrast: 'n', photoFocusX: 'n', photoFocusY: 'n', opacity: 'n',
  bgFill: 's', bgPadX: 'n', bgPadY: 'n', bgRadius: 'n',
  showIf: 's', hideIf: 's', flowBelow: 's', flowGap: 'n', flowMode: 's',
};

const valueOf = (t) => (t.type === 'checkbox' ? t.checked : t.value);

function setSize(o, k, v) {
  const n = Math.max(1, num(v, 1));
  if (isImg(o)) {
    if (k === 'w') o.scaleX = n / o.width; else o.scaleY = n / o.height;
  } else if (isTb(o)) {
    if (k === 'w') o.set({ width: n, scaleX: 1, scaleY: 1 });
  } else if (k === 'w') {
    o.set({ width: n / (o.scaleX || 1) });
  } else {
    o.set({ height: n / (o.scaleY || 1) });
  }
}

async function setFont(o, family, weight, style) {
  try { await document.fonts.load(`${style} ${weight} 40px "${family}"`); } catch { /* system fallback */ }
  o.set({ fontFamily: family, fontWeight: weight, fontStyle: style });
  o.initDimensions();
  touch();
}

async function setFamily(o, family) {
  const vs = variants(family);
  const pick = vs.find((v) => v.weight === 400 && v.style === 'normal') || vs[0];
  if (!pick) { await setFont(o, family, o.fontWeight, o.fontStyle || 'normal'); return; }
  await setFont(o, family, pick.weight, pick.style);
  renderProps();
}

function touch() {
  refreshPills();
  app.canvas.requestRenderAll();
  markChanged();
  app.hooks.layers();
}

function apply(k, v) {
  const o = app.canvas?.getActiveObject();
  if (!o) return;
  if (k === 'family') return setFamily(o, v);
  if (k === 'variant') { const [w, s] = String(v).split('|'); return setFont(o, o.fontFamily, num(w, 400), s || 'normal'); }
  if (k === 'field') {
    o.set({ field: v });
    if (isTb(o) && (!o.text || /^\[.*\]$/.test(o.text))) o.set({ text: v ? `[${fieldLabel(v)}]` : 'Text' });
    if (isTb(o)) o.initDimensions();
    return touch();
  }
  if (k === 'fontSize') { const n = Math.max(6, num(v, 88)); o.set({ fontSize: n, designFontSize: n }); if (isTb(o)) o.initDimensions(); return touch(); }
  if (k === 'x') o.set({ left: num(v) });
  else if (k === 'y') o.set({ top: num(v) });
  else if (k === 'w' || k === 'h') setSize(o, k, v);
  else if (k === 'rx') o.set({ rx: num(v), ry: num(v) });
  else if (SIMPLE[k]) {
    const t = SIMPLE[k];
    o.set(k, t === 'n' ? num(v) : t === 'b' ? !!v : v);
    if (k === 'flowBelow') queueMicrotask(renderProps);
  } else return;
  if (isTb(o)) o.initDimensions();
  o.setCoords();
  touch();
}

export function initProps() {
  const host = $('#propsBody');
  host.addEventListener('input', (e) => {
    const t = e.target;
    if (t.dataset.canvasBg !== undefined) return setBackground(t.value);
    if (t.dataset.k && t.tagName !== 'SELECT' && t.type !== 'checkbox') apply(t.dataset.k, valueOf(t));
  });
  host.addEventListener('change', (e) => {
    const t = e.target;
    if (t.dataset.k && (t.tagName === 'SELECT' || t.type === 'checkbox')) apply(t.dataset.k, valueOf(t));
  });
  host.addEventListener('click', (e) => {
    const b = e.target.closest('[data-sw]');
    if (b) { apply(b.dataset.sw, b.dataset.val); renderProps(); return; }
    const bg = e.target.closest('[data-bg]');
    if (bg) { $('#bgColor').value = bg.dataset.bg; setBackground(bg.dataset.bg); }
  });
}
