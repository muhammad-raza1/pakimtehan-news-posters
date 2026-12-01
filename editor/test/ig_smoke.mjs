// Smoke test for Instagram publishing in the TPF Worker. No deps.
// Usage: TPF_API_TOKEN=... node test/ig_smoke.mjs [WORKER_URL]   (default http://127.0.0.1:8791)
// Also needs: ig_mock.mjs on IG_MOCK (default http://127.0.0.1:9911), the fixture JPEG below, and the Worker
// started with IG_GRAPH_BASE pointing at the mock.
// Image: python3 -c "from PIL import Image; Image.new('RGB',(1080,1350),(200,30,40)).save('test/out/ig_smoke_1080x1350.jpg',quality=85)"
// EDITOR_PASSWORD (default 'x') is used for the session-cookie checks. Exits 1 if any check fails.
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const BASE = (process.argv.slice(2).find((a) => !a.startsWith('--')) || 'http://127.0.0.1:8791').replace(/\/$/, '');
const MOCK = (process.env.IG_MOCK || 'http://127.0.0.1:9911').replace(/\/$/, '');
const TOKEN = process.env.TPF_API_TOKEN;
const PASSWORD = process.env.EDITOR_PASSWORD || 'x';
if (!TOKEN) { console.error('FAIL: TPF_API_TOKEN is not set in the environment'); process.exit(1); }

const here = dirname(fileURLToPath(import.meta.url));
let jpeg;
try {
  jpeg = readFileSync(join(here, 'out', 'ig_smoke_1080x1350.jpg'));
} catch {
  console.error('FAIL: test/out/ig_smoke_1080x1350.jpg missing. Create it with the python3 command in the header.');
  process.exit(1);
}

const today = new Date().toISOString().slice(0, 10);
const stamp = Date.now();
const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok: !!ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail ? `  -- ${detail}` : ''}`);
}

let cookie = '';
async function call(method, path, { json, form, bearer = true, sess = false } = {}) {
  const h = {};
  if (bearer) h.Authorization = `Bearer ${TOKEN}`;
  if (sess && cookie) h.Cookie = cookie;
  let body;
  if (form) body = form;
  else if (json !== undefined) { body = JSON.stringify(json); h['Content-Type'] = 'application/json'; }
  const res = await fetch(BASE + path, { method, headers: h, body, redirect: 'manual' });
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, data, text, headers: res.headers };
}

function postId(storyUrl) {
  return createHash('sha1').update(`${storyUrl}|${today}`).digest('hex');
}

async function createPost(storyUrl, { caption, hashtags, headline }) {
  const form = new FormData();
  form.append('meta', JSON.stringify({ story_url: storyUrl, date: today, caption, hashtags, headline, design: 'quote' }));
  form.append('image', new Blob([jpeg], { type: 'image/jpeg' }), 'poster.jpg');
  return call('POST', '/api/tpf/posts', { form });
}

async function mockCalls() {
  const r = await fetch(`${MOCK}/__calls`);
  return r.json();
}

async function postById(id, status) {
  const r = await call('GET', `/api/tpf/posts${status ? `?status=${status}` : ''}`);
  return Array.isArray(r.data) ? r.data.find((p) => p.id === id) : undefined;
}

// Post A: happy path.
const urlA = `https://example.test/ig-smoke/a-${stamp}`;
const urlB = `https://example.test/ig-smoke/b-${stamp}`;
const urlC = `https://example.test/ig-smoke/c-${stamp}`;
const urlD = `https://example.test/ig-smoke/d-${stamp}`;
const idA = postId(urlA);
const idB = postId(urlB);
const idC = postId(urlC);
const idD = postId(urlD);

try { await fetch(`${MOCK}/__reset`); } catch (e) { console.error(`FAIL: ig mock not reachable at ${MOCK}: ${e.message}`); process.exit(1); }

{
  const r = await call('GET', '/api/tpf/posts', { bearer: false });
  check('no bearer token -> 401 on /api/tpf/posts', r.status === 401, `got ${r.status}`);
}
{
  const r = await createPost(urlA, { caption: 'Smoke caption A', hashtags: ['#Pakistan', '#News'], headline: 'Smoke headline A' });
  check('create post A -> 201 with id', r.status === 201 && r.data?.id === idA, `got ${r.status} ${r.text.slice(0, 200)}`);
}
{
  const r = await call('PATCH', `/api/tpf/posts/${idA}`, { json: { hashtags: ['#Pakistan', '#News', '#Smoke'] } });
  check('PATCH hashtags on approvable post', r.status === 200 && r.data?.hashtags?.length === 3, `got ${r.status} ${r.text.slice(0, 200)}`);
}
{
  const r = await call('PATCH', `/api/tpf/posts/${idA}`, { json: { hashtags: ['news'] } });
  check('PATCH hashtags without # -> 400', r.status === 400, `got ${r.status}`);
}
{
  const r = await call('POST', `/api/tpf/posts/${idA}/publish`);
  check('publish A -> 200 posted', r.status === 200 && r.data?.status === 'posted', `got ${r.status} ${r.text.slice(0, 300)}`);
  check('publish A -> ig_media_id m1', r.data?.ig_media_id === 'm1', `got ${r.data?.ig_media_id}`);
  check('publish A -> permalink set', typeof r.data?.permalink === 'string' && r.data.permalink.includes('mock-m1'), `got ${r.data?.permalink}`);
  check('publish A -> attempts 1', r.data?.attempts === 1, `got ${r.data?.attempts}`);
  const calls = await mockCalls();
  const media = calls.filter((c) => c.method === 'POST' && /\/media$/.test(c.path)).pop();
  check('Graph media call caption = caption + hashtags',
    media?.params?.caption === 'Smoke caption A\n\n#Pakistan #News #Smoke', `got ${JSON.stringify(media?.params?.caption)}`);
  check('Graph media call image_url is public https tpf key',
    media?.params?.image_url === `https://example.test/i/tpf/${today}/${idA}.jpg`, `got ${media?.params?.image_url}`);
  check('Graph media call alt_text = headline', media?.params?.alt_text === 'Smoke headline A', `got ${media?.params?.alt_text}`);
}
{
  const r = await call('POST', `/api/tpf/posts/${idA}/publish`);
  check('double publish A -> 409', r.status === 409, `got ${r.status} ${r.text.slice(0, 200)}`);
}
{
  const r = await call('PATCH', `/api/tpf/posts/${idA}`, { json: { hashtags: ['#Late'] } });
  check('PATCH hashtags on posted A -> 409', r.status === 409, `got ${r.status}`);
}
{
  const p = await postById(idA, 'posted');
  check('list ?status=posted has A with ig_media_id, permalink, attempts',
    p?.ig_media_id === 'm1' && typeof p?.permalink === 'string' && p?.attempts === 1, JSON.stringify(p ?? null).slice(0, 200));
}
{
  const r = await call('GET', '/api/tpf/ig/status');
  const d = r.data || {};
  check('GET /api/tpf/ig/status -> configured, not dry run', r.status === 200 && d.configured === true && d.dry_run === false, r.text.slice(0, 200));
  check('status account from mock', d.account?.username === 'pi_test_account' && d.account?.id === '17841400000000001', JSON.stringify(d.account));
  check('status quota used/total', d.quota?.used === 3 && d.quota?.total === 100, JSON.stringify(d.quota));
  check('status never contains the token', !r.text.includes('test-ig'), 'token leaked');
}
{
  const r = await fetch(`${BASE}/i/tpf/${today}/${idA}.jpg`);
  const len = (await r.arrayBuffer()).byteLength;
  check('public image /i/tpf/<date>/<id>.jpg -> 200 image/jpeg', r.status === 200 && r.headers.get('content-type') === 'image/jpeg' && len > 1000, `got ${r.status} ${len} bytes`);
}
// Failure path, then retry.
{
  const r = await createPost(urlB, { caption: 'FAILME please', hashtags: ['#Fail'], headline: 'Fail headline' });
  check('create post B (FAILME caption) -> 201', r.status === 201 && r.data?.id === idB, `got ${r.status}`);
  const pub = await call('POST', `/api/tpf/posts/${idB}/publish`);
  check('publish B -> 502 with Graph message', pub.status === 502 && String(pub.data?.error || '').includes('FAILME'), `got ${pub.status} ${pub.text.slice(0, 200)}`);
  const p = await postById(idB, 'failed');
  check('B is failed with error stored', p?.status === 'failed' && String(p?.error || '').includes('FAILME'), JSON.stringify(p ?? null).slice(0, 200));
  const fix = await call('PATCH', `/api/tpf/posts/${idB}`, { json: { caption: 'Fixed caption B' } });
  check('PATCH caption on failed B -> 200', fix.status === 200, `got ${fix.status} ${fix.text.slice(0, 200)}`);
  const retry = await call('POST', `/api/tpf/posts/${idB}/publish`);
  check('retry publish B from failed -> 200 posted', retry.status === 200 && retry.data?.status === 'posted' && retry.data?.error === null, `got ${retry.status} ${retry.text.slice(0, 200)}`);
}
// Caption cut-down to 2200 chars.
{
  const longCaption = 'x'.repeat(2150);
  const tags = Array.from({ length: 30 }, () => '#abcdefghij');
  const r = await createPost(urlC, { caption: longCaption, hashtags: tags, headline: 'Long' });
  check('create post C (2150-char caption, 30 tags) -> 201', r.status === 201, `got ${r.status} ${r.text.slice(0, 120)}`);
  const pub = await call('POST', `/api/tpf/posts/${idC}/publish`);
  check('publish C -> 200', pub.status === 200, `got ${pub.status} ${pub.text.slice(0, 200)}`);
  const calls = await mockCalls();
  const media = calls.filter((c) => c.method === 'POST' && /\/media$/.test(c.path)).pop();
  const sent = media?.params?.caption || '';
  check('caption sent to Graph is <= 2200 chars and keeps the caption',
    sent.length <= 2200 && sent.startsWith(longCaption) && sent.endsWith('#abcdefghij'), `len ${sent.length}`);
}
// Session UI (cookie) routes.
{
  const login = await call('POST', '/api/login', { json: { password: PASSWORD }, bearer: false });
  const set = login.headers.get('set-cookie') || '';
  cookie = set.split(';')[0];
  check('login for UI routes -> cookie', login.status === 200 && cookie.startsWith('tpf_s='), `got ${login.status}`);
  const noAuth = await call('GET', '/api/ig/posts', { bearer: false });
  check('GET /api/ig/posts without session -> 401', noAuth.status === 401, `got ${noAuth.status}`);
  const list = await call('GET', '/api/ig/posts?status=posted', { bearer: false, sess: true });
  const rowA = Array.isArray(list.data) ? list.data.find((p) => p.id === idA) : undefined;
  check('GET /api/ig/posts?status=posted lists A with permalink', list.status === 200 && rowA?.permalink && rowA?.attempts === 1,
    `got ${list.status}`);
  const st = await call('GET', '/api/ig/status', { bearer: false, sess: true });
  check('GET /api/ig/status with session -> configured', st.status === 200 && st.data?.configured === true, `got ${st.status}`);
  const create = await createPost(urlD, { caption: 'UI post D', hashtags: [], headline: 'UI D' });
  check('create post D (pending) -> 201', create.status === 201, `got ${create.status}`);
  const pTag = await call('PATCH', `/api/ig/posts/${idD}`, { bearer: false, sess: true, json: { hashtags: ['#UI'] } });
  check('UI PATCH hashtags -> 200', pTag.status === 200 && pTag.data?.hashtags?.[0] === '#UI', `got ${pTag.status} ${pTag.text.slice(0, 150)}`);
  const pBad = await call('PATCH', `/api/ig/posts/${idD}`, { bearer: false, sess: true, json: { ig_media_id: 'x1' } });
  check('UI PATCH ig_media_id -> 400', pBad.status === 400, `got ${pBad.status}`);
  const pPosted = await call('PATCH', `/api/ig/posts/${idD}`, { bearer: false, sess: true, json: { status: 'posted' } });
  check('UI PATCH status posted -> 400', pPosted.status === 400, `got ${pPosted.status}`);
  const pAppr = await call('PATCH', `/api/ig/posts/${idD}`, { bearer: false, sess: true, json: { status: 'approved' } });
  check('UI PATCH status approved -> 200', pAppr.status === 200 && pAppr.data?.status === 'approved', `got ${pAppr.status}`);
  const pub = await call('POST', `/api/ig/posts/${idD}/publish`, { bearer: false, sess: true });
  check('UI POST publish D -> 200 posted', pub.status === 200 && pub.data?.status === 'posted', `got ${pub.status} ${pub.text.slice(0, 200)}`);
}

const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
