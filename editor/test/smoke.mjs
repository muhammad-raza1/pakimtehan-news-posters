// Smoke test for the TPF editor Worker. No deps. Usage: node test/smoke.mjs [BASE_URL]
// Reads EDITOR_PASSWORD and API_TOKEN from editor/.dev.vars. Exits 1 if any check fails.
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const BASE = (process.argv.slice(2).find((a) => !a.startsWith('--')) || 'http://127.0.0.1:8790').replace(/\/$/, '');
const ORIGIN = new URL(BASE).origin;
const here = dirname(fileURLToPath(import.meta.url));
const devVars = join(here, '..', '.dev.vars');
if (!existsSync(devVars)) { console.error('FAIL: editor/.dev.vars missing'); process.exit(1); }
const vars = Object.fromEntries(
  readFileSync(devVars, 'utf8').split('\n').filter((l) => l.includes('=') && !l.trim().startsWith('#'))
    .map((l) => { const i = l.indexOf('='); return [l.slice(0, i).trim(), l.slice(i + 1).trim()]; }),
);
const PASSWORD = vars.EDITOR_PASSWORD;
const TOKEN = vars.API_TOKEN;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const TTL_MODE = process.argv.includes('--ttl'); // run only the TTL check; start the server with --var POSTER_TTL_HOURS:0.0003
if (!PASSWORD || !TOKEN) { console.error('FAIL: EDITOR_PASSWORD / API_TOKEN not set in .dev.vars'); process.exit(1); }

let cookie = '';
const results = [];

async function call(method, path, { body, raw, headers = {}, auth = true } = {}) {
  const h = { ...headers };
  if (auth && cookie) h.Cookie = cookie;
  let payload;
  if (raw !== undefined) payload = raw;
  else if (body !== undefined) { payload = JSON.stringify(body); h['Content-Type'] = 'application/json'; }
  const res = await fetch(BASE + path, { method, headers: h, body: payload, redirect: 'manual' });
  return { status: res.status, headers: res.headers, res };
}

async function json(method, path, opts) {
  const r = await call(method, path, opts);
  let data = null;
  try { data = await r.res.clone().json(); } catch { /* non-JSON */ }
  return { ...r, data };
}

async function check(name, fn) {
  try {
    const detail = await fn();
    results.push({ name, ok: true, detail: detail || '' });
  } catch (e) {
    results.push({ name, ok: false, detail: e.message });
  }
}

const expect = (cond, msg) => { if (!cond) throw new Error(msg); };
const expectStatus = (r, want, label) => expect(r.status === want, `${label}: expected ${want}, got ${r.status}${r.data?.error ? ` (${r.data.error})` : ''}`);

// A tiny valid 1x1 PNG.
const PNG = Uint8Array.from(Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
));

const CANVAS = { version: '6.0.0', width: 1080, height: 1350, objects: [
  { type: 'textbox', field: 'headline', left: 60, top: 100, width: 960, text: 'x', fontSize: 80, designFontSize: 80 },
] };

const created = [];

const JPEG_TINY = Buffer.from('/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=', 'base64');
const jpegUrl = (buf) => `data:image/jpeg;base64,${Buffer.from(buf).toString('base64')}`;
const STORY = { headline: '  Big   news  ' + 'x'.repeat(400), kicker: 'Breaking', category: 'politics', source: 'BBC', date: '2026-11-30', summary: 'hi' };
const postBody = (over = {}) => ({ story: STORY, template_id: 't_abc', template_name: 'Quote', engine: 'editor', image: jpegUrl(JPEG_TINY), ...over });
let pid = null;

if (TTL_MODE) {
  // Needs the server started with --var POSTER_TTL_HOURS:0.0003 (about 1 s). Run: node test/smoke.mjs <base> --ttl
  const lr = await json('POST', '/api/login', { body: { password: PASSWORD }, auth: false });
  cookie = (lr.headers.get('set-cookie') || '').split(';')[0];
  await check('poster TTL: expired poster removed from list, get and image', async () => {
    const c = await json('POST', '/api/posters', { body: postBody() });
    expectStatus(c, 200, 'create');
    await sleep(2000);
    const l = await json('GET', '/api/posters');
    expect(!l.data.some((x) => x.id === c.data.id), 'expired poster still listed');
    expectStatus(await json('GET', '/api/posters/' + c.data.id), 404, 'get expired');
    expectStatus(await call('GET', c.data.url), 404, 'image expired');
  });
  printAndExit();
}

// ---- auth
await check('401 without auth on /api/templates', async () => {
  const r = await json('GET', '/api/templates', { auth: false });
  expectStatus(r, 401, 'unauth list');
  expect(r.data?.error, 'error body missing');
});

await check('wrong password -> 401 after delay', async () => {
  const t0 = Date.now();
  const r = await json('POST', '/api/login', { body: { password: 'definitely-wrong' }, auth: false });
  expectStatus(r, 401, 'wrong password');
  expect(Date.now() - t0 >= 350, 'no delay on wrong password');
  expect(!r.headers.get('set-cookie'), 'cookie set on failed login');
});

await check('login sets HttpOnly SameSite=Strict cookie', async () => {
  const r = await json('POST', '/api/login', { body: { password: PASSWORD }, auth: false });
  expectStatus(r, 200, 'login');
  const sc = r.headers.get('set-cookie') || '';
  expect(/^tpf_s=[^;]+;/.test(sc), `bad set-cookie: ${sc.slice(0, 40)}`);
  expect(/HttpOnly/.test(sc) && /SameSite=Strict/.test(sc) && /Path=\//.test(sc), 'cookie flags missing');
  expect(!/Secure/.test(sc), 'Secure set on http');
  cookie = sc.split(';')[0];
  return 'cookie ok (no Secure on http)';
});

await check('cookie grants access (/api/me)', async () => {
  expectStatus(await json('GET', '/api/me'), 200, 'me');
});

await check('bad cookie signature -> 401', async () => {
  const r = await json('GET', '/api/me', { auth: false, headers: { Cookie: 'tpf_s=9999999999.AAAA' } });
  expectStatus(r, 401, 'forged cookie');
});

await check('bearer token works', async () => {
  const r = await json('GET', '/api/templates', { auth: false, headers: { Authorization: `Bearer ${TOKEN}` } });
  expectStatus(r, 200, 'bearer list');
  expect(Array.isArray(r.data), 'list is not an array');
});

await check('wrong bearer -> 401', async () => {
  expectStatus(await json('GET', '/api/templates', { auth: false, headers: { Authorization: 'Bearer nope' } }), 401, 'bad bearer');
});

await check('security headers on API responses', async () => {
  const r = await json('GET', '/api/me');
  expect(r.headers.get('x-content-type-options') === 'nosniff', 'nosniff missing');
  expect((r.headers.get('cache-control') || '').includes('no-store'), 'no-store missing');
});

// ---- templates CRUD
await check('templates list includes seeded or created entries', async () => {
  const r = await json('GET', '/api/templates');
  expectStatus(r, 200, 'list');
  expect(r.data.every((t) => !('json' in t)), 'list leaks json');
  return `${r.data.length} templates`;
});

let tid = null;
await check('create template (default unpublished)', async () => {
  const r = await json('POST', '/api/templates', { body: { name: 'Smoke A', meta: { use_for: 'quote' }, json: CANVAS, thumb: 'data:image/jpeg;base64,/9j/AA==' } });
  expectStatus(r, 200, 'create');
  expect(r.data?.id?.startsWith('t_'), `bad id ${r.data?.id}`);
  tid = r.data.id;
  created.push(tid);
  return tid;
});

await check('get template returns json object', async () => {
  const r = await json('GET', `/api/templates/${tid}`);
  expectStatus(r, 200, 'get');
  expect(r.data.name === 'Smoke A' && r.data.json.width === 1080, 'wrong content');
  expect(r.data.meta.use_for === 'quote', 'meta lost');
});

await check('put updates name and publishes', async () => {
  const r = await json('PUT', `/api/templates/${tid}`, { body: { name: 'Smoke A2', published: true } });
  expectStatus(r, 200, 'put');
  expect(r.data.ok && r.data.updated_at, 'no updated_at');
  const g = await json('GET', `/api/templates/${tid}`);
  expect(g.data.name === 'Smoke A2' && g.data.published === 1, 'put not applied');
});

await check('export includes published template only', async () => {
  const r = await json('GET', '/api/export');
  expectStatus(r, 200, 'export');
  expect(r.data.some((t) => t.id === tid && t.json), 'published template missing from export');
  expect(r.data.every((t) => t.json && typeof t.json === 'object'), 'export item without json');
  const un = await json('POST', '/api/templates', { body: { name: 'Smoke unpublished', json: CANVAS } });
  created.push(un.data.id);
  const r2 = await json('GET', '/api/export');
  expect(!r2.data.some((t) => t.id === un.data.id), 'unpublished template exported');
});

await check('duplicate template', async () => {
  const r = await json('POST', `/api/templates/${tid}/duplicate`);
  expectStatus(r, 200, 'duplicate');
  expect(r.data.id && r.data.id !== tid, 'duplicate id bad');
  created.push(r.data.id);
  const g = await json('GET', `/api/templates/${r.data.id}`);
  expect(g.data.name.endsWith('(copy)') && g.data.json.width === 1080, 'copy content wrong');
});

await check('404 for unknown template (get, put, delete, duplicate)', async () => {
  expectStatus(await json('GET', '/api/templates/t_doesnotexist'), 404, 'get');
  expectStatus(await json('PUT', '/api/templates/t_doesnotexist', { body: { name: 'x' } }), 404, 'put');
  expectStatus(await json('DELETE', '/api/templates/t_doesnotexist'), 404, 'delete');
  expectStatus(await json('POST', '/api/templates/t_doesnotexist/duplicate'), 404, 'duplicate');
});

await check('delete template then 404', async () => {
  expectStatus(await json('DELETE', `/api/templates/${tid}`), 200, 'delete');
  expectStatus(await json('GET', `/api/templates/${tid}`), 404, 'get after delete');
  expectStatus(await json('DELETE', `/api/templates/${tid}`), 404, 'second delete');
});

await check('validation: name too long and missing json rejected', async () => {
  expectStatus(await json('POST', '/api/templates', { body: { name: 'x'.repeat(121), json: CANVAS } }), 400, 'long name');
  expectStatus(await json('POST', '/api/templates', { body: { name: 'no json' } }), 400, 'no json');
  expectStatus(await json('POST', '/api/templates', { body: { name: 'bad thumb', json: CANVAS, thumb: 'http://x/y.jpg' } }), 400, 'bad thumb');
});

await check('oversize json (>2 MB) rejected', async () => {
  const big = { version: '6.0.0', pad: 'a'.repeat(2.1 * 1024 * 1024) };
  const r = await json('POST', '/api/templates', { body: { name: 'too big', json: big } });
  expect(r.status >= 400 && r.status < 500, `expected 4xx, got ${r.status}`);
  return `status ${r.status}`;
});

// ---- uploads
let uploadUrl = '';
await check('upload tiny PNG and fetch it back', async () => {
  const r = await json('POST', '/api/uploads', { raw: PNG, headers: { 'Content-Type': 'image/png' } });
  expectStatus(r, 200, 'upload');
  expect(r.data.key?.startsWith('u/') && r.data.url === `/uploads/${r.data.key}`, 'bad upload response');
  uploadUrl = r.data.url;
  const g = await call('GET', uploadUrl);
  expect(g.status === 200, `fetch status ${g.status}`);
  expect(g.headers.get('content-type') === 'image/png', 'wrong content-type');
  const bytes = new Uint8Array(await g.res.arrayBuffer());
  expect(bytes.length === PNG.length && bytes.every((b, i) => b === PNG[i]), 'bytes differ');
  expect((g.headers.get('cache-control') || '').includes('max-age=86400'), 'cache-control wrong');
});

await check('upload of wrong type rejected (text/plain)', async () => {
  const r = await json('POST', '/api/uploads', { raw: new TextEncoder().encode('hello'), headers: { 'Content-Type': 'text/plain' } });
  expect(r.status >= 400 && r.status < 500, `expected 4xx, got ${r.status}`);
});

await check('upload with PNG type but non-image bytes rejected', async () => {
  const r = await json('POST', '/api/uploads', { raw: new TextEncoder().encode('not really a png'), headers: { 'Content-Type': 'image/png' } });
  expect(r.status === 415, `expected 415, got ${r.status}`);
});

await check('uploads require auth', async () => {
  const r = await call('GET', uploadUrl || '/uploads/u/00000000/x.png', { auth: false });
  expect(r.status === 401, `expected 401, got ${r.status}`);
});

// ---- photos (keys are optional: 400 when none configured, otherwise a list)
await check('photos: 400 with clear message when no keys set, or list when set', async () => {
  const r = await json('GET', '/api/photos?q=pakistan');
  if (r.status === 400) {
    expect(r.data.error.startsWith('No photo library keys set'), `unexpected error: ${r.data.error}`);
    return 'no keys configured (expected locally)';
  }
  expectStatus(r, 200, 'photos');
  expect(Array.isArray(r.data), 'photos not an array');
  return `${r.data.length} results`;
});

await check('photos rejects missing q', async () => {
  expectStatus(await json('GET', '/api/photos'), 400, 'no q');
});

// ---- SSRF guard
for (const target of ['http://127.0.0.1/', 'http://localhost/', 'http://169.254.169.254/latest/meta-data/']) {
  await check(`article-image refuses ${target}`, async () => {
    const r = await json('GET', `/api/article-image?url=${encodeURIComponent(target)}`);
    expect(r.status === 400, `expected 400, got ${r.status}`);
    expect(r.data?.error, 'no error body');
  });
}
await check('proxy-image refuses private IPv4 and file: scheme', async () => {
  expectStatus(await json('GET', `/api/proxy-image?url=${encodeURIComponent('http://10.0.0.1/a.png')}`), 400, 'rfc1918');
  expectStatus(await json('GET', `/api/proxy-image?url=${encodeURIComponent('file:///etc/passwd')}`), 400, 'file scheme');
  expectStatus(await json('GET', `/api/proxy-image?url=${encodeURIComponent('http://[::1]/x.png')}`), 400, 'ipv6 loopback');
});

// ---- cross-site write protection
await check('cross-origin POST with cookie rejected', async () => {
  const r = await json('POST', '/api/templates', { body: { name: 'evil', json: CANVAS }, headers: { Origin: 'https://evil.example' } });
  expectStatus(r, 403, 'cross-origin post');
});

await check('same-origin POST with cookie accepted', async () => {
  const r = await json('POST', '/api/templates', { body: { name: 'Smoke same-origin', json: CANVAS }, headers: { Origin: ORIGIN } });
  expectStatus(r, 200, 'same-origin post');
  created.push(r.data.id);
});

// ---- posters (pipeline news posters)

await check('poster: 401 without auth', async () => {
  expectStatus(await json('POST', '/api/posters', { body: postBody(), auth: false }), 401, 'unauth post');
});

await check('poster: create (JPEG) returns id and url', async () => {
  const r = await json('POST', '/api/posters', { body: postBody() });
  expectStatus(r, 200, 'create poster');
  expect(/^p_[a-z0-9]{10}$/.test(r.data.id) && r.data.url === `/posters/${r.data.id}.jpg`, `bad response ${JSON.stringify(r.data)}`);
  pid = r.data.id;
});

await check('poster: list shows it newest-first, derived headline trimmed to 300, no story', async () => {
  const r = await json('GET', '/api/posters');
  expectStatus(r, 200, 'list posters');
  const p = r.data.find((x) => x.id === pid);
  expect(p, 'poster not listed');
  expect(p.headline.length === 300 && !p.headline.includes('  '), `headline not normalised (${p.headline.length})`);
  expect(p.kicker === 'Breaking' && p.engine === 'editor' && p.size === JPEG_TINY.length, 'fields wrong');
  expect(!('story' in p), 'list leaks story');
});

await check('poster: limit parameter', async () => {
  const r = await json('GET', '/api/posters?limit=1');
  expectStatus(r, 200, 'limit');
  expect(r.data.length === 1, `expected 1, got ${r.data.length}`);
});

await check('poster: get one returns story object', async () => {
  const r = await json('GET', `/api/posters/${pid}`);
  expectStatus(r, 200, 'get poster');
  expect(r.data.story?.source === 'BBC' && r.data.url, 'story missing');
});

await check('poster: image served as image/jpeg with same bytes', async () => {
  const g = await call('GET', `/posters/${pid}.jpg`);
  expect(g.status === 200, `status ${g.status}`);
  expect(g.headers.get('content-type') === 'image/jpeg', `content-type ${g.headers.get('content-type')}`);
  const bytes = Buffer.from(await g.res.arrayBuffer());
  expect(bytes.equals(JPEG_TINY), 'bytes differ');
});

await check('poster: image requires auth', async () => {
  expectStatus(await call('GET', `/posters/${pid}.jpg`, { auth: false }), 401, 'unauth image');
});

await check('poster: rejects PNG, non-JPEG bytes, bad base64, bad engine, oversize image, oversize story', async () => {
  expectStatus(await json('POST', '/api/posters', { body: postBody({ image: 'data:image/png;base64,' + JPEG_TINY.toString('base64') }) }), 400, 'png');
  expectStatus(await json('POST', '/api/posters', { body: postBody({ image: 'data:image/jpeg;base64,' + Buffer.from('not a jpeg').toString('base64') }) }), 415, 'non-jpeg bytes');
  expectStatus(await json('POST', '/api/posters', { body: postBody({ image: 'data:image/jpeg;base64,@@@@' }) }), 400, 'bad base64');
  expectStatus(await json('POST', '/api/posters', { body: postBody({ engine: 'magic' }) }), 400, 'engine');
  const big = Buffer.alloc(3 * 1024 * 1024 + 1); JPEG_TINY.copy(big);
  expectStatus(await json('POST', '/api/posters', { body: postBody({ image: jpegUrl(big) }) }), 413, 'oversize image');
  expectStatus(await json('POST', '/api/posters', { body: postBody({ story: { headline: 'h', pad: 'a'.repeat(210 * 1024) } }) }), 413, 'oversize story');
});

await check('poster: cross-origin POST rejected', async () => {
  expectStatus(await json('POST', '/api/posters', { body: postBody(), headers: { Origin: 'https://evil.example' } }), 403, 'cross-origin poster');
});

await check('poster: delete one, then 404 for get, image and delete', async () => {
  expectStatus(await json('DELETE', `/api/posters/${pid}`), 200, 'delete one');
  expectStatus(await json('GET', `/api/posters/${pid}`), 404, 'get after delete');
  expectStatus(await call('GET', `/posters/${pid}.jpg`), 404, 'image after delete');
  expectStatus(await json('DELETE', `/api/posters/${pid}`), 404, 'second delete');
  expectStatus(await json('GET', '/api/posters/not-an-id'), 404, 'bad id');
});

await check('poster: clear all (DELETE /api/posters)', async () => {
  await json('POST', '/api/posters', { body: postBody() });
  await json('POST', '/api/posters', { body: postBody() });
  const r = await json('DELETE', '/api/posters');
  expectStatus(r, 200, 'clear all');
  expect(r.data.ok && r.data.deleted >= 2, `deleted=${r.data?.deleted}`);
  const l = await json('GET', '/api/posters');
  expect(l.data.length === 0, `${l.data.length} posters left`);
});

// ---- cleanup and logout
for (const id of created) await json('DELETE', `/api/templates/${id}`);

await check('logout clears cookie', async () => {
  const r = await json('POST', '/api/logout');
  expectStatus(r, 200, 'logout');
  const sc = r.headers.get('set-cookie') || '';
  expect(/tpf_s=;/.test(sc) && /Max-Age=0/.test(sc), `cookie not cleared: ${sc.slice(0, 60)}`);
});

await check('unknown API path -> 404 JSON', async () => {
  const r = await json('GET', '/api/nope', { headers: { Authorization: `Bearer ${TOKEN}` } });
  expectStatus(r, 404, 'unknown');
  expect(r.data?.error, 'no error body');
});

function printAndExit() {
  const failed = results.filter((r) => !r.ok);
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.detail ? `  [${r.detail}]` : ''}${!r.ok ? `\n      ${r.detail}` : ''}`);
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  process.exit(failed.length ? 1 : 0);
}

printAndExit();
