// Preview mode: fills a SEPARATE StaticCanvas with a sample story via the shared applyStory(), shows missing fields and errors.
import { app, $, esc, fabric, W, H, serialize, applyStory, toast } from './core.js';
import { enc } from './api.js';

let pc = null;          // StaticCanvas used only for previews
let samples = [];
let seq = 0;            // ignore results of superseded renders

export const proxied = (url) => `/api/proxy-image?url=${enc(url)}`;
export const getSamples = () => samples;

export async function initPreview() {
  try {
    const r = await fetch('/samples.json');
    const data = await r.json();
    samples = Array.isArray(data) ? data : (data.stories || data.samples || []);
  } catch { samples = []; }
  const sel = $('#pvSample');
  sel.innerHTML = samples.length
    ? samples.map((s, i) => `<option value="${i}">${i + 1}. ${esc(String(s.headline || s.name || 'Story').slice(0, 70))}</option>`).join('')
    : '<option value="">No samples (paste JSON below)</option>';
  sel.addEventListener('change', renderPreview);
  $('#pvRender').addEventListener('click', renderPreview);
  $('#pvJson').addEventListener('change', renderPreview);
  $('#pvDownload').addEventListener('click', downloadPng);
  $('#pvClearPhoto').addEventListener('click', () => { app.previewPhoto = ''; setPhotoLabel(); renderPreview(); });
  setPhotoLabel();
}

export function setPhotoLabel(text) {
  $('#pvPhoto').textContent = app.previewPhoto ? `Preview photo: ${text || 'set'}` : 'Preview photo: none (sample image)';
  $('#pvClearPhoto').disabled = !app.previewPhoto;
}

/** Story from the pasted JSON if present, else the selected sample. Remote images go through the proxy. */
function currentStory() {
  const txt = $('#pvJson').value.trim();
  let s;
  if (txt) {
    try { s = JSON.parse(txt); } catch (e) { throw new Error(`Story JSON is not valid: ${e.message}`); }
  } else {
    s = samples[+$('#pvSample').value] || {};
  }
  const st = { ...s };
  if (app.previewPhoto) st.image = app.previewPhoto;
  else if (typeof st.image === 'string' && /^https?:/i.test(st.image)) st.image = proxied(st.image);
  return st;
}

function fitPreview() {
  const box = $('#pvStage');
  const s = Math.max(0.1, Math.min((box.clientWidth - 24) / W, (box.clientHeight - 24) / H));
  pc.setDimensions({ width: W * s, height: H * s });
  pc.setZoom(s);
}

export async function renderPreview() {
  const mine = ++seq;
  const report = $('#pvReport');
  let story;
  try { story = currentStory(); } catch (e) { report.innerHTML = `<p class="err">${esc(e.message)}</p>`; return; }
  report.innerHTML = '<p class="muted">Rendering...</p>';
  try {
    if (!pc) { pc = new fabric.StaticCanvas($('#previewCanvas'), { width: W, height: H, backgroundColor: '#000000' }); app.previewCanvas = pc; }
    const json = serialize(app.canvas);
    pc.clear();
    await pc.loadFromJSON(json);
    pc.backgroundColor = json.background ?? '#000000';
    const { missing, errors } = await applyStory(pc, story, fabric);
    if (mine !== seq) return;
    fitPreview();
    pc.requestRenderAll();
    const miss = missing.length ? `<p><strong>Missing fields (hidden):</strong> ${missing.map(esc).join(', ')}</p>` : '<p class="ok">All bound fields have values.</p>';
    const errs = errors.length ? `<p class="err"><strong>Errors:</strong></p><ul>${errors.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : '';
    report.innerHTML = miss + errs;
  } catch (e) {
    if (mine === seq) report.innerHTML = `<p class="err">Preview failed: ${esc(e.message || e)}</p>`;
  }
}

function downloadPng() {
  if (!pc) return toast('Render a preview first', 'err');
  const z = pc.getZoom();
  pc.setZoom(1);
  pc.setDimensions({ width: W, height: H });
  let url;
  try { url = pc.toDataURL({ format: 'png' }); } finally {
    pc.setDimensions({ width: W * z, height: H * z });
    pc.setZoom(z);
  }
  const a = document.createElement('a');
  a.href = url;
  a.download = `${(app.tpl.name || 'poster').replace(/[^\w-]+/g, '-')}-preview.png`;
  a.click();
}
