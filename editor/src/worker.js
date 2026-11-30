// TPF poster editor Worker: API, auth, photo/article proxies. Static files come from public/ via [assets].
// LOCAL ONLY for now. Contract: editor/CONTRACT.md. No framework, no runtime deps.
import SCHEMA_SQL from '../schema.sql';
import SEEDS from '../seed/seeds.json';

const SESSION_COOKIE = 'tpf_s';
const SESSION_SECONDS = 14 * 24 * 3600;
const MAX_NAME = 120;
const MAX_JSON = 2 * 1024 * 1024;
const MAX_THUMB = 300 * 1024;
const MAX_META = 16 * 1024;
const MAX_BODY = 3 * 1024 * 1024;
const MAX_UPLOAD = 8 * 1024 * 1024;
const MAX_PROXY = 10 * 1024 * 1024;
const MAX_PAGE = 2 * 1024 * 1024;
const PHOTO_TIMEOUT_MS = 8000;
const PAGE_TIMEOUT_MS = 10000;
const UA = 'Mozilla/5.0 (compatible; TPF-Editor/1.0)';
const REDIRECTS = new Set([301, 302, 303, 307, 308]);
const DEFAULT_META = { needs_photo: false, use_for: 'any', categories: [], notes: '' };
const ALNUM = 'abcdefghijklmnopqrstuvwxyz0123456789'; // 36 chars
const UPLOAD_EXT = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' };
const UPLOAD_KEY = /^u\/\d{8}\/[a-f0-9]{32}\.(png|jpg|webp|gif)$/;
const SAFE_IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/avif']);
const MAX_POSTER_IMAGE = 3 * 1024 * 1024; // decoded JPEG bytes
const MAX_POSTER_STORY = 200 * 1024;
const MAX_POSTER_BODY = 5 * 1024 * 1024; // base64 inflates the JPEG by 4/3
const POSTER_ID = /^p_[a-z0-9]{10}$/;
const JPEG_PREFIX = 'data:image/jpeg;base64,';
const ENGINES = new Set(['editor', 'html']);

const enc = new TextEncoder();
const dec = new TextDecoder();

// ---------- responses and errors
const BASE_HEADERS = { 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' };

function json(obj, status = 200, extraHeaders = []) {
  const h = new Headers({ 'Content-Type': 'application/json; charset=utf-8', ...BASE_HEADERS });
  for (const [k, v] of extraHeaders) h.append(k, v);
  return new Response(JSON.stringify(obj), { status, headers: h });
}
const errResp = (status, message) => json({ error: message }, status);

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const fail = (status, message) => { throw new HttpError(status, message); };

function only(request, ...methods) {
  if (!methods.includes(request.method)) fail(405, 'Method not allowed');
}

// ---------- crypto helpers
function safeEqual(a, b) {
  const x = enc.encode(String(a)), y = enc.encode(String(b));
  let diff = x.length ^ y.length;
  const n = Math.max(x.length, y.length);
  for (let i = 0; i < n; i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

function b64url(buf) {
  let s = '';
  for (const b of new Uint8Array(buf)) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function hmac(secret, message) {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return b64url(await crypto.subtle.sign('HMAC', key, enc.encode(message)));
}

// ---------- sessions
async function makeSession(env) {
  const exp = String(Math.floor(Date.now() / 1000) + SESSION_SECONDS);
  return `${exp}.${await hmac(env.SESSION_SECRET, exp)}`;
}

async function validSession(env, token) {
  const i = token.lastIndexOf('.');
  if (i < 1) return false;
  const exp = token.slice(0, i);
  if (!/^\d+$/.test(exp) || Number(exp) <= Date.now() / 1000) return false;
  return safeEqual(token.slice(i + 1), await hmac(env.SESSION_SECRET, exp));
}

function getCookie(request, name) {
  for (const part of (request.headers.get('Cookie') || '').split(';')) {
    const eq = part.indexOf('=');
    if (eq > 0 && part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
  }
  return '';
}

function cookieHeader(value, maxAge, url) {
  return `${SESSION_COOKIE}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${url.protocol === 'https:' ? '; Secure' : ''}`;
}

/** Returns 'bearer', 'cookie' or null. */
async function authOf(request, env) {
  const auth = request.headers.get('Authorization') || '';
  if (env.API_TOKEN && auth.startsWith('Bearer ') && safeEqual(auth.slice(7), env.API_TOKEN)) return 'bearer';
  const tok = getCookie(request, SESSION_COOKIE);
  if (tok && await validSession(env, tok)) return 'cookie';
  return null;
}

/** Cookie-authenticated state changes must come from our own origin (when the browser sends Origin). */
function checkOrigin(request, url) {
  const origin = request.headers.get('Origin');
  if (origin !== null && origin !== url.origin) fail(403, 'Cross-site request blocked');
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- body helpers
async function readCapped(source, max, truncate = false) {
  const reader = source.body?.getReader();
  if (!reader) return new Uint8Array(0);
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (total + value.byteLength > max) {
      await reader.cancel().catch(() => {});
      if (truncate) break;
      fail(413, 'Response or body too large');
    }
    total += value.byteLength;
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) { out.set(c, off); off += c.byteLength; }
  return out;
}

async function readJson(request, max = MAX_BODY) {
  const bytes = await readCapped(request, max);
  try {
    return JSON.parse(dec.decode(bytes) || 'null');
  } catch {
    fail(400, 'Body must be valid JSON');
  }
}

// ---------- template field validation
function parseName(v) {
  if (typeof v !== 'string' || !v.trim()) fail(400, 'name is required');
  const s = v.trim();
  if (s.length > MAX_NAME) fail(400, `name must be ${MAX_NAME} characters or fewer`);
  return s;
}

function parseMeta(v) {
  if (v === undefined || v === null) return JSON.stringify(DEFAULT_META);
  if (typeof v !== 'object' || Array.isArray(v)) fail(400, 'meta must be an object');
  const s = JSON.stringify(v);
  if (enc.encode(s).length > MAX_META) fail(413, 'meta is too large');
  return s;
}

function parseJsonField(v, label, max) {
  let text;
  if (typeof v === 'string') text = v;
  else if (v && typeof v === 'object') text = JSON.stringify(v);
  else fail(400, `${label} is required`);
  if (enc.encode(text).length > max) fail(413, `${label} is larger than ${Math.round(max / 1024)} KB`);
  let parsed;
  try { parsed = JSON.parse(text); } catch { fail(400, `${label} is not valid JSON`); }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) fail(400, `${label} must be a JSON object`);
  return JSON.stringify(parsed);
}

function parseThumb(v) {
  if (v === undefined || v === null || v === '') return '';
  if (typeof v !== 'string' || !v.startsWith('data:image/')) fail(400, 'thumb must be a data:image/ URL');
  if (enc.encode(v).length > MAX_THUMB) fail(413, 'thumb is larger than 300 KB');
  return v;
}

const truthy = (v) => (v === true || v === 1 || v === '1' || v === 'true' ? 1 : 0);

// ---------- D1
let dbReady = null;

function ensureDb(env) {
  if (!dbReady) dbReady = initDb(env).catch((e) => { dbReady = null; throw e; });
  return dbReady;
}

async function initDb(env) {
  const stmts = SCHEMA_SQL.split('\n')
    .filter((l) => !l.trim().startsWith('--'))
    .join('\n')
    .split(';')
    .map((s) => s.trim())
    .filter(Boolean);
  await env.DB.batch(stmts.map((s) => env.DB.prepare(s)));

  const row = await env.DB.prepare('SELECT COUNT(*) AS n FROM templates').first();
  if (row && row.n === 0 && Array.isArray(SEEDS) && SEEDS.length) {
    const seedStmts = [];
    for (const s of SEEDS) {
      try {
        const rec = {
          name: parseName(s.name),
          meta: parseMeta(s.meta),
          json: parseJsonField(s.json, 'json', MAX_JSON),
          thumb: parseThumb(s.thumb),
          published: 1,
        };
        seedStmts.push(insertStmt(env, newId(), rec, new Date().toISOString()));
      } catch (e) {
        console.warn('skipping invalid seed:', s && s.name, e.message);
      }
    }
    if (seedStmts.length) await env.DB.batch(seedStmts);
  }
}

function newId(prefix = 't') {
  const out = [];
  const buf = new Uint8Array(32);
  while (out.length < 10) {
    crypto.getRandomValues(buf);
    for (const b of buf) if (b < 252 && out.length < 10) out.push(ALNUM[b % 36]); // 252 = 36 * 7, no bias
  }
  return `${prefix}_${out.join('')}`;
}

function insertStmt(env, id, rec, now) {
  return env.DB.prepare(
    'INSERT INTO templates (id, name, meta, json, thumb, published, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
  ).bind(id, rec.name, rec.meta, rec.json, rec.thumb, rec.published, now);
}

const getRow = (env, id) => env.DB.prepare('SELECT * FROM templates WHERE id = ?').bind(id).first();

const parseMetaCol = (s) => { try { return JSON.parse(s); } catch { return {}; } };

// ---------- template handlers
async function listTemplates(env) {
  const { results } = await env.DB.prepare(
    'SELECT id, name, meta, published, updated_at, thumb FROM templates ORDER BY updated_at DESC',
  ).all();
  return json(results.map((r) => ({ ...r, meta: parseMetaCol(r.meta) })));
}

async function getTemplate(env, id) {
  const r = await getRow(env, id);
  if (!r) fail(404, 'Template not found');
  return json({ id: r.id, name: r.name, meta: parseMetaCol(r.meta), json: JSON.parse(r.json), thumb: r.thumb, published: r.published, updated_at: r.updated_at });
}

async function createTemplate(request, env) {
  const b = await readJson(request);
  if (!b || typeof b !== 'object' || Array.isArray(b)) fail(400, 'Body must be a JSON object');
  const rec = {
    name: parseName(b.name),
    meta: parseMeta(b.meta),
    json: parseJsonField(b.json, 'json', MAX_JSON),
    thumb: parseThumb(b.thumb),
    published: 0, // new templates stay unpublished until the editor publishes them
  };
  const id = newId();
  await insertStmt(env, id, rec, new Date().toISOString()).run();
  return json({ id });
}

async function updateTemplate(request, env, id) {
  const row = await getRow(env, id);
  if (!row) fail(404, 'Template not found');
  const b = await readJson(request);
  if (!b || typeof b !== 'object' || Array.isArray(b)) fail(400, 'Body must be a JSON object');
  const next = {
    name: 'name' in b ? parseName(b.name) : row.name,
    meta: 'meta' in b ? parseMeta(b.meta) : row.meta,
    json: 'json' in b ? parseJsonField(b.json, 'json', MAX_JSON) : row.json,
    thumb: 'thumb' in b ? parseThumb(b.thumb) : row.thumb,
    published: 'published' in b ? truthy(b.published) : row.published,
  };
  const now = new Date().toISOString();
  await env.DB.prepare(
    'UPDATE templates SET name = ?, meta = ?, json = ?, thumb = ?, published = ?, updated_at = ? WHERE id = ?',
  ).bind(next.name, next.meta, next.json, next.thumb, next.published, now, id).run();
  return json({ ok: true, updated_at: now });
}

async function deleteTemplate(env, id) {
  const res = await env.DB.prepare('DELETE FROM templates WHERE id = ?').bind(id).run();
  if (!res.meta || res.meta.changes === 0) fail(404, 'Template not found');
  return json({ ok: true });
}

async function duplicateTemplate(env, id) {
  const row = await getRow(env, id);
  if (!row) fail(404, 'Template not found');
  const rec = {
    name: `${row.name} (copy)`.slice(0, MAX_NAME),
    meta: row.meta,
    json: row.json,
    thumb: row.thumb,
    published: 0,
  };
  const id2 = newId();
  await insertStmt(env, id2, rec, new Date().toISOString()).run();
  return json({ id: id2 });
}

async function exportTemplates(env) {
  const { results } = await env.DB.prepare(
    'SELECT id, name, meta, json, updated_at FROM templates WHERE published = 1 ORDER BY name',
  ).all();
  return json(results.map((r) => ({ id: r.id, name: r.name, meta: parseMetaCol(r.meta), json: JSON.parse(r.json), updated_at: r.updated_at })));
}

// ---------- uploads
function sniffImage(b) {
  const at = (off, s) => [...s].every((c, i) => b[off + i] === c.charCodeAt(0));
  if (b[0] === 0x89 && at(1, 'PNG')) return 'image/png';
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (at(0, 'GIF8')) return 'image/gif';
  if (at(0, 'RIFF') && at(8, 'WEBP')) return 'image/webp';
  return null;
}

async function upload(request, env) {
  const type = (request.headers.get('Content-Type') || '').split(';')[0].trim().toLowerCase();
  const ext = UPLOAD_EXT[type];
  if (!ext) fail(415, 'Only PNG, JPEG, WebP or GIF images are allowed');
  const bytes = await readCapped(request, MAX_UPLOAD);
  if (!bytes.byteLength) fail(400, 'Empty body');
  if (sniffImage(bytes) !== type) fail(415, 'File content does not match its Content-Type');
  const rnd = crypto.getRandomValues(new Uint8Array(16));
  const hex = [...rnd].map((b) => b.toString(16).padStart(2, '0')).join('');
  const day = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const key = `u/${day}/${hex}.${ext}`;
  await env.UPLOADS.put(key, bytes, { httpMetadata: { contentType: type } });
  return json({ key, url: `/uploads/${key}` });
}

async function serveUpload(env, key) {
  if (!UPLOAD_KEY.test(key)) fail(404, 'Not found');
  const obj = await env.UPLOADS.get(key);
  if (!obj) fail(404, 'Not found');
  const h = new Headers({
    'Content-Type': obj.httpMetadata?.contentType || 'application/octet-stream',
    'Cache-Control': 'private, max-age=86400',
    'X-Content-Type-Options': 'nosniff',
  });
  return new Response(obj.body, { headers: h });
}

// ---------- SSRF guard (article-image, proxy-image)
function privateV4(h) {
  const [a, b] = h.split('.').map(Number);
  return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254)
    || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

function privateV6(h) {
  if (h.startsWith('::')) return true; // loopback, unspecified, IPv4-mapped/compatible: all refused
  const first = parseInt(h.split(':')[0], 16);
  if (Number.isNaN(first)) return true;
  return (first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfe80; // fc00::/7, fe80::/10
}

function assertPublicUrl(s) {
  let u;
  try { u = new URL(s); } catch { fail(400, 'Invalid URL'); }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') fail(400, 'Only http(s) URLs are allowed');
  if (u.username || u.password) fail(400, 'URLs with credentials are not allowed');
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
    fail(400, 'Host not allowed');
  }
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) {
    if (privateV4(host)) fail(400, 'Private addresses are not allowed');
  } else if (host.includes(':') && privateV6(host)) {
    fail(400, 'Private addresses are not allowed');
  }
  return u;
}

/** GET a public URL, following at most 3 redirects with every hop re-checked. handle(res, finalUrl) runs inside the timeout. */
async function fetchPublic(target, accept, timeoutMs, handle) {
  let current = assertPublicUrl(target);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    for (let hop = 0; ; hop++) {
      let res;
      try {
        res = await fetch(current.href, {
          headers: { 'User-Agent': UA, Accept: accept, 'Accept-Language': 'en' },
          redirect: 'manual',
          signal: ctrl.signal,
        });
      } catch {
        if (ctrl.signal.aborted) fail(504, 'Timed out fetching the URL');
        fail(502, 'Could not fetch the URL');
      }
      if (REDIRECTS.has(res.status)) {
        const loc = res.headers.get('Location');
        await res.body?.cancel().catch(() => {});
        if (!loc) fail(502, 'Redirect without a Location header');
        if (hop >= 3) fail(502, 'Too many redirects');
        current = assertPublicUrl(new URL(loc, current).href);
        continue;
      }
      return await handle(res, current);
    }
  } finally {
    clearTimeout(timer);
  }
}

// ---------- article image (og:image etc.)
const ENTITIES = { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', nbsp: ' ' };

function decodeEntities(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === '#') {
      const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      try { return String.fromCodePoint(n); } catch { return m; }
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

function parseHead(html) {
  const meta = {};
  for (const m of html.matchAll(/<meta\b([^>]*)>/gi)) {
    const attrs = {};
    for (const a of m[1].matchAll(/([a-zA-Z_:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g)) {
      attrs[a[1].toLowerCase()] = a[2] ?? a[3] ?? a[4] ?? '';
    }
    const key = (attrs.property || attrs.name || '').toLowerCase();
    if (key && attrs.content !== undefined && !(key in meta)) meta[key] = decodeEntities(attrs.content.trim());
  }
  const t = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  return { meta, htmlTitle: t ? decodeEntities(t[1].replace(/\s+/g, ' ').trim()) : '' };
}

async function articleImage(url) {
  const target = url.searchParams.get('url') || '';
  if (!target) fail(400, 'url is required');
  return fetchPublic(target, 'text/html,application/xhtml+xml', PAGE_TIMEOUT_MS, async (res, finalUrl) => {
    if (!res.ok) fail(502, `Page returned HTTP ${res.status}`);
    const html = dec.decode(await readCapped(res, MAX_PAGE, true));
    const { meta, htmlTitle } = parseHead(html);
    const src = meta['og:image'] || meta['og:image:secure_url'] || meta['twitter:image'] || meta['twitter:image:src'] || '';
    let image = '';
    if (src) {
      try {
        const abs = new URL(src, finalUrl.href);
        if (abs.protocol === 'http:' || abs.protocol === 'https:') image = abs.href;
      } catch { /* ignore bad image URL */ }
    }
    return json({ image, title: meta['og:title'] || htmlTitle || '', site: meta['og:site_name'] || '' });
  });
}

// ---------- image proxy (keeps the canvas untainted)
async function proxyImage(url) {
  const target = url.searchParams.get('url') || '';
  if (!target) fail(400, 'url is required');
  return fetchPublic(target, 'image/png,image/jpeg,image/webp,image/gif;q=0.9', PAGE_TIMEOUT_MS, async (res) => {
    if (!res.ok) fail(502, `Image returned HTTP ${res.status}`);
    const type = (res.headers.get('Content-Type') || '').split(';')[0].trim().toLowerCase();
    if (!SAFE_IMAGE_TYPES.has(type)) fail(415, 'URL is not a PNG, JPEG, WebP, GIF or AVIF image');
    if (Number(res.headers.get('Content-Length') || 0) > MAX_PROXY) fail(413, 'Image is larger than 10 MB');
    const bytes = await readCapped(res, MAX_PROXY);
    return new Response(bytes, { headers: { 'Content-Type': type, ...BASE_HEADERS } });
  });
}

// ---------- photo search (Unsplash, Pexels, Pixabay)
async function fetchJson(url, init = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), PHOTO_TIMEOUT_MS);
  try {
    const res = await fetch(url, { ...init, signal: ctrl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } catch (e) {
    if (ctrl.signal.aborted) throw new Error('timed out');
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

const PROVIDERS = {
  unsplash: {
    key: 'UNSPLASH_ACCESS_KEY',
    async search(q, key) {
      const qs = new URLSearchParams({ query: q, orientation: 'portrait', per_page: '12' });
      const d = await fetchJson(`https://api.unsplash.com/search/photos?${qs}`, {
        headers: { Authorization: `Client-ID ${key}`, 'Accept-Version': 'v1' },
      });
      return (d.results || []).map((p) => ({
        provider: 'unsplash', id: String(p.id), thumb: p.urls?.small, full: p.urls?.regular,
        width: p.width, height: p.height, credit: p.user?.name || '', credit_url: p.user?.links?.html || '',
        download_location: p.links?.download_location || '',
      }));
    },
  },
  pexels: {
    key: 'PEXELS_API_KEY',
    async search(q, key) {
      const qs = new URLSearchParams({ query: q, orientation: 'portrait', per_page: '12' });
      const d = await fetchJson(`https://api.pexels.com/v1/search?${qs}`, { headers: { Authorization: key } });
      return (d.photos || []).map((p) => ({
        provider: 'pexels', id: String(p.id), thumb: p.src?.medium, full: p.src?.large2x || p.src?.large,
        width: p.width, height: p.height, credit: p.photographer || '', credit_url: p.photographer_url || '',
      }));
    },
  },
  pixabay: {
    key: 'PIXABAY_API_KEY',
    async search(q, key) {
      const qs = new URLSearchParams({ key, q, image_type: 'photo', safesearch: 'true', orientation: 'vertical', per_page: '12' });
      const d = await fetchJson(`https://pixabay.com/api/?${qs}`);
      return (d.hits || []).map((p) => ({
        provider: 'pixabay', id: String(p.id), thumb: p.previewURL, full: p.largeImageURL || p.webformatURL,
        width: p.imageWidth, height: p.imageHeight, credit: p.user || '', credit_url: p.pageURL || '',
      }));
    },
  },
};

async function photoSearch(url, env) {
  const q = (url.searchParams.get('q') || '').trim();
  if (!q) fail(400, 'q is required');
  if (q.length > 100) fail(400, 'q is too long');
  const provider = url.searchParams.get('provider') || 'all';
  if (provider !== 'all' && !PROVIDERS[provider]) fail(400, 'provider must be all, unsplash, pexels or pixabay');
  const names = provider === 'all' ? Object.keys(PROVIDERS) : [provider];
  const configured = names.filter((n) => env[PROVIDERS[n].key]);
  if (!configured.length) fail(400, 'No photo library keys set (UNSPLASH_ACCESS_KEY / PEXELS_API_KEY / PIXABAY_API_KEY)');

  const settled = await Promise.allSettled(configured.map((n) => PROVIDERS[n].search(q, env[PROVIDERS[n].key])));
  const lists = [], errors = [];
  settled.forEach((s, i) => {
    if (s.status === 'fulfilled') lists.push(s.value.filter((p) => p.thumb && p.full));
    else errors.push(`${configured[i]}: ${s.reason?.message || 'failed'}`);
  });
  if (!lists.length) fail(502, `All photo providers failed (${errors.join('; ')})`);

  // Interleave providers so one library does not fill the whole grid.
  const out = [];
  const longest = Math.max(...lists.map((l) => l.length));
  for (let i = 0; i < longest; i++) for (const l of lists) if (i < l.length) out.push(l[i]);
  return json(out);
}

async function photoDownload(request, env) {
  const b = await readJson(request);
  const loc = typeof b?.download_location === 'string' ? b.download_location : '';
  let u;
  try { u = new URL(loc); } catch { fail(400, 'download_location must be a URL'); }
  if (u.protocol !== 'https:' || u.hostname !== 'api.unsplash.com' || !u.pathname.startsWith('/photos/')) {
    fail(400, 'Only Unsplash download_location URLs are allowed');
  }
  if (!env.UNSPLASH_ACCESS_KEY) fail(400, 'UNSPLASH_ACCESS_KEY is not set');
  await fetchJson(u.href, { headers: { Authorization: `Client-ID ${env.UNSPLASH_ACCESS_KEY}`, 'Accept-Version': 'v1' } });
  return json({ ok: true });
}

// ---------- posters (pipeline news posters; kept POSTER_TTL_HOURS, default 10, 0 = forever)
function posterTtlMs(env) {
  const raw = env.POSTER_TTL_HOURS;
  const h = raw === undefined || raw === '' ? 10 : Number(raw);
  return Number.isFinite(h) && h >= 0 ? h * 3600e3 : 10 * 3600e3;
}

function posterCutoff(env) {
  const ttl = posterTtlMs(env);
  return ttl > 0 ? new Date(Date.now() - ttl).toISOString() : null;
}

const isExpired = (row, env) => {
  const cutoff = posterCutoff(env);
  return cutoff !== null && row.created_at < cutoff;
};

const clean = (v, max = 300) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

async function r2DeleteKeys(env, keys) {
  for (let i = 0; i < keys.length; i += 500) await env.UPLOADS.delete(keys.slice(i, i + 500));
}

/** Lazy TTL cleanup: R2 objects first, then rows, so a row never points at a missing object. */
async function purgeExpired(env) {
  const cutoff = posterCutoff(env);
  if (!cutoff) return 0;
  const { results } = await env.DB.prepare('SELECT file_key FROM posters WHERE created_at < ?').bind(cutoff).all();
  if (!results.length) return 0;
  await r2DeleteKeys(env, results.map((r) => r.file_key));
  await env.DB.prepare('DELETE FROM posters WHERE created_at < ?').bind(cutoff).run();
  return results.length;
}

function decodePosterImage(v) {
  if (typeof v !== 'string' || !v.startsWith(JPEG_PREFIX)) fail(400, 'image must be a data:image/jpeg;base64 URL');
  const b64 = v.slice(JPEG_PREFIX.length);
  if (b64.length > Math.ceil(MAX_POSTER_IMAGE / 3) * 4) fail(413, 'image is larger than 3 MB');
  if (b64.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(b64)) fail(400, 'image is not valid base64');
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  if (bytes.length > MAX_POSTER_IMAGE) fail(413, 'image is larger than 3 MB');
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) fail(415, 'image bytes are not a JPEG');
  return bytes;
}

const posterSummary = (r) => ({
  id: r.id, headline: r.headline, kicker: r.kicker, category: r.category, source: r.source, date: r.date,
  template_id: r.template_id, template_name: r.template_name, engine: r.engine, size: r.size,
  created_at: r.created_at, url: `/posters/${r.id}.jpg`,
});

/** Row for a valid, unexpired poster id, else null. */
async function livePoster(env, id) {
  if (!POSTER_ID.test(id)) return null;
  const r = await env.DB.prepare('SELECT * FROM posters WHERE id = ?').bind(id).first();
  if (!r || isExpired(r, env)) return null;
  return r;
}

async function createPoster(request, env) {
  const b = await readJson(request, MAX_POSTER_BODY);
  if (!b || typeof b !== 'object' || Array.isArray(b)) fail(400, 'Body must be a JSON object');
  const story = b.story;
  if (!story || typeof story !== 'object' || Array.isArray(story)) fail(400, 'story must be an object');
  const storyJson = JSON.stringify(story);
  if (enc.encode(storyJson).length > MAX_POSTER_STORY) fail(413, 'story is larger than 200 KB');
  const engine = b.engine === undefined ? 'editor' : b.engine;
  if (!ENGINES.has(engine)) fail(400, "engine must be 'editor' or 'html'");
  const bytes = decodePosterImage(b.image);

  const id = newId('p');
  const key = `posters/${id}.jpg`;
  await env.UPLOADS.put(key, bytes, { httpMetadata: { contentType: 'image/jpeg' } });
  try {
    await env.DB.prepare(
      `INSERT INTO posters (id, headline, kicker, category, source, date, story, template_id, template_name,
         engine, file_key, size, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(
      id, clean(story.headline), clean(story.kicker), clean(story.category), clean(story.source), clean(story.date),
      storyJson, clean(b.template_id, 64), clean(b.template_name, 120), engine, key, bytes.byteLength,
      new Date().toISOString(),
    ).run();
  } catch (e) {
    await env.UPLOADS.delete(key).catch(() => {});
    throw e;
  }
  return json({ id, url: `/posters/${id}.jpg` });
}

async function listPosters(url, env) {
  await purgeExpired(env);
  let limit = Number(url.searchParams.get('limit') || 100);
  if (!Number.isInteger(limit) || limit < 1) limit = 100;
  limit = Math.min(limit, 500);
  const { results } = await env.DB.prepare(
    `SELECT id, headline, kicker, category, source, date, template_id, template_name, engine, size, created_at
       FROM posters ORDER BY created_at DESC LIMIT ?`,
  ).bind(limit).all();
  return json(results.map(posterSummary));
}

async function getPoster(env, id) {
  const r = await livePoster(env, id);
  if (!r) fail(404, 'Poster not found');
  return json({ ...posterSummary(r), story: parseMetaCol(r.story) });
}

async function deletePoster(env, id) {
  const r = POSTER_ID.test(id) ? await env.DB.prepare('SELECT file_key FROM posters WHERE id = ?').bind(id).first() : null;
  if (!r) fail(404, 'Poster not found');
  await env.UPLOADS.delete(r.file_key);
  await env.DB.prepare('DELETE FROM posters WHERE id = ?').bind(id).run();
  return json({ ok: true });
}

/** Clear all: every R2 object under posters/ (including orphans), then all rows. */
async function deleteAllPosters(env) {
  let cursor;
  do {
    const page = await env.UPLOADS.list({ prefix: 'posters/', cursor, limit: 500 });
    await r2DeleteKeys(env, page.objects.map((o) => o.key));
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  const res = await env.DB.prepare('DELETE FROM posters').run();
  return json({ ok: true, deleted: res.meta?.changes ?? 0 });
}

async function posterImage(env, id) {
  const r = await livePoster(env, id);
  if (!r) fail(404, 'Not found');
  const obj = await env.UPLOADS.get(r.file_key);
  if (!obj) fail(404, 'Not found');
  return new Response(obj.body, {
    headers: { 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, max-age=600', 'X-Content-Type-Options': 'nosniff' },
  });
}

// ---------- auth handlers
async function login(request, env, url) {
  const b = await readJson(request);
  const pw = b && typeof b.password === 'string' ? b.password : '';
  if (!safeEqual(pw, env.EDITOR_PASSWORD)) {
    await sleep(400);
    fail(401, 'Wrong password');
  }
  const tok = await makeSession(env);
  return json({ ok: true }, 200, [['Set-Cookie', cookieHeader(tok, SESSION_SECONDS, url)]]);
}

// ---------- routing
async function route(request, env, url) {
  const p = url.pathname;
  let m;
  if (p === '/api/logout') { only(request, 'POST'); return json({ ok: true }, 200, [['Set-Cookie', cookieHeader('', 0, url)]]); }
  if (p === '/api/me') { only(request, 'GET'); return json({ ok: true }); }
  if (p === '/api/templates') {
    if (request.method === 'GET') return listTemplates(env);
    only(request, 'POST');
    return createTemplate(request, env);
  }
  if (p === '/api/export') { only(request, 'GET'); return exportTemplates(env); }
  if (p === '/api/uploads') { only(request, 'POST'); return upload(request, env); }
  if (p === '/api/posters') {
    if (request.method === 'GET') return listPosters(url, env);
    if (request.method === 'POST') return createPoster(request, env);
    if (request.method === 'DELETE') return deleteAllPosters(env);
    fail(405, 'Method not allowed');
  }
  if ((m = /^\/api\/posters\/([^/]+)$/.exec(p))) {
    const id = decodeURIComponent(m[1]);
    if (request.method === 'GET') return getPoster(env, id);
    if (request.method === 'DELETE') return deletePoster(env, id);
    fail(405, 'Method not allowed');
  }
  if ((m = /^\/posters\/([^/]+)\.jpg$/.exec(p))) { only(request, 'GET'); return posterImage(env, decodeURIComponent(m[1])); }
  if (p === '/api/photos') { only(request, 'GET'); return photoSearch(url, env); }
  if (p === '/api/photos/download') { only(request, 'POST'); return photoDownload(request, env); }
  if (p === '/api/article-image') { only(request, 'GET'); return articleImage(url); }
  if (p === '/api/proxy-image') { only(request, 'GET'); return proxyImage(url); }
  if ((m = /^\/api\/templates\/([^/]+)\/duplicate$/.exec(p))) {
    only(request, 'POST');
    return duplicateTemplate(env, decodeURIComponent(m[1]));
  }
  if ((m = /^\/api\/templates\/([^/]+)$/.exec(p))) {
    const id = decodeURIComponent(m[1]);
    if (request.method === 'GET') return getTemplate(env, id);
    if (request.method === 'PUT') return updateTemplate(request, env, id);
    if (request.method === 'DELETE') return deleteTemplate(env, id);
    fail(405, 'Method not allowed');
  }
  if ((m = /^\/uploads\/(.+)$/.exec(p))) { only(request, 'GET'); return serveUpload(env, decodeURIComponent(m[1])); }
  fail(404, 'Not found');
}

async function handle(request, env, url) {
  if (!env.EDITOR_PASSWORD || !env.SESSION_SECRET) {
    fail(500, 'EDITOR_PASSWORD and SESSION_SECRET must be set (copy .dev.vars.example to .dev.vars)');
  }
  if (url.pathname === '/api/login') {
    only(request, 'POST');
    checkOrigin(request, url);
    return login(request, env, url);
  }
  const auth = await authOf(request, env);
  if (!auth) fail(401, 'Not signed in');
  if (auth === 'cookie' && !['GET', 'HEAD'].includes(request.method)) checkOrigin(request, url);
  await ensureDb(env);
  return route(request, env, url);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const p = url.pathname;
    if (!p.startsWith('/api/') && !p.startsWith('/uploads/') && !p.startsWith('/posters/')) {
      return env.ASSETS.fetch(request);
    }
    try {
      return await handle(request, env, url);
    } catch (e) {
      if (e instanceof HttpError) return errResp(e.status, e.message);
      console.error('worker error:', e && e.stack ? e.stack : e);
      return errResp(500, 'Internal error');
    }
  },
};
