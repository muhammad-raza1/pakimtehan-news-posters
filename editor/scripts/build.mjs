// Generates the static files the editor and render.html need. Idempotent: safe to re-run.
// Run: npm run build (from editor/). No dependencies.
import { mkdirSync, readFileSync, writeFileSync, copyFileSync, readdirSync, existsSync, statSync, rmSync } from 'node:fs';
import { dirname, join, extname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const EDITOR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const REPO = resolve(EDITOR, '..');
const PUBLIC = join(EDITOR, 'public');
const MAX_IMAGE = 1.5 * 1024 * 1024;
const MAX_SAMPLES = 5 * 1024 * 1024;
const MIME = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif' };

const log = (msg) => console.log(`[build] ${msg}`);
const fatal = (msg) => { console.error(`[build] ERROR: ${msg}`); process.exit(1); };

// ---- vendor: fabric (browser ESM build from node_modules)
const fabricSrc = join(EDITOR, 'node_modules', 'fabric', 'dist', 'index.min.mjs');
if (!existsSync(fabricSrc)) fatal('node_modules/fabric is missing: run "npm install" in editor/ first');
mkdirSync(join(PUBLIC, 'vendor'), { recursive: true });
copyFileSync(fabricSrc, join(PUBLIC, 'vendor', 'fabric.mjs'));
log('vendor/fabric.mjs');

// ---- fonts: ../assets/fonts/Family-Weight-style.woff2 -> public/fonts + fonts.css + fonts.json
// Family names come from camel case: PlayfairDisplay -> "Playfair Display", DMSerifDisplay -> "DM Serif Display".
const familyName = (raw) => raw.replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2').replace(/([a-z])([A-Z])/g, '$1 $2');
const fontDir = join(REPO, 'assets', 'fonts');
const outFonts = join(PUBLIC, 'fonts');
rmSync(outFonts, { recursive: true, force: true });
mkdirSync(outFonts, { recursive: true });
const fonts = [];
if (!existsSync(fontDir)) fatal(`font folder not found: ${fontDir}`);
for (const file of readdirSync(fontDir).filter((f) => f.endsWith('.woff2')).sort()) {
  const m = /^(.+)-(\d{3})-(normal|italic)\.woff2$/.exec(file);
  if (!m) { log(`skip font with unexpected name: ${file}`); continue; }
  copyFileSync(join(fontDir, file), join(outFonts, file));
  fonts.push({ family: familyName(m[1]), weight: Number(m[2]), style: m[3], file });
}
writeFileSync(join(outFonts, 'fonts.json'), JSON.stringify(fonts, null, 1) + '\n');
const css = fonts.map((f) => [
  '@font-face {',
  `  font-family: "${f.family}";`,
  `  font-weight: ${f.weight};`,
  `  font-style: ${f.style};`,
  '  font-display: block;',
  `  src: url("/fonts/${f.file}") format("woff2");`,
  '}',
].join('\n')).join('\n\n') + '\n';
writeFileSync(join(outFonts, 'fonts.css'), css);
log(`fonts: ${fonts.length} files`);

// ---- logos: ../tpf/assets -> public/assets
const outAssets = join(PUBLIC, 'assets');
rmSync(outAssets, { recursive: true, force: true });
mkdirSync(outAssets, { recursive: true });
for (const file of ['tpf-logo-white.png', 'tpf-logo-black.png']) {
  const src = join(REPO, 'tpf', 'assets', file);
  if (existsSync(src)) copyFileSync(src, join(outAssets, file));
  else log(`missing logo ${file} (skipped)`);
}
log('assets: logos');

// ---- samples: ../tpf/samples/*.json (list or {posters:[...]}) flattened into public/samples.json
const sampleDir = join(REPO, 'tpf', 'samples');
const stories = [];
if (existsSync(sampleDir)) {
  for (const file of readdirSync(sampleDir).filter((f) => f.endsWith('.json')).sort()) {
    const data = JSON.parse(readFileSync(join(sampleDir, file), 'utf8'));
    const list = Array.isArray(data) ? data : Array.isArray(data?.posters) ? data.posters : [];
    for (const s of list) stories.push({ ...s, _source: file });
  }
}

const dataUrlFor = (img) => {
  // Relative/local image: look next to the sample file, then in tpf/ and the repo root.
  const rel = img.replace(/^\/+/, '');
  const candidates = [join(sampleDir, img), join(REPO, 'tpf', rel), join(REPO, rel)];
  const found = candidates.find((p) => existsSync(p) && statSync(p).isFile());
  if (!found) return null;
  const size = statSync(found).size;
  const mime = MIME[extname(found).toLowerCase()];
  if (!mime || size > MAX_IMAGE) return null;
  return `data:${mime};base64,${readFileSync(found).toString('base64')}`;
};

let dropped = 0;
for (const s of stories) {
  if (typeof s.image !== 'string' || !s.image) continue;
  if (/^(https?:|data:)/i.test(s.image)) continue; // remote and data URLs are left as they are
  const du = dataUrlFor(s.image);
  if (du) s.image = du;
  else { delete s.image; dropped++; }
}
const samplesJson = JSON.stringify(stories.map(({ _source, ...rest }) => rest));
if (Buffer.byteLength(samplesJson) > MAX_SAMPLES) {
  fatal(`samples.json is ${(Buffer.byteLength(samplesJson) / 1048576).toFixed(1)} MB (limit 5 MB): remove or shrink sample images`);
}
writeFileSync(join(PUBLIC, 'samples.json'), samplesJson + '\n');
log(`samples.json: ${stories.length} stories (${dropped} local images dropped, ${(Buffer.byteLength(samplesJson) / 1024).toFixed(0)} KB)`);

// ---- keep the seed folder present so the Worker import always resolves
const seedsPath = join(EDITOR, 'seed', 'seeds.json');
if (!existsSync(seedsPath)) {
  mkdirSync(dirname(seedsPath), { recursive: true });
  writeFileSync(seedsPath, '[]\n');
  log('created seed/seeds.json as []');
}
log('done');
