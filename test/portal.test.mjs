// Portal API: who may change whom, tool access, saved progress and the report.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';

const dataDir = mkdtempSync(join(tmpdir(), 'up-portal-test-'));
process.env.UP_DATA_DIR = dataDir;
const require = createRequire(import.meta.url);
const origLog = console.log; console.log = () => {};
const app = require('../server/server.js');
console.log = origLog;
let server, base;
before(() => new Promise(r => { server = app.listen(0, () => { base = `http://127.0.0.1:${server.address().port}`; r(); }); }));
after(() => { server.close(); rmSync(dataDir, { recursive: true, force: true }); });

async function login(username, password) {
  const r = await fetch(base + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username, password }) });
  assert.equal(r.status, 200, `login ${username}`);
  const cookie = r.headers.get('set-cookie').split(';')[0];
  return async (path, method = 'GET', body) => {
    const res = await fetch(base + path, { method, redirect: 'manual', headers: { cookie, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body && JSON.stringify(body) });
    return { status: res.status, data: await res.json().catch(() => null) };
  };
}

test('signed-out visitors get nothing', async () => {
  for (const path of ['/api/portal/me', '/api/portal/report', '/api/users']) assert.equal((await fetch(base + path)).status, 401, path);
  for (const path of ['/app/academy.html', '/app/sandbox.html']) {
    const r = await fetch(base + path, { redirect: 'manual' });
    assert.notEqual(r.status, 200, path);
  }
});

test('roles: owner makes admins; admins and moderators cannot escalate', async () => {
  const owner = await login('admin', 'UnitedPorte!admin');
  const add = (who, username, roles) => who('/api/users', 'POST', { username, name: username, password: 'Test-password-1', roles });
  assert.ok((await add(owner, 'boss2', ['admin'])).status < 300);
  assert.ok((await add(owner, 'mod', ['moderator'])).status < 300);
  const users = (await owner('/api/users')).data.users;
  const id = name => users.find(u => u.username === name).id;

  const boss = await login('boss2', 'Test-password-1');
  assert.equal((await add(boss, 'sneaky', ['admin'])).status, 403);
  assert.equal((await boss(`/api/users/${id('staff')}`, 'PATCH', { roles: ['admin'] })).status, 403);
  assert.equal((await boss(`/api/users/${id('admin')}`, 'PATCH', { password: 'Taken-over-123' })).status, 403);

  const mod = await login('mod', 'Test-password-1');
  assert.ok((await add(mod, 'newhire', ['staff'])).status < 300);
  assert.equal((await add(mod, 'sneaky', ['moderator'])).status, 403);
  assert.equal((await mod(`/api/users/${id('staff')}`, 'PATCH', { roles: ['moderator'] })).status, 403);
  assert.equal((await mod(`/api/users/${id('boss2')}`, 'PATCH', { active: false })).status, 403);
  assert.equal((await mod('/api/portal/settings', 'PUT', { links: [] })).status, 403);
  assert.equal((await mod('/api/portal/report')).status, 200);

  const staff = await login('staff', 'UnitedPorte!staff');
  assert.equal((await staff('/api/users')).status, 403);
  assert.equal((await staff('/api/portal/report')).status, 403);
  assert.equal((await staff(`/api/users/${id('staff')}`, 'PATCH', { roles: ['admin'] })).status, 403);
});

test('turning a tool off blocks its page, data and submissions; links must be https', async () => {
  const owner = await login('admin', 'UnitedPorte!admin');
  const staff = await login('staff', 'UnitedPorte!staff');
  assert.equal((await staff('/api/portal/state/sandbox')).status, 200);
  await owner('/api/portal/settings', 'PUT', { access: { academy: ['staff'], sandbox: [], decks: ['staff'], refunds: [] } });
  assert.equal((await staff('/api/portal/state/sandbox')).status, 403);
  assert.equal((await staff('/app/sandbox.html')).status, 403);
  assert.equal((await staff('/api/submissions', 'POST', {})).status, 403);
  assert.equal((await owner('/api/portal/state/sandbox')).status, 200);
  const r = await owner('/api/portal/settings', 'PUT', { links: [{ title: 'bad', url: 'javascript:alert(1)', roles: ['staff'] }, { title: 'ok', url: 'https://unitedporte.us', roles: ['staff'] }] });
  assert.deepEqual(r.data.links.map(l => l.title), ['ok']);
});

test('saved progress is private to its owner and shows up in the report', async () => {
  const owner = await login('admin', 'UnitedPorte!admin');
  const staff = await login('staff', 'UnitedPorte!staff');
  const state = { results: { m1: { score: 9, total: 10, pct: 90, pass: true, date: '2026-12-23T10:00:00.000Z', missed: ['2. x'] } } };
  assert.equal((await staff('/api/portal/state/academy', 'PUT', { data: state })).status, 200);
  assert.equal((await owner('/api/portal/state/academy')).data.data, null);
  const report = (await owner('/api/portal/report')).data;
  assert.equal(report.results.filter(x => x.source === 'academy' && x.item_id === 'm1').length, 1);
  assert.equal((await staff('/api/portal/state/nope')).status, 404);
});

test('accountants see only refunds; customer service sees every tool; admins edit logins', async () => {
  const owner = await login('admin', 'UnitedPorte!admin');
  await owner('/api/portal/settings', 'PUT', { access: { payments: ['staff', 'service', 'moderator'] } });
  const fresh = await login('accounting', 'UnitedPorte!acct');
  assert.ok((await owner('/api/users', 'POST', { username: 'cs', name: 'CS', password: 'Test-password-1', roles: ['service'] })).status < 300);
  const cs = (await owner('/api/users')).data.users.find(u => u.username === 'cs');
  assert.equal((await owner(`/api/users/${cs.id}`, 'PATCH', { username: 'staff' })).status, 400);
  assert.equal((await owner(`/api/users/${cs.id}`, 'PATCH', { username: 'cs2', name: 'New Name', password: 'Changed-pass-1' })).status, 200);
  await login('cs2', 'Changed-pass-1');
  assert.equal((await fresh('/api/portal/me')).status, 200);
});

test('default access by role', async () => {
  const { MODULES, canUse } = await import('../public/js/portal/rules.mjs');
  const tools = role => MODULES.filter(m => canUse({ roles: [role] }, m.id)).map(m => m.id);
  assert.deepEqual(tools('accountant'), []);
  for (const role of ['staff', 'service']) assert.deepEqual(tools(role), ['academy', 'sandbox', 'decks', 'refunds', 'payments']);
});

test('showroom payments: card needs a photo; only accounting sees everyone', async () => {
  const owner = await login('admin', 'UnitedPorte!admin');
  await owner('/api/portal/settings', 'PUT', { access: { payments: ['staff', 'service', 'moderator'] } });
  const signIn = async (username, password) => (await fetch(base + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username, password }) })).headers.get('set-cookie').split(';')[0];
  const [staffC, acctC] = [await signIn('staff', 'UnitedPorte!staff'), await signIn('accounting', 'UnitedPorte!acct')];
  const post = (cookie, data, photo) => {
    const f = new FormData(); f.append('data', JSON.stringify(data));
    if (photo) f.append('photo', new Blob([new Uint8Array([255, 216, 255, 217])], { type: 'image/jpeg' }), 'r.jpg');
    return fetch(base + '/api/payments', { method: 'POST', headers: { cookie }, body: f });
  };
  assert.equal((await post(staffC, { method: 'card', invoice_no: 'A1', amount: 10 })).status, 400);
  assert.equal((await post(staffC, { method: 'cash', invoice_no: 'A1', amount: 100 })).status, 400);
  assert.equal((await post(staffC, { method: 'cash', invoice_no: 'A1', amount: 100, change_given: 7.5 })).status, 200);
  const card = (await (await post(staffC, { method: 'card', invoice_no: 'A2', amount: 55 }, true)).json()).payment;
  assert.equal((await post(acctC, { method: 'cash', invoice_no: 'A3', amount: 1, change_given: 0 })).status, 403);
  const get = (path, cookie) => fetch(base + path, { headers: { cookie } });
  assert.equal((await get('/api/payments?scope=all', staffC)).status, 403);
  assert.equal((await (await get('/api/payments?scope=all', acctC)).json()).payments.length, 2);
  assert.equal((await get('/' + card.photo_url, acctC)).status, 200);
  assert.equal((await fetch(base + '/' + card.photo_url)).status, 401);
});
