// TPF editor entry point: boot, login, toolbar, keyboard shortcuts, save. Feature logic lives in public/js/*.js.
import { app, $, $$, FIELDS, fabric, toast, families, serialize } from './js/core.js';
import { api } from './js/api.js';
import {
  createCanvas, zoomBy, fitZoom, applyZoom, addText, addFrame, addRect, addLine, addGradient, addLogo, addImageUrl,
  duplicateSelected, deleteSelected, nudge, undo, redo, makeThumb, setBackground, markSaved, resetHistory, loadJSON, snapshot,
  flushHistory, moveLayer,
} from './js/canvas.js';
import { renderProps, initProps } from './js/props.js';
import { renderLayers, initLayers } from './js/layers.js';
import { refreshLibrary, initLibrary, newTemplate, guardDirty, syncSettings, openTemplate } from './js/library.js';
import { initPhotos } from './js/photos.js';
import { initPreview, renderPreview } from './js/preview.js';

let booted = false;
let saving = false;

// ---------- header / dirty state ----------
function header() {
  const d = $('#dirty');
  d.textContent = app.dirty ? 'Unsaved changes' : 'Saved';
  d.className = app.dirty ? 'dirty on' : 'dirty';
  $('#btnSave').classList.toggle('primary', app.dirty);
  document.title = `${app.dirty ? '* ' : ''}${app.tpl.name || 'Untitled'} | TPF editor`;
}

// ---------- login ----------
function showLogin() {
  $('#login').hidden = false;
  $('#loginPw').focus();
}

async function onLoggedIn() {
  $('#login').hidden = true;
  $('#loginPw').value = '';
  if (!booted) {
    booted = true;
    await newTemplate();
  }
  await refreshLibrary();
}

async function login(e) {
  e.preventDefault();
  $('#loginErr').textContent = '';
  try {
    await api('/api/login', { method: 'POST', body: { password: $('#loginPw').value }, quiet: true });
    await onLoggedIn();
  } catch (err) {
    $('#loginErr').textContent = /Not signed in/.test(err.message) || /HTTP 401/.test(err.message) ? 'Wrong password.' : err.message;
  }
}

async function logout() {
  if (!guardDirty()) return;
  try { await api('/api/logout', { method: 'POST', quiet: true }); } catch { /* show login anyway */ }
  showLogin();
}

// ---------- save ----------
async function save() {
  if (saving || !app.canvas) return;
  saving = true;
  $('#btnSave').disabled = true;
  try {
    flushHistory();
    const t = app.tpl;
    const body = {
      name: (t.name || '').trim() || 'Untitled', meta: t.meta, json: serialize(app.canvas), thumb: makeThumb(), published: t.published ? 1 : 0,
    };
    if (t.id) {
      await api(`/api/templates/${encodeURIComponent(t.id)}`, { method: 'PUT', body });
    } else {
      const r = await api('/api/templates', { method: 'POST', body });
      t.id = r.id;
    }
    markSaved();
    toast('Saved');
    await refreshLibrary();
  } catch { /* api() showed the error */ } finally {
    saving = false;
    $('#btnSave').disabled = false;
  }
}

// ---------- toolbar and keyboard ----------
const ADD = {
  frame: addFrame, rect: addRect, line: addLine,
  'grad-top': () => addGradient('top'), 'grad-bottom': () => addGradient('bottom'),
  'logo-white': () => addLogo('white'), 'logo-black': () => addLogo('black'),
};

async function onAdd(kind) {
  try {
    if (kind === 'text') return addText($('#addField').value);
    if (ADD[kind]) return ADD[kind]();
  } catch (e) { toast(`Could not add element: ${e.message || e}`, 'err'); }
}

async function uploadFile(file) {
  if (!file) return;
  if (file.size > 8 * 1024 * 1024) return toast('Image is larger than 8 MB', 'err');
  try {
    const up = await api('/api/uploads', { method: 'POST', raw: file });
    await addImageUrl(up.url, file.name.replace(/\.[a-z0-9]+$/i, '') || 'Image');
    toast('Image added');
  } catch (e) { toast(`Upload failed: ${e.message || e}`, 'err'); }
}

function setMode(mode) {
  const prev = mode === 'preview';
  $('#editView').hidden = prev;
  $('#previewView').hidden = !prev;
  $('#btnEdit').setAttribute('aria-pressed', String(!prev));
  $('#btnPreview').setAttribute('aria-pressed', String(prev));
  if (prev) renderPreview(); else fitZoom();
}

function bindToolbar() {
  $('#btnSave').addEventListener('click', save);
  $('#btnUndo').addEventListener('click', undo);
  $('#btnRedo').addEventListener('click', redo);
  $('#btnLogout').addEventListener('click', logout);
  $('#zIn').addEventListener('click', () => zoomBy(1.25));
  $('#zOut').addEventListener('click', () => zoomBy(0.8));
  $('#zFit').addEventListener('click', fitZoom);
  $('#bgColor').addEventListener('input', (e) => setBackground(e.target.value));
  $('#bgSwatches').addEventListener('click', (e) => {
    const b = e.target.closest('[data-bg]');
    if (b) { $('#bgColor').value = b.dataset.bg; setBackground(b.dataset.bg); }
  });
  $$('[data-add]').forEach((b) => b.addEventListener('click', () => onAdd(b.dataset.add)));
  $('#btnUpload').addEventListener('click', () => $('#fileUpload').click());
  $('#fileUpload').addEventListener('change', (e) => { uploadFile(e.target.files[0]); e.target.value = ''; });
  $('#btnEdit').addEventListener('click', () => setMode('edit'));
  $('#btnPreview').addEventListener('click', () => setMode('preview'));
  $('#tabs').addEventListener('click', (e) => {
    const b = e.target.closest('[data-tab]');
    if (!b) return;
    $$('#tabs [data-tab]').forEach((x) => x.setAttribute('aria-selected', String(x === b)));
    $$('.tabpanel').forEach((p) => { p.hidden = p.id !== `tab-${b.dataset.tab}`; });
  });
  window.addEventListener('resize', () => { if (app.fit && !$('#editView').hidden) applyZoom(); });
}

const ARROWS = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

function isTyping(t) {
  return !!(t && t.closest && t.closest('input, textarea, select, [contenteditable="true"]'));
}

function bindKeys() {
  window.addEventListener('keydown', (e) => {
    const mod = e.ctrlKey || e.metaKey, k = e.key.toLowerCase();
    if (mod && k === 's') { e.preventDefault(); save(); return; }
    if (isTyping(e.target) || $('#login').hidden === false) return;
    const c = app.canvas, o = c?.getActiveObject();
    if (o?.isEditing) return; // native text editing inside a textbox
    if (mod && k === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); return; }
    if (mod && k === 'y') { e.preventDefault(); redo(); return; }
    if (mod && k === 'd') { e.preventDefault(); duplicateSelected(); return; }
    if (e.key === 'Delete' || e.key === 'Backspace') { if (o) { e.preventDefault(); deleteSelected(); } return; }
    if (ARROWS[e.key] && o) {
      e.preventDefault();
      const s = e.shiftKey ? 10 : 1, [dx, dy] = ARROWS[e.key];
      nudge(dx * s, dy * s);
      return;
    }
    if (e.key === 'Escape' && o) { c.discardActiveObject(); c.requestRenderAll(); }
  });
  window.addEventListener('beforeunload', (e) => {
    if (app.dirty) { e.preventDefault(); e.returnValue = ''; }
  });
}

// ---------- boot ----------
async function loadFonts() {
  try {
    const f = await (await fetch('/fonts/fonts.json')).json();
    app.fonts = Array.isArray(f) ? f : [];
  } catch { app.fonts = []; }
  if (!app.fonts.length) app.fonts = [{ family: 'Arial', weight: 400, style: 'normal' }];
  $('#addField').innerHTML = `<option value="">Static text</option>${FIELDS.filter((f) => f.type !== 'image')
    .map((f) => `<option value="${f.key}">${f.label}</option>`).join('')}`;
  const sw = PALETTE_BG.map((c) => `<button type="button" class="swatch" style="background:${c}" data-bg="${c}" title="${c}" aria-label="Background ${c}"></button>`);
  $('#bgSwatches').innerHTML = sw.join('');
}
const PALETTE_BG = ['#050505', '#0a0a0a', '#ffffff', '#262626', '#8a8a8a', '#e5192d', '#9d0f1f'];

async function boot() {
  app.hooks.header = header;
  app.hooks.layers = renderLayers;
  app.hooks.props = renderProps;
  app.hooks.select = () => { renderProps(); renderLayers(); };
  app.hooks.unauthorized = showLogin;
  await loadFonts();
  createCanvas($('#c'));
  $('#loginForm').addEventListener('submit', login);
  bindToolbar();
  bindKeys();
  initLibrary();
  initProps();
  initLayers();
  initPhotos();
  await initPreview();
  window.__tpf = { canvas: app.canvas, fabric, state: app, save, openTemplate, newTemplate, snapshot, loadJSON, resetHistory, syncSettings, refreshLibrary, families, moveLayer };
  try {
    await api('/api/me', { quiet: true });
    await onLoggedIn();
  } catch { /* 401: login is shown by the hook */ }
  header();
}

boot();
