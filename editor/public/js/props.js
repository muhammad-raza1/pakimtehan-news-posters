// Properties panel for the selected object. Rebuilt on selection change; inputs apply live via delegation.
import { app, $, esc, PALETTE, FIELDS, families, variants, isTb, isImg, isLine, isFrame, typeOf, fieldLabel } from './core.js';
import { markChanged, refreshPills } from './canvas.js';

const num = (v, d = 0) => (Number.isFinite(parseFloat(v)) ? parseFloat(v) : d);
const hex = (c) => (/^#[0-9a-f]{6}$/i.test(c || '') ? c : '#000000');
const row = (label, html) => `<label class="f"><span>${label}</span>${html}</label>`;
const num_ = (k, v, extra = '') => `<input data-k="${k}" type="number" value="${esc(v)}" ${extra}>`;
const txt = (k, v) => `<input data-k="${k}" type="text" value="${esc(v)}">`;
const sel = (k, opts, cur) => `<select data-k="${k}">${opts.map(([v, l]) => `<option value="${esc(v)}"${String(v) === String(cur) ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select>`;
const chk = (k, label, on) => `<label class="chk"><input data-k="${k}" type="checkbox"${on ? ' checked' : ''}> ${label}</label>`;
const range = (k, v, min, max, step) => `<input data-k="${k}" type="range" min="${min}" max="${max}" step="${step}" value="${v}">`;
const color = (k, label, v) => `<div class="f"><span>${label}</span><div class="colorrow">
  <input data-k="${k}" type="color" value="${hex(v)}" aria-label="${label}">
  <div class="sw">${PALETTE.map((p) => `<button type="button" class="swatch" style="background:${p}" data-sw="${k}" data-val="${p}" title="${p}" aria-label="${label} ${p}"></button>`).join('')}
  <button type="button" class="swatch none" data-sw="${k}" data-val="" title="Remove" aria-label="${label} none">&times;</button></div></div></div>`;

export function renderProps() {
  const host = $('#propsBody');
  const o = app.canvas?.getActiveObject();
  if (!o) { host.innerHTML = '<p class="muted">Select an element on the canvas or in Layers. Add elements with the toolbar above.</p>'; return; }
  if (typeOf(o) === 'activeselection') { host.innerHTML = '<p class="muted">Several elements selected. Arrow keys move them, Delete removes them.</p>'; return; }

  const tb = isTb(o), img = isImg(o), line = isLine(o), frame = isFrame(o);
  const gradient = typeof o.fill === 'object' && o.fill !== null;
  const shape = !tb && !img && !line;
  const fieldOpts = tb
    ? [['', 'Static text'], ...FIELDS.filter((f) => f.type !== 'image').map((f) => [f.key, f.label])]
    : shape ? [['', 'Static'], ['photo', 'News photo (frame)']] : [['', 'Static']];
  let h = `<section><h3>Element</h3>
    ${row('Layer name', txt('name', o.name || ''))}
    ${row('Bound to', sel('field', fieldOpts, o.field || ''))}`;
  if (tb) {
    h += row('Sample or static text', `<textarea data-k="text" rows="2">${esc(o.text)}</textarea>`)
      + row('Prefix', txt('prefix', o.prefix || '')) + row('Suffix', txt('suffix', o.suffix || ''));
  }
  h += row('Opacity', range('opacity', o.opacity ?? 1, 0, 1, 0.01))
    + chk('hideIfEmpty', 'Hide when the story has no value', o.hideIfEmpty !== false)
    + '</section>';

  if (!line) {
    h += `<section><h3>Position and size</h3><div class="grid2">
      ${row('X', num_('x', Math.round(o.left)))}${row('Y', num_('y', Math.round(o.top)))}
      ${row('Width', num_('w', Math.round(o.getScaledWidth())))}
      ${tb ? '' : row('Height', num_('h', Math.round(o.getScaledHeight())))}</div></section>`;
  }

  if (tb) {
    const fams = families(), cur = o.fontFamily;
    const famOpts = fams.includes(cur) || !cur ? fams : [cur, ...fams];
    const vars = variants(cur);
    const varOpts = vars.length
      ? vars.map((v) => [`${v.weight}|${v.style}`, `${v.weight} ${v.style === 'italic' ? 'italic' : 'normal'}`])
      : [[`${o.fontWeight}|${o.fontStyle || 'normal'}`, `${o.fontWeight} ${o.fontStyle || 'normal'}`]];
    h += `<section><h3>Text</h3>
      ${row('Font', sel('family', famOpts.map((f) => [f, f]), cur))}
      ${row('Weight and style', sel('variant', varOpts, `${o.fontWeight}|${o.fontStyle || 'normal'}`))}
      <div class="grid2">${row('Font size', num_('fontSize', o.designFontSize || o.fontSize, 'min="6" step="1"'))}
      ${row('Min size', num_('minFontSize', o.minFontSize || '', 'min="6" step="1"'))}</div>
      ${row('Max box height (0 = none)', num_('maxHeight', o.maxHeight || 0, 'min="0" step="1"'))}
      <div class="grid2">${row('Line height', num_('lineHeight', o.lineHeight, 'step="0.01" min="0.5" max="2"'))}
      ${row('Letter spacing', num_('charSpacing', o.charSpacing || 0, 'step="10"'))}</div>
      ${row('Align', sel('textAlign', [['left', 'Left'], ['center', 'Centre'], ['right', 'Right'], ['justify', 'Justify']], o.textAlign))}
      ${row('Case', sel('textCase', [['', 'As typed'], ['upper', 'UPPERCASE'], ['lower', 'lowercase']], o.textCase || ''))}
      ${color('fill', 'Text colour', o.fill)}
      ${color('highlightFill', 'Highlight colour', o.highlightFill)}
      ${color('highlightBg', 'Highlight background', o.highlightBg)}
      <p class="hint">Highlight applies to the story's highlight phrase (headline and quote).</p>
      ${color('bgFill', 'Box behind text', o.bgFill)}
      <div class="grid2">${row('Box pad X', num_('bgPadX', o.bgPadX ?? 14, 'min="0" step="1"'))}
      ${row('Box pad Y', num_('bgPadY', o.bgPadY ?? 8, 'min="0" step="1"'))}</div>
      ${row('Box corner radius', num_('bgRadius', o.bgRadius || 0, 'min="0" step="1"'))}
      ${color('stroke', 'Outline', o.stroke)}
      ${row('Outline width', num_('strokeWidth', o.strokeWidth || 0, 'min="0" step="1"'))}</section>`;
  }
  if (shape || line) {
    h += '<section><h3>Shape</h3>';
    h += gradient ? '<p class="hint">Gradient overlay (black to transparent).</p>' : color('fill', line ? 'Line colour' : 'Fill', o.fill);
    h += color('stroke', 'Outline', o.stroke) + row('Outline width', num_('strokeWidth', o.strokeWidth || 0, 'min="0" step="1"'));
    if (!line && !gradient) h += row('Corner radius', num_('rx', o.rx || 0, 'min="0" step="1"'));
    h += '</section>';
  }
  if (frame) {
    h += `<section><h3>Photo frame (preview and render only)</h3>
      ${chk('photoGrayscale', 'Grayscale', o.photoGrayscale)}
      ${row('Contrast (-1 to 1)', range('photoContrast', o.photoContrast || 0, -1, 1, 0.05))}
      ${row('Focus X (0 left, 1 right)', range('photoFocusX', o.photoFocusX ?? 0.5, 0, 1, 0.01))}
      ${row('Focus Y (0 top, 1 bottom)', range('photoFocusY', o.photoFocusY ?? 0.5, 0, 1, 0.01))}</section>`;
  }
  host.innerHTML = h;
}

const SIMPLE = {
  name: 's', text: 's', prefix: 's', suffix: 's', hideIfEmpty: 'b', minFontSize: 'n', maxHeight: 'n', lineHeight: 'n',
  charSpacing: 'n', textAlign: 's', textCase: 's', strokeWidth: 'n', fill: 's', stroke: 's', highlightFill: 's', highlightBg: 's',
  photoGrayscale: 'b', photoContrast: 'n', photoFocusX: 'n', photoFocusY: 'n', opacity: 'n',
  bgFill: 's', bgPadX: 'n', bgPadY: 'n', bgRadius: 'n',
};

function valueOf(t) {
  if (t.type === 'checkbox') return t.checked;
  return t.value;
}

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
  try { await document.fonts.load(`${style} ${weight} 40px "${family}"`); } catch { /* fall back to system font */ }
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
  else if (k === 'name') { o.set({ name: v.trim() }); }
  else if (SIMPLE[k]) {
    const t = SIMPLE[k], val = t === 'n' ? num(v) : t === 'b' ? !!v : v;
    o.set(k, val);
  } else return;
  if (isTb(o)) o.initDimensions();
  o.setCoords();
  touch();
}

export function initProps() {
  const host = $('#propsBody');
  host.addEventListener('input', (e) => {
    const t = e.target;
    if (t.dataset.k && t.tagName !== 'SELECT' && t.type !== 'checkbox') apply(t.dataset.k, valueOf(t));
  });
  host.addEventListener('change', (e) => {
    const t = e.target;
    if (t.dataset.k && (t.tagName === 'SELECT' || t.type === 'checkbox')) apply(t.dataset.k, valueOf(t));
  });
  host.addEventListener('click', (e) => {
    const b = e.target.closest('[data-sw]');
    if (b) { apply(b.dataset.sw, b.dataset.val); renderProps(); }
  });
}
