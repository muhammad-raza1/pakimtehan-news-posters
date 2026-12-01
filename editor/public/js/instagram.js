// Instagram section: TPF posts queued for Instagram. Status chip, status filters, card grid, bulk approve/reject,
// and a detail panel (caption, hashtags, read-only Instagram preview, save/approve/reject/publish).
// Contract: GET /api/ig/status, GET /api/ig/posts?status=, PATCH /api/ig/posts/:id, POST /api/ig/posts/:id/publish.
import { $, $$, esc, toast } from './core.js';
import { api, enc } from './api.js';
import { confirmDialog } from './modal.js';

const REFRESH_MS = 30000;
const CAPTION_MAX = 2200;
const TAG_MAX = 30;
const TAG_RE = /^#[^\s#]{1,100}$/;
const LABEL = { pending: 'Pending', approved: 'Approved', posted: 'Posted', failed: 'Failed', rejected: 'Rejected' };
const EMPTY_TEXT = "No posters yet. Run python tpf/make_tpf.py --upload to queue today's posters.";

let items = [];       // rows for the current filter
let filter = 'pending';
let seq = 0;          // guards against out-of-order list responses
let timer = 0;
const selected = new Set();
let cur = null;       // row open in the detail panel
let draft = null;     // { caption, hashtags } being edited
let busy = false;
let publishing = false;
let lastFocus = null;

// ---------- helpers ----------
function ago(ms) {
  const t = Number(ms);
  if (!t) return '';
  const s = Math.max(0, (Date.now() - t) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86400)} d ago`;
}
const when = (ms) => (Number(ms) ? new Date(Number(ms)).toLocaleString() : '');
// Accepts epoch seconds, epoch ms or an ISO string.
function day(v) {
  const n = typeof v === 'number' ? (v < 1e12 ? v * 1000 : v) : Date.parse(v);
  return n ? new Date(n).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) : '';
}
const pill = (s) => `<span class="ig-pill s-${esc(s)}">${esc(LABEL[s] || s || 'unknown')}</span>`;
// The exact text Instagram receives: caption, then a blank line, then the hashtags.
function postText(caption, hashtags) {
  const c = caption ?? '';
  return hashtags.length ? `${c}\n\n${hashtags.join(' ')}` : c;
}
const setCount = (n) => { $('#igCount').textContent = n ? String(n) : ''; };

// ---------- status chip ----------
function renderChip(st) {
  const chip = $('#igChip');
  const bits = [];
  let bad = false;
  if (!st.configured) {
    bad = true;
    bits.push('Not connected: set IG_ACCESS_TOKEN');
  } else if (st.error) {
    bad = true;
    bits.push(esc(st.error));
  } else {
    bits.push(st.account?.username ? `@${esc(st.account.username)}` : 'Connected');
    if (st.quota) bits.push(`${Number(st.quota.used) || 0}/${Number(st.quota.total) || 0} posts today`);
    const exp = st.token?.expires_at ? day(st.token.expires_at) : '';
    if (exp) bits.push(`token expires ${exp}`);
  }
  chip.className = `ig-chip${bad ? ' bad' : ''}`;
  chip.innerHTML = `${st.dry_run ? '<span class="ig-badge">DRY RUN</span>' : ''}<span>${bits.join(' · ')}</span>`;
}

async function loadStatus() {
  try {
    renderChip(await api('/api/ig/status', { quiet: true }));
  } catch (e) {
    renderChip({ configured: true, error: `Status unavailable (${e.message})` });
  }
}

// ---------- list ----------
async function countPending() {
  try {
    const rows = await api('/api/ig/posts?status=pending', { quiet: true });
    setCount(Array.isArray(rows) ? rows.length : 0);
  } catch { /* keep the last count */ }
}

async function loadPosts() {
  const mine = ++seq;
  const q = filter === 'all' ? '' : `?status=${enc(filter)}`;
  try {
    const rows = await api(`/api/ig/posts${q}`, { quiet: true });
    if (mine !== seq) return;
    items = Array.isArray(rows) ? rows : [];
    for (const id of [...selected]) if (!items.some((p) => p.id === id)) selected.delete(id);
    render();
  } catch (e) {
    if (mine !== seq) return;
    items = [];
    $('#igMeta').textContent = `Could not load posts: ${e.message}`;
    $('#igGrid').innerHTML = '';
    renderBulk();
  }
  if (filter === 'pending') setCount(items.length);
  else countPending();
}

function refreshAll() {
  return Promise.all([loadStatus(), loadPosts()]);
}

function card(p) {
  const name = p.headline || 'Untitled post';
  // Captions open with the headline (hook line); show the summary under it on the card instead.
  let cap = String(p.caption || '').trim();
  const [first, ...rest] = cap.split(/\n\s*\n/);
  if (rest.length && first.trim() === String(p.headline || '').trim()) cap = rest.join('\n\n');
  const sel = selected.has(p.id);
  return `<article class="pcard igcard${sel ? ' is-sel' : ''}" data-id="${esc(p.id)}">
    <button type="button" class="pimg" aria-label="Open ${esc(name)}">${p.image_url ? `<img src="${esc(p.image_url)}" alt="" loading="lazy">` : ''}</button>
    <label class="ig-sel" title="Select for bulk action"><input type="checkbox" data-act="select" ${sel ? 'checked' : ''} aria-label="Select ${esc(name)}"></label>
    <div class="pbody">
      <div class="ig-top">${pill(p.status)}<span class="ig-ago">${esc(ago(p.created_at))}</span></div>
      <h3 title="${esc(name)}">${esc(name)}</h3>
      <p class="ig-cap">${esc(cap || 'No caption')}</p>
    </div>
  </article>`;
}

function render() {
  const n = items.length;
  $('#igMeta').textContent = `${n} post${n === 1 ? '' : 's'}${filter === 'all' ? '' : ` · ${LABEL[filter]}`}`;
  const grid = $('#igGrid');
  if (!n) {
    grid.innerHTML = filter === 'pending' || filter === 'all'
      ? `<div class="pempty"><svg class="ic" style="width:28px;height:28px"><use href="#i-poster"/></svg><p>${esc(EMPTY_TEXT)}</p></div>`
      : `<p class="muted ig-none">No ${esc(LABEL[filter].toLowerCase())} posts.</p>`;
  } else {
    grid.innerHTML = items.map(card).join('');
  }
  renderBulk();
}

function renderBulk() {
  const n = selected.size;
  $('#igBulk').hidden = !n;
  $('#igBulkCount').textContent = `${n} selected`;
}

async function bulkSet(status) {
  const ids = items.filter((p) => selected.has(p.id) && p.status !== 'posted').map((p) => p.id);
  if (!ids.length) return toast('Select posts that are not posted yet', 'err');
  if (status === 'rejected' && !(await confirmDialog({
    title: `Reject ${ids.length} post${ids.length === 1 ? '' : 's'}?`,
    message: 'Rejected posts will not be posted to Instagram.',
    okText: 'Reject',
    danger: true,
  }))) return;
  let failed = 0;
  for (const id of ids) {
    try {
      await api(`/api/ig/posts/${enc(id)}`, { method: 'PATCH', body: { status }, quiet: true });
    } catch { failed += 1; }
  }
  selected.clear();
  const done = ids.length - failed;
  toast(failed ? `${done} updated, ${failed} failed` : `${LABEL[status]}: ${done} post${done === 1 ? '' : 's'}`, failed ? 'err' : 'ok');
  await loadPosts();
}

// ---------- detail panel ----------
const isDirty = () => !!cur && !!draft && (
  draft.caption !== (cur.caption || '') || JSON.stringify(draft.hashtags) !== JSON.stringify(cur.hashtags || [])
);
function fromRow(row) {
  draft = { caption: row.caption || '', hashtags: [...(row.hashtags || [])] };
}
function setMsg(text, kind = '') {
  const m = $('#igDetMsg');
  m.textContent = text;
  m.className = `ig-msg${kind ? ` ${kind}` : ''}`;
}
function tagErr(text) {
  $('#igTagErr').textContent = text;
}

function renderTags() {
  const locked = busy || cur?.status === 'posted';
  $('#igTags').innerHTML = draft.hashtags.length
    ? draft.hashtags.map((t, i) => `<span class="ig-tag" role="listitem">${esc(t)}<button type="button" class="icon-btn ig-x" data-i="${i}" aria-label="Remove ${esc(t)}" title="Remove" ${locked ? 'disabled' : ''}><svg class="ic"><use href="#i-close"/></svg></button></span>`).join('')
    : '<span class="muted ig-small">No hashtags yet</span>';
}

// Re-derives every control from cur/draft. Textarea and tag input values are only written when full=true,
// so typing never loses the caret.
function paintDetail(full = false) {
  if (!cur || !draft) return;
  const p = cur;
  const posted = p.status === 'posted';
  const failed = p.status === 'failed';
  const text = postText(draft.caption, draft.hashtags);
  const over = text.length > CAPTION_MAX;
  const dirty = isDirty();

  $('#igFields').innerHTML = [
    ['Status', pill(p.status)],
    ['Created', esc(when(p.created_at))],
    ['Updated', esc(when(p.updated_at))],
    ['Attempts', esc(p.attempts ?? 0)],
  ].map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('');

  if (full) {
    $('#igCaption').value = draft.caption;
    setMsg(posted ? 'Posted to Instagram.' : failed && p.error ? `Last attempt failed: ${p.error}` : '', posted ? 'ok' : failed ? 'err' : '');
  }

  const cnt = $('#igCapCount');
  cnt.textContent = `${text.length} / ${CAPTION_MAX}`;
  cnt.classList.toggle('over', over);
  $('#igTagCount').textContent = `${draft.hashtags.length} / ${TAG_MAX}`;
  $('#igPreview').textContent = text || '(empty)';

  const locked = posted || busy;
  $('#igCaption').disabled = locked;
  $('#igTagInput').disabled = locked;
  $('#igTagAdd').disabled = locked;
  renderTags();

  $('#btnIgSave').hidden = posted;
  $('#btnIgSave').disabled = busy || !dirty || over;
  $('#btnIgApprove').hidden = posted || p.status === 'approved';
  $('#btnIgApprove').disabled = busy;
  $('#btnIgReject').hidden = posted || p.status === 'rejected';
  $('#btnIgReject').disabled = busy;
  $('#btnIgPublish').hidden = posted || p.status === 'rejected';
  $('#btnIgPublish').disabled = busy || over;
  if (!publishing) $('#btnIgPublish').textContent = failed ? 'Retry post' : 'Post to Instagram now';

  const link = $('#igPermalink');
  link.hidden = !p.permalink;
  if (p.permalink) link.href = p.permalink;
}

function setBusy(on, isPublish = false) {
  busy = on;
  publishing = on && isPublish;
  $('#btnIgPublish').innerHTML = publishing
    ? '<span class="ig-spin" aria-hidden="true"></span>Posting...'
    : (cur?.status === 'failed' ? 'Retry post' : 'Post to Instagram now');
  paintDetail(false);
}

// Takes a fresh row from the server. Unsaved edits in the draft are kept unless reset is requested.
function adopt(row, { reset = false } = {}) {
  const keep = !reset && isDirty();
  const i = items.findIndex((x) => x.id === row.id);
  if (i >= 0) items[i] = row;
  cur = row;
  if (!keep) fromRow(row);
  paintDetail(true);
  render();
}

function openDetail(id) {
  const p = items.find((x) => x.id === id);
  if (!p) return;
  lastFocus = document.activeElement;
  cur = p;
  fromRow(p);
  const img = $('#igImg');
  img.hidden = !p.image_url;
  img.src = p.image_url || '';
  img.alt = p.headline || '';
  $('#igDetHead').textContent = p.headline || 'Untitled post';
  $('#igDetail').hidden = false;
  paintDetail(true);
  $('#igDetClose').focus();
}

async function closeDetail() {
  if ($('#igDetail').hidden) return;
  if (isDirty() && !(await confirmDialog({
    title: 'Discard changes?',
    message: 'Your caption or hashtag edits have not been saved.',
    okText: 'Discard',
    danger: true,
  }))) return;
  $('#igDetail').hidden = true;
  cur = null;
  draft = null;
  if (lastFocus?.focus) lastFocus.focus();
}

function addTags(raw) {
  const parts = String(raw).trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return;
  for (let t of parts) {
    if (!t.startsWith('#')) t = `#${t}`;
    if (!TAG_RE.test(t)) return tagErr(`"${t}" is not a valid hashtag: one #, no spaces, 1 to 100 characters.`);
    if (draft.hashtags.length >= TAG_MAX) return tagErr(`Up to ${TAG_MAX} hashtags per post.`);
    if (draft.hashtags.some((x) => x.toLowerCase() === t.toLowerCase())) continue;
    draft.hashtags.push(t);
  }
  $('#igTagInput').value = '';
  tagErr('');
  paintDetail(false);
}

async function save() {
  if (!cur || busy || !isDirty()) return true;
  setBusy(true);
  try {
    const row = await api(`/api/ig/posts/${enc(cur.id)}`, {
      method: 'PATCH', body: { caption: draft.caption, hashtags: draft.hashtags }, quiet: true,
    });
    adopt(row?.id ? row : { ...cur, caption: draft.caption, hashtags: [...draft.hashtags] }, { reset: true });
    setMsg('Saved.', 'ok');
    return true;
  } catch (e) {
    setMsg(e.message || 'Save failed.', 'err');
    return false;
  } finally {
    setBusy(false);
  }
}

async function setStatus(status) {
  if (!cur || busy) return;
  if (status === 'rejected' && !(await confirmDialog({
    title: 'Reject this post?',
    message: 'It will not be posted to Instagram.',
    okText: 'Reject',
    danger: true,
  }))) return;
  setBusy(true);
  try {
    const row = await api(`/api/ig/posts/${enc(cur.id)}`, { method: 'PATCH', body: { status }, quiet: true });
    adopt(row?.id ? row : { ...cur, status });
    setMsg(`${LABEL[status]}.`, status === 'rejected' ? '' : 'ok');
    loadPosts();
  } catch (e) {
    setMsg(e.message || 'Update failed.', 'err');
  } finally {
    setBusy(false);
  }
}

async function publish() {
  if (!cur || busy) return;
  if (postText(draft.caption, draft.hashtags).length > CAPTION_MAX) return setMsg(`The post is over ${CAPTION_MAX} characters.`, 'err');
  if (isDirty() && !(await save())) return;
  const ok = await confirmDialog({
    title: 'Post to Instagram now?',
    message: 'This publishes the post to the live Instagram account right away.',
    okText: 'Post now',
  });
  if (!ok) return;
  setBusy(true, true);
  setMsg('Posting to Instagram. This can take about 30 seconds...');
  try {
    const row = await api(`/api/ig/posts/${enc(cur.id)}/publish`, { method: 'POST', quiet: true });
    adopt(row?.id ? row : { ...cur, status: 'posted' }, { reset: true });
    setMsg('Posted to Instagram.', 'ok');
    loadPosts();
  } catch (e) {
    setMsg(e.message || 'Posting failed.', 'err');
    loadPosts();
  } finally {
    setBusy(false, false);
  }
}

// ---------- auto refresh while the section is visible ----------
export function showInstagram(on) {
  clearInterval(timer);
  timer = 0;
  if (!on) return;
  refreshAll();
  timer = setInterval(() => { if ($('#igDetail').hidden) refreshAll(); }, REFRESH_MS);
}

export function initInstagram() {
  $('#igFilters').addEventListener('click', (e) => {
    const b = e.target.closest('[data-status]');
    if (!b) return;
    filter = b.dataset.status;
    $$('#igFilters [data-status]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    selected.clear();
    $('#igMeta').textContent = 'Loading...';
    loadPosts();
  });
  $('#btnIgRefresh').addEventListener('click', refreshAll);

  $('#igGrid').addEventListener('click', (e) => {
    if (e.target.closest('.ig-sel')) return;
    const c = e.target.closest('.igcard');
    if (c) openDetail(c.dataset.id);
  });
  $('#igGrid').addEventListener('change', (e) => {
    const cb = e.target.closest('input[data-act="select"]');
    if (!cb) return;
    const c = cb.closest('.igcard');
    if (cb.checked) selected.add(c.dataset.id); else selected.delete(c.dataset.id);
    c.classList.toggle('is-sel', cb.checked);
    renderBulk();
  });
  $('#btnIgBulkApprove').addEventListener('click', () => bulkSet('approved'));
  $('#btnIgBulkReject').addEventListener('click', () => bulkSet('rejected'));
  $('#btnIgBulkClear').addEventListener('click', () => {
    selected.clear();
    render();
  });

  // detail panel
  const dlg = $('#igDetail');
  dlg.addEventListener('click', (e) => { if (e.target.id === 'igDetail') closeDetail(); });
  dlg.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      // stop here: the global Esc handler in editor.js would close the discard prompt this opens
      e.preventDefault();
      e.stopPropagation();
      closeDetail();
      return;
    }
    if (e.key !== 'Tab') return;
    // focus trap: keep Tab inside the dialog
    const card = $('#igDetail .lb-card');
    const focusable = [...card.querySelectorAll('button:not([disabled]), a[href], input:not([disabled]), textarea:not([disabled])')]
      .filter((el) => el.offsetParent !== null);
    if (!focusable.length) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    const active = document.activeElement;
    if (e.shiftKey && (active === first || !card.contains(active))) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && (active === last || !card.contains(active))) { e.preventDefault(); first.focus(); }
  });
  $('#igDetClose').addEventListener('click', closeDetail);
  $('#igCaption').addEventListener('input', (e) => {
    if (!draft) return;
    draft.caption = e.target.value;
    paintDetail(false);
  });
  $('#igTagForm').addEventListener('submit', (e) => {
    e.preventDefault();
    if (cur && draft && !busy) addTags($('#igTagInput').value);
  });
  $('#igTags').addEventListener('click', (e) => {
    const b = e.target.closest('[data-i]');
    if (!b || !draft || busy || cur?.status === 'posted') return;
    draft.hashtags.splice(Number(b.dataset.i), 1);
    tagErr('');
    paintDetail(false);
    $('#igTagInput').focus();
  });
  $('#btnIgSave').addEventListener('click', save);
  $('#btnIgApprove').addEventListener('click', () => setStatus('approved'));
  $('#btnIgReject').addEventListener('click', () => setStatus('rejected'));
  $('#btnIgPublish').addEventListener('click', publish);
}
