// Modal dialogs, confirm prompts and the Insert popover menu. No window.alert/confirm.
import { $, esc } from './core.js';

let closeHook = null;

export function openModal({ title, body = '', foot = '', onClose = null }) {
  $('#modalTitle').textContent = title;
  $('#modalBody').innerHTML = body;
  $('#modalFoot').innerHTML = foot;
  $('#modal').hidden = false;
  closeHook = onClose;
  const first = $('#modalBody input, #modalBody select, #modalBody textarea, #modalFoot button');
  first?.focus();
  return $('#modalBody');
}

export function closeModal() {
  if ($('#modal').hidden) return;
  $('#modal').hidden = true;
  const h = closeHook;
  closeHook = null;
  h?.();
}

/** Resolves true when the user confirms, false otherwise. */
export function confirmDialog({ title, message, okText = 'Confirm', danger = false }) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => { if (!done) { done = true; closeModal(); resolve(v); } };
    openModal({
      title,
      body: `<p>${esc(message)}</p>`,
      foot: `<button type="button" class="btn ghost" data-cancel>Cancel</button>
             <button type="button" class="btn ${danger ? 'danger' : 'primary'}" data-ok>${esc(okText)}</button>`,
      onClose: () => finish(false),
    });
    $('#modalFoot [data-ok]').addEventListener('click', () => finish(true));
    $('#modalFoot [data-cancel]').addEventListener('click', () => finish(false));
  });
}

// ---------- popover menu (Insert toolbar, account menu) ----------
let menuAnchor = null;

/** items: [{ label, sub?, attrs: {'data-add': 'rect'} }] rendered as buttons inside #menu. */
export function openMenu(anchor, items) {
  const menu = $('#menu');
  menu.innerHTML = items.map((it) => {
    const attrs = Object.entries(it.attrs || {}).map(([k, v]) => `${k}="${esc(v)}"`).join(' ');
    return `<button type="button" class="menu-item" role="menuitem" ${attrs}>${esc(it.label)}${it.sub ? `<span class="sub">${esc(it.sub)}</span>` : ''}</button>`;
  }).join('');
  const r = anchor.getBoundingClientRect();
  menu.hidden = false;
  menuAnchor = anchor;
  anchor.setAttribute('aria-expanded', 'true');
  const w = menu.offsetWidth;
  menu.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - w - 8))}px`;
  menu.style.top = `${r.bottom + 6}px`;
  menu.querySelector('button')?.focus();
}

export function closeMenu() {
  const menu = $('#menu');
  if (menu.hidden) return;
  menu.hidden = true;
  menuAnchor?.setAttribute('aria-expanded', 'false');
  menuAnchor = null;
}

export function menuOpenFor(anchor) {
  return menuAnchor === anchor && !$('#menu').hidden;
}
