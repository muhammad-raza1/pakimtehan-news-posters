// Thin fetch wrapper for the Worker API. Shows a toast on errors; a 401 opens the login screen.
import { app, toast } from './core.js';

export class ApiError extends Error {}

/**
 * api('/api/templates') -> parsed JSON. Options: method, body (JSON), raw (Blob uploaded as-is), quiet (no toast).
 * Throws ApiError with a readable message on any failure.
 */
export async function api(path, { method = 'GET', body, raw, quiet = false } = {}) {
  const init = { method, credentials: 'same-origin', headers: {} };
  if (raw) {
    init.body = raw;
    init.headers['Content-Type'] = raw.type || 'application/octet-stream';
  } else if (body !== undefined) {
    init.body = JSON.stringify(body);
    init.headers['Content-Type'] = 'application/json';
  }
  let res;
  try {
    res = await fetch(path, init);
  } catch (e) {
    const msg = `Network error: ${e.message || e}`;
    if (!quiet) toast(msg, 'err');
    throw new ApiError(msg);
  }
  if (res.status === 401 && !path.startsWith('/api/login')) {
    app.hooks.unauthorized();
    throw new ApiError('Not signed in');
  }
  const isJson = (res.headers.get('content-type') || '').includes('application/json');
  const data = isJson ? await res.json().catch(() => ({})) : null;
  if (!res.ok) {
    const msg = data?.error || `Request failed (HTTP ${res.status})`;
    if (!quiet) toast(msg, 'err');
    throw new ApiError(msg);
  }
  return data;
}

export const enc = encodeURIComponent;
