// TPF Studio entry point: boot, login, section switch, Insert menus, toolbar, shortcuts, save.
// Feature logic lives in public/js/*.js.
import { app, $, $$, FIELDS, fabric, toast, serialize } from './js/core.js';
import { api } from './js/api.js';
import {
  createCanvas, zoomBy, fitZoom, applyZoom, addText, addFrame, addRect, addLine, addGradient, addLogo, addImageUrl,
  duplicateSelected, deleteSelected, nudge, undo, redo, makeThumb, markSaved, resetHistory, loadJSON, snapshot,
  flushHistory, moveLayer,
} from './js/canvas.js';
import { renderProps, initProps } from './js/props.js';
import { renderLayers, initLayers } from './js/layers.js';
import { refreshLibrary, initLibrary, newTemplate, guardDirty, syncSettings, openTemplate } from './js/library.js';
import { initPhotos } from './js/photos.js';
import { initPreview, renderPreview } from './js/preview.js';
import { openMenu, closeMenu, menuOpenFor, closeModal, confirmDialog } from './js/modal.js';
import { initPosters, loadPosters, showPosters, closeLightbox } from './js/posters.js';
import { initInstagram, showInstagram } from './js/instagram.js';

let booted = false;
let saving = false;
let section = 'templates';

// ---------- header / dirty state ----------
function header() {
  const d = $('#dirty');
  d.textContent = app.dirty ? 'Unsaved changes' : 'All changes saved';
  d.className = app.dirty ? 'dirty on' : 'dirty';
  $('#btnSave').classList.toggle('primary', app.dirty);
  $('#tplTitle').textContent = app.tpl.name || 'Untitled';
  document.title = `${app.dirty ? '* ' : ''}${app.tpl.name || 'Untitled'} | TPF Studio`;
}

// ---------- sections ----------
function showSection(name) {
  section = name;
  $('#secTemplates').hidden = name !== 'templates';
  $('#secPosters').hidden = name !== 'posters';
  $('#secInstagram').hidden = name !== 'instagram';
  $$('#sections [data-section]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.section === name)));
  showPosters(name === 'posters');
  showInstagram(name === 'instagram');
  if (name === 'templates' && !$('#editView').hidden) fitZoom();
}

// ---------- login ----------
function showLogin() {
  closeModal();
  closeLightbox();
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
  loadPosters({ quiet: true });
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
  closeMenu();
  if (!(await guardDirty())) return;
  try { await api('/api/logout', { method: 'POST', quiet: true }); } catch { /* show login anyway */ }
  app.dirty = false;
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
    toast('Template saved');
    await refreshLibrary();
  } catch { /* api() showed the error */ } finally {
    saving = false;
    $('#btnSave').disabled = false;
  }
}

// ---------- Insert ----------
const ADD = {
  frame: addFrame, rect: addRect, line: addLine,
  'grad-top': () => addGradient('top'), 'grad-bottom': () => addGradient('bottom'),
  'logo-white': () => addLogo('white'), 'logo-black': () => addLogo('black'),
};

async function onAdd(kind, field = '') {
  closeMenu();
  try {
    if (kind === 'text') return addText(field);
    if (ADD[kind]) return ADD[kind]();
  } catch (e) { toast(`Could not add element: ${e.message || e}`, 'err'); }
}

const MENUS = {
  text: () => [{ label: 'Static text', attrs: { 'data-add': 'text', 'data-field': '' } },
    ...FIELDS.filter((f) => f.type !== 'image').map((f) => ({ label: f.label, attrs: { 'data-add': 'text', 'data-field': f.key } }))],
  shape: () => [{ label: 'Rectangle', attrs: { 'data-add': 'rect' } }, { label: 'Line', attrs: { 'data-add': 'line' } }],
  overlay: () => [{ label: 'Gradient, top', sub: 'fades down', attrs: { 'data-add': 'grad-top' } }, { label: 'Gradient, bottom', sub: 'fades up', attrs: { 'data-add': 'grad-bottom' } }],
  logo: () => [{ label: 'Logo, white', attrs: { 'data-add': 'logo-white' } }, { label: 'Logo, black', attrs: { 'data-add': 'logo-black' } }],
};

function toggleMenu(btn) {
  if (menuOpenFor(btn)) return closeMenu();
  openMenu(btn, MENUS[btn.dataset.menu]());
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

function bindChrome() {
  $('#sections').addEventListener('click', (e) => {
    const b = e.target.closest('[data-section]');
    if (b) showSection(b.dataset.section);
  });
  $('#btnSave').addEventListener('click', save);
  $('#btnUndo').addEventListener('click', undo);
  $('#btnRedo').addEventListener('click', redo);
  $('#zIn').addEventListener('click', () => zoomBy(1.25));
  $('#zOut').addEventListener('click', () => zoomBy(0.8));
  $('#zFit').addEventListener('click', fitZoom);
  $$('[data-menu]').forEach((b) => b.addEventListener('click', (e) => { e.stopPropagation(); toggleMenu(b); }));
  $$('[data-add]').forEach((b) => b.addEventListener('click', () => onAdd(b.dataset.add)));
  $('#menu').addEventListener('click', (e) => {
    const it = e.target.closest('[data-add]');
    if (it) onAdd(it.dataset.add, it.dataset.field || '');
  });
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
  // account menu
  $('#btnUser').addEventListener('click', (e) => { e.stopPropagation(); $('#userMenu').hidden = !$('#userMenu').hidden; });
  $('#btnLogout').addEventListener('click', logout);
  // dismiss popovers on outside click
  document.addEventListener('mousedown', (e) => {
    if (!e.target.closest('#menu, [data-menu]')) closeMenu();
    if (!e.target.closest('#userMenu, #btnUser')) $('#userMenu').hidden = true;
  });
  window.addEventListener('resize', () => { closeMenu(); if (app.fit && !$('#editView').hidden) applyZoom(); });
  $('#modal').addEventListener('click', (e) => { if (e.target.id === 'modal') closeModal(); });
  $('#modalClose').addEventListener('click', closeModal);
  $('#loginForm').addEventListener('submit', login);
}

// ---------- keyboard ----------
const ARROWS = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

function isTyping(t) {
  return !!(t && t.closest && t.closest('input, textarea, select, [contenteditable="true"]'));
}

function overlayOpen() {
  return !$('#login').hidden || !$('#modal').hidden || !$('#lightbox').hidden;
}

function bindKeys() {
  window.addEventListener('keydown', (e) => {
    const mod = e.ctrlKey || e.metaKey, k = e.key.toLowerCase();
    if (e.key === 'Escape') {
      if (!$('#menu').hidden) return closeMenu();
      if (!$('#userMenu').hidden) return ($('#userMenu').hidden = true);
      if (!$('#modal').hidden) return closeModal();
      if (!$('#lightbox').hidden) return closeLightbox();
    }
    if (mod && k === 's') { e.preventDefault(); if (section === 'templates' && !overlayOpen()) save(); return; }
    if (overlayOpen() || isTyping(e.target) || section !== 'templates') return;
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
    if (mod || e.altKey) return;
    if (e.key === '+' || e.key === '=') return zoomBy(1.25);
    if (e.key === '-') return zoomBy(0.8);
    if (e.key === '!' || (e.shiftKey && e.code === 'Digit1')) return fitZoom();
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
}

async function boot() {
  app.hooks.header = header;
  app.hooks.layers = renderLayers;
  app.hooks.props = renderProps;
  app.hooks.select = () => { renderProps(); renderLayers(); };
  app.hooks.unauthorized = showLogin;
  await loadFonts();
  createCanvas($('#c'));
  bindChrome();
  bindKeys();
  initLibrary();
  initProps();
  initLayers();
  initPhotos();
  await initPreview();
  initPosters({ openTemplate, showTemplates: () => showSection('templates') });
  initInstagram();
  window.__tpf = { canvas: app.canvas, fabric, state: app, save, openTemplate, newTemplate, snapshot, loadJSON, resetHistory, syncSettings, refreshLibrary, loadPosters, showSection };
  try {
    await api('/api/me', { quiet: true });
    await onLoggedIn();
  } catch { /* 401: login is shown by the hook */ }
  renderProps();
  header();
}

boot();
