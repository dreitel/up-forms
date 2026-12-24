// Server API integration tests: workflow, permissions and validation.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';

const dataDir = mkdtempSync(join(tmpdir(), 'up-forms-test-'));
process.env.UP_DATA_DIR = dataDir;
const require = createRequire(import.meta.url);
const origLog = console.log; console.log = () => {};          // silence first-run banner
const app = require('../server/server.js');
console.log = origLog;

let server, base;
before(() => new Promise(r => { server = app.listen(0, () => { base = `http://127.0.0.1:${server.address().port}`; r(); }); }));
after(() => { server.close(); rmSync(dataDir, { recursive: true, force: true }); });

const SIG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const validData = (over = {}) => ({
  request_date: '2026-12-18', customer_name: 'Olga Petrenko', phone: '(718) 555-3301', invoice_no: 'MCD1549',
  purchase_date: '2026-11-14', amount_paid: 2218.88, refund_type: 'partial', refund_amount: 1664.16, refund_method: 'zelle',
  reasons: ['product_defect'], goods_return: 'not_needed', customer_ack: 'Olga Petrenko', rep_name: 'Sales Staff',
  rep_signature: SIG, rep_signature_date: '2026-12-18', ...over,
});

async function login(username, password) {
  const r = await fetch(base + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username, password }) });
  assert.equal(r.status, 200, `login ${username}`);
  const cookie = r.headers.get('set-cookie').split(';')[0];
  const call = async (path, { method = 'GET', body, form } = {}) => {
    const opts = { method, headers: { cookie } };
    if (form) opts.body = form;
    else if (body) { opts.headers['content-type'] = 'application/json'; opts.body = JSON.stringify(body); }
    const res = await fetch(base + path, opts);
    return { status: res.status, data: await res.json().catch(() => null), res };
  };
  call.submit = (data, files = []) => {
    const fd = new FormData();
    fd.append('form_type', 'refund'); fd.append('data', JSON.stringify(data));
    for (const [field, blob, name] of files) fd.append(field, blob, name);
    return call('/api/submissions', { method: 'POST', form: fd });
  };
  return call;
}
const staff = () => login('staff', 'UnitedPorte!staff');
const admin = () => login('admin', 'UnitedPorte!admin');
const acct = () => login('accounting', 'UnitedPorte!acct');

test('rejects wrong password and anonymous requests', async () => {
  const r = await fetch(base + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'staff', password: 'nope' }) });
  assert.equal(r.status, 401);
  assert.equal((await fetch(base + '/api/submissions')).status, 401);
});

test('server-side validation catches missing fields and refund above amount paid', async () => {
  const s = await staff();
  const r1 = await s.submit(validData({ phone: '', customer_name: '', customer_ack: '', rep_name: '', rep_signature: '', rep_signature_date: '' }));
  assert.equal(r1.status, 400);
  assert.deepEqual(r1.data.errors.map(e => e.field).sort(), ['phone']);
  const r2 = await s.submit(validData({ refund_amount: 5000 }));
  assert.deepEqual(r2.data.errors, [{ field: 'refund_amount', code: 'exceeds_paid' }]);
  const r3 = await s.submit(validData({ goods_return: 'planned', goods_return_date: '' }));
  assert.deepEqual(r3.data.errors, [{ field: 'goods_return_date', code: 'date' }]);
});

test('full workflow: submit → admin approves → accounting processes', async () => {
  const s = await staff(), a = await admin(), ac = await acct();
  const png = new Blob([Buffer.from(SIG.split(',')[1], 'base64')], { type: 'image/png' });
  const created = await s.submit(validData(), [['invoice', png, 'invoice.png']]);
  assert.equal(created.status, 200);
  const sub = created.data.submission;
  assert.match(sub.ref, /^RF-\d{4}-\d{4}$/);
  assert.equal(sub.status, 'pending_approval');
  assert.equal(sub.attachments.length, 1);

  // Accounting can't see or process it before approval; staff can't approve.
  assert.equal((await ac(`/api/submissions/${sub.id}`)).status, 404);
  assert.equal((await s(`/api/submissions/${sub.id}/decision`, { method: 'POST', body: { action: 'approve' } })).status, 403);
  assert.equal((await ac(`/api/submissions/${sub.id}/accounting`, { method: 'POST', body: {} })).status, 409);

  // Approval needs a signature and an amount within what was paid.
  let r = await a(`/api/submissions/${sub.id}/decision`, { method: 'POST', body: { action: 'approve', approved_amount: 1500 } });
  assert.deepEqual(r.data.errors, [{ field: 'signature', code: 'required' }]);
  r = await a(`/api/submissions/${sub.id}/decision`, { method: 'POST', body: { action: 'approve', approved_amount: 9999, signature: SIG } });
  assert.equal(r.status, 400);
  r = await a(`/api/submissions/${sub.id}/decision`, { method: 'POST', body: { action: 'approve', approved_amount: 1500, signature: SIG, approver_name: 'CEO' } });
  assert.equal(r.data.submission.status, 'approved');
  assert.equal(r.data.submission.approval.approved_amount, 1500);

  // Now it's in the accounting queue.
  const queue = await ac('/api/submissions?status=approved');
  assert.ok(queue.data.submissions.some(x => x.id === sub.id));
  r = await ac(`/api/submissions/${sub.id}/accounting`, { method: 'POST', body: { doc_no_1c: 'RT-1', refund_date: '2026-12-19', amount_refunded: 1600, method_used: 'Zelle' } });
  assert.deepEqual(r.data.errors, [{ field: 'amount_refunded', code: 'exceeds_approved' }]);
  r = await ac(`/api/submissions/${sub.id}/accounting`, { method: 'POST', body: { doc_no_1c: 'RT-1', payment_ref: 'Z-88', refund_date: '2026-12-19', amount_refunded: 1500, method_used: 'Zelle' } });
  assert.equal(r.data.submission.status, 'processed');
  assert.deepEqual(r.data.submission.events.map(e => e.action), ['submitted', 'approved', 'processed']);

  // Accounting can open the attached invoice once approved.
  const file = await ac(`/api/attachments/${sub.attachments[0].id}`);
  assert.equal(file.res.headers.get('content-type'), 'image/png');
});

test('return for info → submitter edits and resends; others cannot edit', async () => {
  const s = await staff(), a = await admin();
  const { data } = await s.submit(validData());
  const id = data.submission.id;
  let r = await a(`/api/submissions/${id}/decision`, { method: 'POST', body: { action: 'return' } });
  assert.deepEqual(r.data.errors, [{ field: 'note', code: 'required' }]);
  r = await a(`/api/submissions/${id}/decision`, { method: 'POST', body: { action: 'return', note: 'Attach bank statement' } });
  assert.equal(r.data.submission.status, 'needs_info');

  const fd = () => { const f = new FormData(); f.append('data', JSON.stringify(validData({ refund_type: 'full' }))); f.append('note', 'Done'); return f; };
  assert.equal((await a(`/api/submissions/${id}`, { method: 'PUT', form: fd() })).status, 404);
  r = await s(`/api/submissions/${id}`, { method: 'PUT', form: fd() });
  assert.equal(r.data.submission.status, 'pending_approval');
  assert.equal(r.data.submission.data.refund_amount, 2218.88, 'full refund = amount paid');
  assert.equal((await s(`/api/submissions/${id}`, { method: 'PUT', form: fd() })).status, 409, 'not editable once resent');
});

test('staff only see their own requests; admin manages users', async () => {
  const a = await admin();
  let r = await a('/api/users', { method: 'POST', body: { username: 'ivan', name: 'Ivan', password: 'short', roles: ['staff'] } });
  assert.equal(r.data.error, 'invalid_user');
  r = await a('/api/users', { method: 'POST', body: { username: 'ivan', name: 'Ivan', password: 'longenough1', roles: ['staff'] } });
  assert.equal(r.status, 200);
  const ivan = await login('ivan', 'longenough1');
  assert.equal((await ivan('/api/submissions')).data.submissions.length, 0);
  assert.equal((await ivan('/api/users')).status, 403);
  r = await a(`/api/users/${(await a('/api/me')).data.user.id}`, { method: 'PATCH', body: { active: false } });
  assert.equal(r.data.error, 'cannot_demote_self');
});
