// Shared state and small helpers for the TPF editor. Modules import from here; no module-level side effects.
import * as fabric from '/vendor/fabric.mjs';
import { W, H, FIELDS, CUSTOM_PROPS, serialize, ensureFonts, applyStory, syncPills } from '/shared/fill.js';

export { fabric, W, H, FIELDS, CUSTOM_PROPS, serialize, ensureFonts, applyStory, syncPills };

// TPF brand colours from CONTRACT.md
export const PALETTE = ['#050505', '#0a0a0a', '#ffffff', '#c7c7c7', '#8a8a8a', '#262626', '#f4f4f2', '#e5192d', '#9d0f1f'];

export const $ = (s) => document.querySelector(s);
export const $$ = (s) => [...document.querySelectorAll(s)];
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const defaultMeta = () => ({ needs_photo: false, use_for: 'any', categories: [], notes: '' });

export const app = {
  canvas: null,
  zoom: 1,
  fit: true,
  tpl: { id: null, name: 'Untitled', meta: defaultMeta(), published: 0 },
  undo: [], redo: [], last: '', saved: '', savedMeta: '',
  dirty: false, restoring: false,
  fonts: [],            // [{family, weight, style, file}] from /fonts/fonts.json
  previewPhoto: '',     // same-origin URL used as the preview photo
  guideX: null, guideY: null,
  hooks: { header() {}, layers() {}, props() {}, select() {}, unauthorized() {} },
};

export function toast(msg, kind = 'ok') {
  const box = $('#toasts');
  const t = document.createElement('div');
  t.className = `toast ${kind}`;
  t.textContent = msg;
  box.append(t);
  setTimeout(() => t.remove(), kind === 'err' ? 7000 : 2500);
}

export const families = () => [...new Set(app.fonts.map((f) => f.family))];
export const variants = (family) => app.fonts.filter((f) => f.family === family);
export const typeOf = (o) => String(o?.type || '').toLowerCase();
export const isTb = (o) => typeOf(o) === 'textbox';
export const isImg = (o) => typeOf(o) === 'image';
export const isLine = (o) => typeOf(o) === 'line';
export const isFrame = (o) => o?.field === 'photo';
export const fieldLabel = (key) => FIELDS.find((f) => f.key === key)?.label || key || '';
export const parseMaybe = (x) => (typeof x === 'string' ? JSON.parse(x) : x);
