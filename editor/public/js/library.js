// Template library: searchable cards with thumbnails, new/open, settings and delete in a modal, unsaved-change guard.
import { app, $, esc, defaultMeta, parseMaybe, toast, fabric, W, applyStory } from './core.js';
import { api, enc } from './api.js';
import { loadJSON, resetHistory, markChanged } from './canvas.js';
import { getSamples, proxied } from './preview.js';
import { openModal, closeModal, confirmDialog } from './modal.js';

const USE_LABEL = { any: 'Any story', quote: 'Quotes', stat: 'Figures', breaking: 'Breaking news', no_photo: 'No photo' };

let list = [];
let query = '';
const thumbQueue = [], thumbSeen = new Set();
let thumbBusy = false;

export function guardDirty() {
  if (!app.dirty) return Promise.resolve(true);
  return confirmDialog({ title: 'Discard unsaved changes?', message: 'Your edits to this template have not been saved.', okText: 'Discard', danger: true });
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
  const t = await api(`/api/templates/${enc(id)}`, { quiet: true });
  if (t.thumb) return;
  const story = { ...(getSamples()[0] || {}) };
  if (typeof story.image === 'string' && /^https?:/i.test(story.image)) story.image = proxied(story.image);
  const sc = new fabric.StaticCanvas(document.createElement('canvas'), { width: W, height: W * 1.25, backgroundColor: '#000000' });
  try {
    const json = parseMaybe(t.json);
    await sc.loadFromJSON(json);
    sc.backgroundColor = json.background ?? '#000000';
    await applyStory(sc, story, fabric);
    sc.renderAll();
    let thumb = sc.toDataURL({ format: 'jpeg', quality: 0.7, multiplier: 0.25 });
    if (thumb.length > 300000) thumb = sc.toDataURL({ format: 'jpeg', quality: 0.5, multiplier: 0.25 });
    await api(`/api/templates/${enc(id)}`, { method: 'PUT', body: { thumb }, quiet: true });
    const e = list.find((x) => x.id === id);
    if (e) e.thumb = thumb;
    renderList();
  } finally {
    sc.dispose?.();
  }
}

function renderList() {
  const host = $('#tplList');
  if (!host) return;
  const q = query.trim().toLowerCase();
  const shown = list.filter((t) => !q || String(t.name || '').toLowerCase().includes(q));
  host.innerHTML = shown.length ? shown.map((t) => `
    <li><button type="button" class="tpl${t.id === app.tpl.id ? ' on' : ''}" data-id="${esc(t.id)}" aria-current="${t.id === app.tpl.id}">
      <span class="thumb">${t.thumb ? `<img src="${esc(t.thumb)}" alt="" loading="lazy">` : ''}</span>
      <span style="min-width:0">
        <span class="tplname" style="display:block">${esc(t.name)}</span>
        <span class="sub" style="display:block">${esc(USE_LABEL[t.meta?.use_for] || 'Any story')}${t.meta?.needs_photo ? ' · needs photo' : ''}</span>
      </span>
      <span class="badge-state ${t.published ? 'live' : 'draft'}">${t.published ? 'Live' : 'Draft'}</span>
    </button></li>`).join('')
    : `<li class="muted" style="padding:12px">${list.length ? 'No templates match.' : 'No saved templates yet. Click New to start one.'}</li>`;
}

export function syncSettings() {
  $('#tplTitle').textContent = app.tpl.name || 'Untitled';
  renderList();
}

export async function newTemplate() {
  if (!(await guardDirty())) return;
  app.tpl = { id: null, name: 'Untitled', meta: defaultMeta(), published: 0 };
  await loadJSON({ objects: [], background: '#000000' });
  resetHistory();
  syncSettings();
}

export async function openTemplate(id) {
  if (!(await guardDirty())) return;
  try {
    const t = await api(`/api/templates/${enc(id)}`);
    app.tpl = { id: t.id, name: t.name, meta: { ...defaultMeta(), ...parseMaybe(t.meta || {}) }, published: t.published ? 1 : 0 };
    await loadJSON(parseMaybe(t.json));
    resetHistory();
    syncSettings();
  } catch { /* api() already showed a toast */ }
}

export async function duplicateTemplate() {
  if (!app.tpl.id) return toast('Save the template before duplicating it', 'err');
  try {
    const r = await api(`/api/templates/${enc(app.tpl.id)}/duplicate`, { method: 'POST' });
    await refreshLibrary();
    await openTemplate(r.id);
    toast('Duplicated');
  } catch { /* toast shown */ }
}

async function deleteTemplate() {
  if (!app.tpl.id) { closeModal(); return newTemplate(); }
  const ok = await confirmDialog({ title: `Delete "${app.tpl.name}"?`, message: 'The template and its thumbnail are removed. This cannot be undone.', okText: 'Delete', danger: true });
  if (!ok) return;
  try {
    await api(`/api/templates/${enc(app.tpl.id)}`, { method: 'DELETE' });
    toast('Deleted');
    closeModal();
    app.dirty = false;
    await newTemplate();
    await refreshLibrary();
  } catch { /* toast shown */ }
}

/** Template settings modal. Fields write straight into app.tpl; Save persists them. */
export function openSettings() {
  const t = app.tpl;
  openModal({
    title: 'Template settings',
    body: `
      <label class="f"><span>Name</span><input id="sName" type="text" value="${esc(t.name || '')}"></label>
      <label class="chk"><input id="sPub" type="checkbox" ${t.published ? 'checked' : ''}> Published (the pipeline may use it)</label>
      <label class="chk"><input id="sNeedsPhoto" type="checkbox" ${t.meta.needs_photo ? 'checked' : ''}> Needs a news photo</label>
      <label class="f"><span>Use for</span>
        <select id="sUse">
          ${['any', 'quote', 'stat', 'breaking', 'no_photo'].map((v) => `<option value="${v}"${(t.meta.use_for || 'any') === v ? ' selected' : ''}>${USE_LABEL[v]}</option>`).join('')}
        </select>
      </label>
      <label class="f"><span>Notes</span><textarea id="sNotes" rows="3">${esc(t.meta.notes || '')}</textarea></label>`,
    foot: `<button type="button" class="btn ghost" id="setDup">Duplicate</button>
      <button type="button" class="btn danger-ghost" id="setDelete">Delete</button>
      <span class="grow"></span>
      <button type="button" class="btn primary" id="setDone">Done</button>`,
  });
  $('#sName').addEventListener('input', (e) => { app.tpl.name = e.target.value; markChanged(); $('#tplTitle').textContent = app.tpl.name || 'Untitled'; });
  $('#sPub').addEventListener('change', (e) => { app.tpl.published = e.target.checked ? 1 : 0; markChanged(); });
  $('#sNeedsPhoto').addEventListener('change', (e) => { app.tpl.meta.needs_photo = e.target.checked; markChanged(); });
  $('#sUse').addEventListener('change', (e) => { app.tpl.meta.use_for = e.target.value; markChanged(); });
  $('#sNotes').addEventListener('input', (e) => { app.tpl.meta.notes = e.target.value; markChanged(); });
  $('#setDone').addEventListener('click', closeModal);
  $('#setDup').addEventListener('click', () => { closeModal(); duplicateTemplate(); });
  $('#setDelete').addEventListener('click', deleteTemplate);
}

export function initLibrary() {
  $('#tplList').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-id]');
    if (b) await openTemplate(b.dataset.id);
  });
  $('#libSearch').addEventListener('input', (e) => { query = e.target.value; renderList(); });
  $('#btnNew').addEventListener('click', newTemplate);
  $('#btnTemplate').addEventListener('click', openSettings);
}
