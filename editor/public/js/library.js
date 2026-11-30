// Template library sidebar: list, new/duplicate/rename/delete, settings form, unsaved-change guard.
import { app, $, esc, defaultMeta, parseMaybe, toast, fabric, W, applyStory } from './core.js';
import { api } from './api.js';
import { loadJSON, resetHistory, markChanged } from './canvas.js';
import { getSamples, proxied } from './preview.js';

let list = [];
const thumbQueue = [], thumbSeen = new Set();
let thumbBusy = false;

export function guardDirty() {
  return !app.dirty || confirm('You have unsaved changes. Discard them?');
}

export async function refreshLibrary() {
  try { list = await api('/api/templates'); } catch { list = list || []; }
  renderList();
  list.forEach((t) => { if (!t.thumb && !thumbSeen.has(t.id)) { thumbSeen.add(t.id); thumbQueue.push(t.id); } });
  runThumbs();
}

// Templates without a thumb (e.g. seeds) get one generated in the background, one at a time.
async function runThumbs() {
  if (thumbBusy) return;
  thumbBusy = true;
  while (thumbQueue.length) {
    const id = thumbQueue.shift();
    try { await makeLibraryThumb(id); } catch { /* skip this template */ }
    await new Promise((r) => setTimeout(r, 300));
  }
  thumbBusy = false;
}

async function makeLibraryThumb(id) {
  const t = await api(`/api/templates/${encodeURIComponent(id)}`, { quiet: true });
  if (t.thumb) return;
  const story = { ...(getSamples()[0] || {}) };
  if (typeof story.image === 'string' && /^https?:/i.test(story.image)) story.image = proxied(story.image);
  const sc = new fabric.StaticCanvas(document.createElement('canvas'), { width: W, height: W * 1.25, backgroundColor: '#000000' });
  try {
    await sc.loadFromJSON(parseMaybe(t.json));
    sc.backgroundColor = parseMaybe(t.json).background ?? '#000000';
    await applyStory(sc, story, fabric);
    sc.renderAll();
    let thumb = sc.toDataURL({ format: 'jpeg', quality: 0.7, multiplier: 0.25 });
    if (thumb.length > 300000) thumb = sc.toDataURL({ format: 'jpeg', quality: 0.5, multiplier: 0.25 });
    await api(`/api/templates/${encodeURIComponent(id)}`, { method: 'PUT', body: { thumb }, quiet: true });
    const e = list.find((x) => x.id === id);
    if (e) e.thumb = thumb;
    renderList();
  } finally {
    sc.dispose?.();
  }
}

function renderList() {
  const host = $('#tplList');
  host.innerHTML = list.length ? list.map((t) => `
    <li><button type="button" class="tpl${t.id === app.tpl.id ? ' on' : ''}" data-id="${esc(t.id)}" aria-current="${t.id === app.tpl.id}">
      ${t.thumb ? `<img src="${esc(t.thumb)}" alt="" loading="lazy">` : '<span class="thumbph"></span>'}
      <span class="tplname">${esc(t.name)}</span>
      <span class="${t.published ? 'pub' : 'draft'}">${t.published ? 'Live' : 'Draft'}</span>
    </button></li>`).join('') : '<li class="muted">No saved templates yet.</li>';
}

export function syncSettings() {
  const t = app.tpl;
  $('#sName').value = t.name || '';
  $('#sPub').checked = !!t.published;
  $('#sNeedsPhoto').checked = !!t.meta.needs_photo;
  $('#sUse').value = t.meta.use_for || 'any';
  $('#sNotes').value = t.meta.notes || '';
}

export async function newTemplate() {
  if (!guardDirty()) return;
  app.tpl = { id: null, name: 'Untitled', meta: defaultMeta(), published: 0 };
  await loadJSON({ objects: [], background: '#000000' });
  resetHistory();
  syncSettings();
  renderList();
}

export async function openTemplate(id) {
  if (!guardDirty()) return;
  try {
    const t = await api(`/api/templates/${encodeURIComponent(id)}`);
    app.tpl = { id: t.id, name: t.name, meta: { ...defaultMeta(), ...parseMaybe(t.meta || {}) }, published: t.published ? 1 : 0 };
    await loadJSON(parseMaybe(t.json));
    resetHistory();
    syncSettings();
    renderList();
  } catch { /* api() already showed a toast */ }
}

export async function duplicateTemplate() {
  if (!app.tpl.id) return toast('Save the template before duplicating it', 'err');
  try {
    const r = await api(`/api/templates/${encodeURIComponent(app.tpl.id)}/duplicate`, { method: 'POST' });
    await refreshLibrary();
    await openTemplate(r.id);
    toast('Duplicated');
  } catch { /* toast shown */ }
}

export function renameTemplate() {
  const name = prompt('Template name', app.tpl.name);
  if (name === null || !name.trim()) return;
  app.tpl.name = name.trim();
  syncSettings();
  markChanged();
}

export async function deleteTemplate() {
  if (!app.tpl.id) return newTemplate();
  if (!confirm(`Delete "${app.tpl.name}"? This cannot be undone.`)) return;
  try {
    await api(`/api/templates/${encodeURIComponent(app.tpl.id)}`, { method: 'DELETE' });
    toast('Deleted');
    app.dirty = false;
    await newTemplate();
    await refreshLibrary();
  } catch { /* toast shown */ }
}

export function initLibrary() {
  $('#tplList').addEventListener('click', (e) => {
    const b = e.target.closest('[data-id]');
    if (b) openTemplate(b.dataset.id);
  });
  $('#btnNew').addEventListener('click', newTemplate);
  $('#btnDup').addEventListener('click', duplicateTemplate);
  $('#btnRename').addEventListener('click', renameTemplate);
  $('#btnDelete').addEventListener('click', deleteTemplate);
  $('#sName').addEventListener('input', (e) => { app.tpl.name = e.target.value; markChanged(); });
  $('#sPub').addEventListener('change', (e) => { app.tpl.published = e.target.checked ? 1 : 0; markChanged(); });
  $('#sNeedsPhoto').addEventListener('change', (e) => { app.tpl.meta.needs_photo = e.target.checked; markChanged(); });
  $('#sUse').addEventListener('change', (e) => { app.tpl.meta.use_for = e.target.value; markChanged(); });
  $('#sNotes').addEventListener('input', (e) => { app.tpl.meta.notes = e.target.value; markChanged(); });
}
