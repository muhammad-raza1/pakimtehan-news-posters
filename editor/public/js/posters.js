// Posters section: generated posters grid (filter, refresh, clear all), detail lightbox, auto-refresh while visible.
import { $, esc, toast } from './core.js';
import { api, enc } from './api.js';
import { confirmDialog } from './modal.js';

const REFRESH_MS = 30000;
let items = [];
let timer = 0;
let hooks = { openTemplate: async () => {}, showTemplates: () => {} };
let current = null; // id open in the lightbox

const esc_ = esc;
function ago(iso) {
  const t = Date.parse(iso);
  if (!t) return '';
  const s = Math.max(0, (Date.now() - t) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86400)} d ago`;
}

function card(p) {
  const engine = p.engine === 'html' ? 'html' : 'editor';
  return `<article class="pcard" data-id="${esc_(p.id)}">
    <button type="button" class="pimg" data-act="open" aria-label="Open ${esc_(p.headline || 'poster')}">
      <img src="${esc_(p.url)}" alt="" loading="lazy">
    </button>
    <div class="pbody">
      <h3 title="${esc_(p.headline || '')}">${esc_(p.headline || 'Untitled poster')}</h3>
      <div class="pmeta"><span class="tname" title="${esc_(p.template_name || '')}">${esc_(p.template_name || 'No template')}</span><span class="engine ${engine}">${engine}</span></div>
      <div class="pmeta"><span>${esc_(ago(p.created_at))}</span></div>
    </div>
    <div class="pactions">
      <button type="button" class="btn ghost sm" data-act="open">Open</button>
      <span class="grow"></span>
      <a class="icon-btn" href="${esc_(p.url)}" download="${esc_(p.id)}.jpg" data-act="download" title="Download JPEG" aria-label="Download JPEG"><svg class="ic"><use href="#i-download"/></svg></a>
      <button type="button" class="icon-btn" data-act="delete" title="Delete" aria-label="Delete poster"><svg class="ic"><use href="#i-trash"/></svg></button>
    </div>
  </article>`;
}

function render() {
  const grid = $('#posterGrid');
  const filter = $('#posterFilter').value;
  const shown = filter ? items.filter((p) => (p.template_name || '') === filter) : items;
  $('#postersCount').textContent = items.length ? String(items.length) : '';
  $('#postersMeta').textContent = `${shown.length} of ${items.length} poster${items.length === 1 ? '' : 's'} · kept for a limited time, download what you need`;
  if (!items.length) {
    grid.innerHTML = `<div class="pempty">
      <svg class="ic" style="width:28px;height:28px"><use href="#i-poster"/></svg>
      <h3>No posters yet</h3>
      <p>Run <code>python tpf/news_to_editor.py</code> to render today's news with your templates. Each poster appears here as it is generated.</p>
    </div>`;
    return;
  }
  grid.innerHTML = shown.length ? shown.map(card).join('') : '<p class="muted">No posters for this template.</p>';
}

function syncFilter() {
  const sel = $('#posterFilter');
  const names = [...new Set(items.map((p) => p.template_name).filter(Boolean))].sort();
  const keep = sel.value;
  sel.innerHTML = `<option value="">All templates</option>${names.map((n) => `<option value="${esc_(n)}">${esc_(n)}</option>`).join('')}`;
  sel.value = names.includes(keep) ? keep : '';
}

export async function loadPosters({ quiet = false } = {}) {
  try {
    items = await api('/api/posters?limit=200', { quiet });
    syncFilter();
    render();
  } catch {
    $('#postersMeta').textContent = 'Could not load posters.';
  }
}

function setAutoRefresh(on) {
  clearInterval(timer);
  timer = on ? setInterval(() => { if (!$('#secPosters').hidden && $('#lightbox').hidden) loadPosters({ quiet: true }); }, REFRESH_MS) : 0;
}

export function showPosters(on) {
  setAutoRefresh(on);
  if (on) loadPosters();
}

// ---------- lightbox ----------
async function openLightbox(id) {
  const p = items.find((x) => x.id === id);
  if (!p) return;
  current = id;
  $('#lbImg').src = p.url;
  $('#lbImg').alt = p.headline || '';
  $('#lbHead').textContent = p.headline || 'Untitled poster';
  $('#lbFields').innerHTML = [
    ['Kicker', p.kicker], ['Category', p.category], ['Source', p.source], ['Date', p.date],
    ['Template', p.template_name], ['Engine', p.engine], ['Created', p.created_at ? new Date(p.created_at).toLocaleString() : ''],
  ].filter(([, v]) => v).map(([k, v]) => `<dt>${k}</dt><dd>${esc_(v)}</dd>`).join('');
  $('#lbTemplate').disabled = !p.template_id;
  $('#lbTemplate').dataset.template = p.template_id || '';
  $('#lbDownload').href = p.url;
  $('#lbDownload').download = `${p.id}.jpg`;
  $('#lbStory').textContent = 'Loading...';
  $('#lightbox').hidden = false;
  $('#lbClose').focus();
  try {
    const full = await api(`/api/posters/${enc(id)}`, { quiet: true });
    if (current === id) $('#lbStory').textContent = JSON.stringify(full.story ?? {}, null, 2);
  } catch {
    if (current === id) $('#lbStory').textContent = 'Story not available.';
  }
}

export function closeLightbox() {
  if ($('#lightbox').hidden) return;
  $('#lightbox').hidden = true;
  current = null;
}

async function deletePoster(id) {
  const p = items.find((x) => x.id === id);
  const ok = await confirmDialog({ title: 'Delete this poster?', message: p?.headline ? `"${p.headline}" will be removed.` : 'This poster will be removed.', okText: 'Delete', danger: true });
  if (!ok) return;
  try {
    await api(`/api/posters/${enc(id)}`, { method: 'DELETE' });
    toast('Poster deleted');
    closeLightbox();
    await loadPosters();
  } catch { /* toast shown */ }
}

async function clearAll() {
  const ok = await confirmDialog({ title: 'Delete all posters?', message: `All ${items.length} generated posters will be removed. Templates are not affected.`, okText: 'Clear all', danger: true });
  if (!ok) return;
  try {
    const r = await api('/api/posters', { method: 'DELETE' });
    toast(`Deleted ${r.deleted ?? 0} posters`);
    await loadPosters();
  } catch { /* toast shown */ }
}

export function initPosters(h) {
  hooks = { ...hooks, ...h };
  $('#posterGrid').addEventListener('click', (e) => {
    const card_ = e.target.closest('.pcard');
    if (!card_) return;
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'download') return; // native download link
    if (act === 'delete') return deletePoster(card_.dataset.id);
    openLightbox(card_.dataset.id);
  });
  $('#posterFilter').addEventListener('change', render);
  $('#btnPostersRefresh').addEventListener('click', () => loadPosters());
  $('#btnPostersClear').addEventListener('click', clearAll);
  $('#lbClose').addEventListener('click', closeLightbox);
  $('#lightbox').addEventListener('click', (e) => { if (e.target.id === 'lightbox') closeLightbox(); });
  $('#lbDelete').addEventListener('click', () => current && deletePoster(current));
  $('#lbTemplate').addEventListener('click', async () => {
    const tid = $('#lbTemplate').dataset.template;
    if (!tid) return;
    closeLightbox();
    hooks.showTemplates();
    await hooks.openTemplate(tid);
  });
}
