// Photo panel: stock search (preview or add as static image), and news-article photo (preview only, with a rights warning).
import { app, $, esc, toast } from './core.js';
import { api, enc } from './api.js';
import { addImageUrl, markChanged } from './canvas.js';
import { proxied, setPhotoLabel, renderPreview } from './preview.js';

const WARNING = 'News photos usually belong to agencies (Reuters, AP, AFP, Getty). Use only if you have the right to, and keep the credit.';
let results = [];

function card(p, i) {
  const credit = p.credit ? esc(p.credit) : 'credit';
  const link = p.credit_url ? `<a href="${esc(p.credit_url)}" target="_blank" rel="noopener">${credit}</a>` : credit;
  return `<figure class="ph">
    <img src="${esc(p.thumb)}" alt="${esc(p.credit || 'Photo')}" loading="lazy">
    <figcaption>${esc(p.provider)} &middot; ${link}</figcaption>
    <div class="row">
      <button type="button" data-act="preview" data-i="${i}">Use as preview</button>
      <button type="button" data-act="add" data-i="${i}">Add to template</button>
    </div></figure>`;
}

/** Unsplash requires a download ping when a photo is used. Failures are not fatal. */
function pingUnsplash(p) {
  if (p.download_location) api('/api/photos/download', { method: 'POST', body: { download_location: p.download_location }, quiet: true }).catch(() => {});
}

async function search(q, provider) {
  const grid = $('#photoGrid');
  grid.innerHTML = '<p class="muted">Searching...</p>';
  try {
    results = await api(`/api/photos?q=${enc(q)}&provider=${enc(provider)}`);
    grid.innerHTML = results.length ? results.map(card).join('') : '<p class="muted">No photos found.</p>';
  } catch {
    grid.innerHTML = '<p class="err">Search failed. Check the photo API keys (Worker secrets).</p>';
  }
}

async function usePreview(p) {
  pingUnsplash(p);
  app.previewPhoto = proxied(p.full);
  setPhotoLabel(p.credit || p.provider);
  toast('Preview photo set');
  if ($('#previewView').hidden === false) renderPreview();
}

async function addStatic(p) {
  pingUnsplash(p);
  try {
    const r = await fetch(proxied(p.full), { credentials: 'same-origin' });
    if (!r.ok) throw new Error(`image HTTP ${r.status}`);
    const blob = await r.blob();
    const up = await api('/api/uploads', { method: 'POST', raw: blob });
    await addImageUrl(up.url, `Photo (${p.credit || p.provider})`);
    markChanged();
  } catch (e) {
    toast(`Could not add photo: ${e.message || e}`, 'err');
  }
}

async function articleImage(url) {
  const box = $('#articleResult');
  box.innerHTML = '<p class="muted">Looking up the article image...</p>';
  try {
    const a = await api(`/api/article-image?url=${enc(url)}`);
    const src = proxied(a.image);
    box.innerHTML = `<p class="warn">${esc(WARNING)}</p>
      <img class="articleimg" src="${esc(src)}" alt="${esc(a.title || 'Article image')}">
      <p class="hint">${esc(a.title || '')} ${a.site ? `(${esc(a.site)})` : ''}</p>
      <button type="button" id="articleUse">Use as preview photo</button>`;
    $('#articleUse').addEventListener('click', () => {
      app.previewPhoto = src;
      setPhotoLabel(a.site || 'article photo');
      toast('Preview photo set (preview only)');
      renderPreview();
    });
  } catch {
    box.innerHTML = '<p class="err">No image found for that link.</p>';
  }
}

export function initPhotos() {
  $('#photoSearch').addEventListener('submit', (e) => {
    e.preventDefault();
    const q = $('#photoQ').value.trim();
    if (q) search(q, $('#photoProvider').value);
  });
  $('#photoGrid').addEventListener('click', (e) => {
    const b = e.target.closest('[data-act]');
    if (!b) return;
    const p = results[+b.dataset.i];
    if (!p) return;
    if (b.dataset.act === 'preview') usePreview(p);
    else addStatic(p);
  });
  $('#articleForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const u = $('#articleUrl').value.trim();
    if (/^https?:\/\//i.test(u)) articleImage(u);
    else toast('Enter a full http(s) link', 'err');
  });
  $('#articleWarn').textContent = WARNING;
}
