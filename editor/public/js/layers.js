// Layers panel: objects top to bottom with select, rename, show/hide, lock and ordering.
import { app, $, esc, fieldLabel, typeOf } from './core.js';
import { markChanged, moveLayer } from './canvas.js';

const TYPE_NAMES = { textbox: 'Text', rect: 'Rectangle', image: 'Image', line: 'Line' };

export function renderLayers() {
  const host = $('#layerList');
  const c = app.canvas;
  if (!host || !c) return;
  const objs = c.getObjects(), active = c.getActiveObject();
  const rows = objs.map((o, i) => ({ o, i })).filter(({ o }) => !o._pill).reverse();
  host.innerHTML = rows.length ? rows.map(({ o, i }) => {
    const on = o === active ? ' on' : '';
    const badge = o.field ? fieldLabel(o.field) : 'static';
    const name = o.name || TYPE_NAMES[typeOf(o)] || 'Object';
    const hidden = o.visible === false, locked = o.selectable === false;
    return `<li class="layer${on}" data-i="${i}">
      <button type="button" class="mini" data-act="vis" aria-label="${hidden ? 'Show' : 'Hide'} ${esc(name)}">${hidden ? 'Show' : 'Hide'}</button>
      <input class="lname" value="${esc(name)}" aria-label="Layer name" data-i="${i}">
      <span class="badge">${esc(badge)}</span>
      <button type="button" class="mini" data-act="lock" aria-label="${locked ? 'Unlock' : 'Lock'} ${esc(name)}">${locked ? 'Unlock' : 'Lock'}</button>
    </li>`;
  }).join('') : '<li class="muted">No elements yet.</li>';
}

export function initLayers() {
  const host = $('#layerList');
  host.addEventListener('click', (e) => {
    const li = e.target.closest('.layer');
    if (!li || e.target.matches('input')) return;
    const c = app.canvas, o = c.getObjects()[+li.dataset.i];
    if (!o) return;
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'vis') {
      o.set('visible', o.visible === false);
      if (o.visible === false) c.discardActiveObject();
    } else if (act === 'lock') {
      const lock = o.selectable !== false;
      o.set({ selectable: !lock, evented: !lock });
      if (lock) c.discardActiveObject();
    } else if (o.selectable !== false && o.visible !== false) {
      c.setActiveObject(o);
    }
    c.requestRenderAll();
    markChanged();
    renderLayers();
    app.hooks.props();
  });
  host.addEventListener('change', (e) => {
    if (!e.target.matches('.lname')) return;
    const o = app.canvas.getObjects()[+e.target.dataset.i];
    if (!o) return;
    o.set('name', e.target.value.trim() || 'Object');
    markChanged();
    renderLayers();
  });
  $('#layerOps').addEventListener('click', (e) => {
    const op = e.target.closest('[data-op]')?.dataset.op;
    if (op) moveLayer(op);
  });
}
