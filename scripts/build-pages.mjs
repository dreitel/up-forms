// Builds the static GitHub Pages version of UP Forms into ./dist.
// The app runs fully in the browser there (js/demo-api.js + IndexedDB),
// so it is a demo/testing site, not shared company storage.
//
//   PAGES_BASE=/up-forms/ node scripts/build-pages.mjs
//
// PAGES_BASE is the path the site is served from: "/<repo>/" for a project site,
// "/" for a user site (<name>.github.io) or a custom domain.
import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const NM = join(ROOT, 'node_modules');
const OUT = join(ROOT, process.env.PAGES_OUT || 'dist');
let BASE = process.env.PAGES_BASE || '/';
if (!BASE.startsWith('/')) BASE = '/' + BASE;
if (!BASE.endsWith('/')) BASE += '/';

rmSync(OUT, { recursive: true, force: true });
cpSync(join(ROOT, 'public'), OUT, { recursive: true });

// Same files the server exposes under /vendor (only what the browser actually loads).
const vendor = (from, to, filter = () => true) => {
  mkdirSync(join(OUT, 'vendor', to), { recursive: true });
  for (const f of readdirSync(from)) if (filter(f)) cpSync(join(from, f), join(OUT, 'vendor', to, f));
};
vendor(join(NM, 'tesseract.js', 'dist'), 'tesseract', f => f === 'tesseract.min.js' || f === 'worker.min.js');
vendor(join(NM, 'tesseract.js-core'), 'tesseract-core', f => f.endsWith('.wasm.js'));
vendor(join(NM, '@tesseract.js-data', 'eng', '4.0.0_best_int'), 'lang');
vendor(join(NM, '@tesseract.js-data', 'rus', '4.0.0_best_int'), 'lang');
vendor(join(NM, 'pdfjs-dist', 'build'), 'pdfjs', f => f === 'pdf.min.mjs' || f === 'pdf.worker.min.mjs');

// Point every page at the Pages base path and switch it into browser-only mode.
const walk = d => readdirSync(d).flatMap(f => { const p = join(d, f); return statSync(p).isDirectory() ? walk(p) : [p]; });
let pages = 0;
for (const file of walk(OUT).filter(f => f.endsWith('.html'))) {
  const html = readFileSync(file, 'utf8');
  if (!html.includes('<base href="/">')) throw new Error(`${file} is missing <base href="/">`);
  writeFileSync(file, html.replace('<base href="/">', `<base href="${BASE}"><meta name="up-static" content="1">`));
  pages++;
}
// The training apps. The server only sends them to signed-in people; in this public demo they are open files.
mkdirSync(join(OUT, 'app'), { recursive: true });
for (const f of readdirSync(join(ROOT, 'portal-content'))) cpSync(join(ROOT, 'portal-content', f), join(OUT, 'app', f));
writeFileSync(join(OUT, '.nojekyll'), '');
console.log(`Built ${pages} pages into ${OUT} for base ${BASE}`);
