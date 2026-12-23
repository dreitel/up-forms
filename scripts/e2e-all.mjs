// Starts the Node server (fresh temp database) and the Pages preview, then runs the
// browser test against both. Used by `npm run test:e2e` and by GitHub Actions.
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BASE = process.env.PAGES_BASE || '/up-forms/';
const data = mkdtempSync(join(tmpdir(), 'up-e2e-'));
const procs = [];
const start = (args, env) => { const p = spawn(process.execPath, args, { cwd: ROOT, env: { ...process.env, ...env }, stdio: 'ignore' }); procs.push(p); return p; };
const cleanup = () => { procs.forEach(p => p.kill()); rmSync(data, { recursive: true, force: true }); };
process.on('exit', cleanup);

async function waitFor(url) {
  for (let i = 0; i < 100; i++) { try { if ((await fetch(url)).status < 500) return; } catch { /* not up yet */ } await new Promise(r => setTimeout(r, 200)); }
  throw new Error('Timed out waiting for ' + url);
}

const build = spawnSync(process.execPath, ['scripts/build-pages.mjs'], { cwd: ROOT, env: { ...process.env, PAGES_BASE: BASE }, stdio: 'inherit' });
if (build.status) process.exit(build.status);
start(['--no-warnings', 'server/server.js'], { PORT: '3312', UP_DATA_DIR: data });
start(['scripts/serve-dist.mjs'], { PORT: '4173', PAGES_BASE: BASE });
await waitFor('http://localhost:3312/login');
await waitFor(`http://localhost:4173${BASE}login`);

let failed = 0;
for (const [tag, url] of [['server', 'http://localhost:3312/'], ['pages', `http://localhost:4173${BASE}`]]) {
  console.log(`\n▶ ${tag}`);
  for (const file of ['test/e2e/e2e.mjs', 'test/e2e/portal.mjs']) {
    const r = spawnSync(process.execPath, [file], { cwd: ROOT, env: { ...process.env, E2E_URL: url, E2E_TAG: tag }, stdio: 'inherit' });
    if (r.status) failed++;
  }
}
process.exit(failed ? 1 : 0);
