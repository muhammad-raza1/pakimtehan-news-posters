// Mock of the Instagram Graph endpoints the TPF Worker calls (media, media_publish, status, me, quota, refresh).
// No deps. Usage: node test/ig_mock.mjs [PORT]   (default 9911). Point the Worker at it with IG_GRAPH_BASE=http://127.0.0.1:PORT
// A caption containing FAILME makes the media call fail with a Graph error (HTTP 400).
// GET /__calls returns the recorded requests so the smoke test can check what the Worker sent.
import { createServer } from 'node:http';

const PORT = Number(process.argv[2] || 9911);
const calls = [];

function send(res, status, obj) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(obj));
}

async function readBody(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  return Buffer.concat(chunks).toString('utf8');
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
  const p = url.pathname;
  const isPost = req.method === 'POST';
  const raw = isPost ? await readBody(req) : '';
  const params = isPost ? Object.fromEntries(new URLSearchParams(raw)) : Object.fromEntries(url.searchParams);
  calls.push({ method: req.method, path: p, params });

  if (p === '/__calls') return send(res, 200, calls);
  if (p === '/__reset') { calls.length = 0; return send(res, 200, { ok: true }); }

  let m;
  if (isPost && (m = /^\/v[\d.]+\/[^/]+\/media$/.exec(p))) {
    if (!params.image_url || !params.access_token) return send(res, 400, { error: { message: 'missing image_url or access_token', code: 100 } });
    if ((params.caption || '').includes('FAILME')) {
      return send(res, 400, { error: { message: 'FAILME: simulated media rejection', type: 'OAuthException', code: 9004 } });
    }
    return send(res, 200, { id: 'c1' });
  }
  if (isPost && /^\/v[\d.]+\/[^/]+\/media_publish$/.test(p)) {
    if (params.creation_id !== 'c1') return send(res, 400, { error: { message: 'unknown creation_id', code: 100 } });
    return send(res, 200, { id: 'm1' });
  }
  if (req.method === 'GET' && (m = /^\/v[\d.]+\/([^/]+)$/.exec(p))) {
    if ((params.fields || '').includes('status_code')) return send(res, 200, { status_code: 'FINISHED', status: 'Finished' });
    if ((params.fields || '').includes('permalink')) return send(res, 200, { permalink: `https://www.instagram.com/p/mock-${m[1]}/` });
  }
  if (req.method === 'GET' && /^\/v[\d.]+\/me$/.test(p)) {
    return send(res, 200, { user_id: '17841400000000001', username: 'pi_test_account' });
  }
  if (req.method === 'GET' && /^\/v[\d.]+\/[^/]+\/content_publishing_limit$/.test(p)) {
    return send(res, 200, { data: [{ quota_usage: 3, config: { quota_total: 100, quota_duration: 86400 } }] });
  }
  if (req.method === 'GET' && p === '/refresh_access_token' && params.grant_type === 'ig_refresh_token') {
    return send(res, 200, { access_token: 'mock-refreshed-token', token_type: 'bearer', expires_in: 5184000 });
  }
  return send(res, 404, { error: { message: `mock: no route for ${req.method} ${p}`, code: 803 } });
});

server.listen(PORT, '127.0.0.1', () => console.log(`ig_mock listening on http://127.0.0.1:${PORT}`));
