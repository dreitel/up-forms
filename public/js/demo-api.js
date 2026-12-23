// Browser-only backend for the GitHub Pages demo.
// Implements the same /api routes as server/server.js, with the same validation
// (js/forms/refund-schema.mjs), but stores everything in this browser's IndexedDB.
// Nothing is shared between browsers or people. For real use, run the Node server.
import * as refund from './forms/refund-schema.mjs';
import * as rules from './portal/rules.mjs';

const FORMS = { [refund.type]: refund };
const appRoot = new URL('../app/', import.meta.url);
let catalogCache = null;
const catalog = async () => (catalogCache ||= await (await fetch(new URL('catalog.json', appRoot))).json());
const STATUSES = ['pending_approval', 'needs_info', 'rejected', 'approved', 'processed'];
const SESSION_KEY = 'up_demo_session';
const SEED = [
  ['admin', 'CEO / Admin', ['admin'], 'UnitedPorte!admin'],
  ['lead', 'Team Lead', ['moderator'], 'UnitedPorte!lead'],
  ['accounting', 'Accounting', ['accountant'], 'UnitedPorte!acct'],
  ['staff', 'Sales Staff', ['staff'], 'UnitedPorte!staff'],
];
export const DEMO_ACCOUNTS = SEED.map(([u, , r, p]) => ({ username: u, role: r[0], password: p }));

// ---------- IndexedDB ----------
let dbp = null;
function idb() {
  dbp ||= new Promise((res, rej) => {
    const r = indexedDB.open('up-forms-demo', 1);
    r.onupgradeneeded = () => { r.result.createObjectStore('kv'); r.result.createObjectStore('files'); };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  return dbp;
}
async function tx(store, mode, fn) {
  const db = await idb();
  return new Promise((res, rej) => {
    const t = db.transaction(store, mode);
    const req = fn(t.objectStore(store));
    t.oncomplete = () => res(req?.result);
    t.onerror = () => rej(t.error);
  });
}
const kvGet = k => tx('kv', 'readonly', s => s.get(k));
const kvPut = (k, v) => tx('kv', 'readwrite', s => s.put(v, k));
const fileGet = id => tx('files', 'readonly', s => s.get(id));
const filePut = (id, blob) => tx('files', 'readwrite', s => s.put(blob, id));

export async function resetDemo() {
  const db = await idb();
  db.close(); dbp = null; state = null;
  await new Promise((res, rej) => { const r = indexedDB.deleteDatabase('up-forms-demo'); r.onsuccess = res; r.onerror = () => rej(r.error); r.onblocked = res; });
  localStorage.removeItem(SESSION_KEY);
}

// ---------- passwords (PBKDF2) ----------
const hex = b => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');
const unhex = h => new Uint8Array(h.match(/../g).map(x => parseInt(x, 16)));
async function pbkdf2(pw, salt) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(pw), 'PBKDF2', false, ['deriveBits']);
  return hex(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: 100000 }, key, 256));
}
async function hashPassword(pw) { const salt = crypto.getRandomValues(new Uint8Array(16)); return `pbkdf2$${hex(salt)}$${await pbkdf2(pw, salt)}`; }
async function verifyPassword(pw, stored) { const [, s, h] = stored.split('$'); return (await pbkdf2(pw, unhex(s))) === h; }

// ---------- state ----------
let state = null;
async function load() {
  if (state) return state;
  state = await kvGet('state');
  if (!state) {
    state = { seq: { user: 0, sub: 0, event: 0, att: 0 }, users: [], submissions: [], events: [], attachments: [] };
    for (const [username, name, roles, pw] of SEED) {
      state.users.push({ id: ++state.seq.user, username, name, roles, active: true, password_hash: await hashPassword(pw) });
    }
  }
  // Fields added after the first UP Forms release.
  if (!state.results) {
    Object.assign(state, { results: [], portal: {}, access: {}, links: [] });
    const first = state.users.find(u => u.roles.includes('admin'));
    if (first) first.owner = true;
    await save();
  }
  state.payments ||= [];
  return state;
}
const save = () => kvPut('state', state);
const now = () => new Date().toISOString();
const pub = u => ({ id: u.id, username: u.username, name: u.name, roles: [...u.roles], active: u.active, owner: !!u.owner });

// ---------- responses ----------
class HttpError extends Error { constructor(status, data) { super(data.error); this.status = status; this.data = data; } }
const fail = (status, error, extra = {}) => { throw new HttpError(status, { error, ...extra }); };
const bad = (error, extra) => fail(400, error, extra);

function currentUser() {
  const id = Number(localStorage.getItem(SESSION_KEY));
  const u = state.users.find(x => x.id === id && x.active);
  return u ? pub(u) : null;
}
const requireAuth = () => currentUser() || fail(401, 'not_authenticated');
function requireRole(...roles) {
  const u = requireAuth();
  if (!roles.some(r => u.roles.includes(r))) fail(403, 'forbidden');
  return u;
}
function canView(user, s) {
  if (user.roles.includes('admin') || s.created_by === user.id) return true;
  return user.roles.includes('accountant') && ['approved', 'processed'].includes(s.status);
}
function logEvent(subId, userId, action, note = null) {
  state.events.push({ id: ++state.seq.event, submission_id: subId, user_id: userId, action, note, created_at: now() });
}

const blobUrls = new Map();
async function attachmentUrl(a) {
  if (!blobUrls.has(a.id)) {
    const blob = await fileGet(a.id);
    blobUrls.set(a.id, blob ? URL.createObjectURL(blob) : '');
  }
  return blobUrls.get(a.id);
}

async function toPayment({ has_photo, ...p }) {
  let photo_url = null;
  if (has_photo) {
    const key = `pay${p.id}`;
    if (!blobUrls.has(key)) { const b = await fileGet(key); blobUrls.set(key, b ? URL.createObjectURL(b) : ''); }
    photo_url = blobUrls.get(key) || null;
  }
  return { ...p, user_name: state.users.find(u => u.id === p.user_id)?.name || '—', photo_url };
}

async function toSubmission(s, full = false) {
  const form = FORMS[s.form_type];
  const creator = state.users.find(u => u.id === s.created_by);
  const out = {
    id: s.id, ref: s.ref, form_type: s.form_type, status: s.status, created_at: s.created_at, updated_at: s.updated_at,
    created_by: creator && { id: creator.id, name: creator.name, username: creator.username },
    summary: form.summary(s.data), approval: s.approval, accounting: s.accounting,
  };
  if (full) {
    out.data = s.data;
    out.attachments = await Promise.all(state.attachments.filter(a => a.submission_id === s.id)
      .map(async a => ({ id: a.id, kind: a.kind, filename: a.filename, mime: a.mime, size: a.size, created_at: a.created_at, url: await attachmentUrl(a) })));
    out.events = state.events.filter(e => e.submission_id === s.id)
      .map(e => ({ action: e.action, note: e.note, created_at: e.created_at, user_name: state.users.find(u => u.id === e.user_id)?.name }));
  }
  return out;
}

function nextRef(form) {
  const year = new Date().getFullYear();
  const pre = `${form.prefix}-${year}-`;
  const n = state.submissions.filter(s => s.ref.startsWith(pre)).length + 1;
  return pre + String(n).padStart(4, '0');
}

const ALLOWED_MIME = /^(image\/(png|jpe?g|webp|gif|bmp|tiff|heic|heif)|application\/pdf)$/;
async function saveFiles(form, subId, userId) {
  for (const kind of ['invoice', 'supporting']) {
    for (const f of form.getAll(kind)) {
      if (!(f instanceof Blob) || !ALLOWED_MIME.test(f.type)) continue;
      if (f.size > 20 * 1024 * 1024) bad('upload_limit_file_size');
      const id = ++state.seq.att;
      await filePut(id, f);
      state.attachments.push({ id, submission_id: subId, kind, filename: (f.name || 'file').slice(0, 200), mime: f.type, size: f.size, uploaded_by: userId, created_at: now() });
    }
  }
}
function parseData(form) { try { return JSON.parse(form.get('data') || '{}'); } catch { return bad('invalid_json'); } }
const getSub = id => state.submissions.find(s => s.id === Number(id));

// ---------- routes ----------
const requireModule = id => {
  const u = requireAuth();
  if (!rules.canUse(u, id, state.access)) fail(403, 'forbidden');
  return u;
};
const requireCheck = check => { const u = requireAuth(); if (!check(u)) fail(403, 'forbidden'); return u; };
const cleanRoles = roles => (Array.isArray(roles) ? roles.filter(x => rules.ROLES.includes(x)) : null);
const appUser = m => (rules.APPS.includes(m[1]) ? requireModule(m[1]) : fail(404, 'not_found'));
const settingsBody = () => ({ access: rules.accessMap(state.access), links: state.links });

const routes = [
  ['GET', /^\/api\/portal\/me$/, () => {
    const u = requireAuth();
    return { modules: rules.MODULES.filter(m => rules.canUse(u, m.id, state.access)).map(m => m.id), links: rules.linksFor(u, state.links), admin: rules.isAdmin(u), report: rules.canReport(u) };
  }],
  ['GET', /^\/api\/portal\/catalog$/, async () => {
    const u = requireAuth(), c = await catalog();
    return { academy: rules.canUse(u, 'academy', state.access) ? c.academy : [], decks: rules.canUse(u, 'decks', state.access) ? c.decks : [] };
  }],
  ['GET', /^\/api\/portal\/state\/(\w+)$/, ({ m }) => ({ data: state.portal[`${appUser(m).id}:${m[1]}`] ?? null })],
  ['PUT', /^\/api\/portal\/state\/(\w+)$/, async ({ body, m }) => {
    const u = appUser(m), app = m[1], data = body?.data;
    if (data === null || typeof data !== 'object') bad('validation');
    state.portal[`${u.id}:${app}`] = data;
    for (const r of rules.deriveResults(app, data, await catalog())) {
      if (!state.results.some(x => x.user_id === u.id && x.source === app && x.item_id === r.item_id && x.taken_at === r.taken_at)) state.results.push({ user_id: u.id, source: app, ...r });
    }
    await save();
    return { ok: true };
  }],
  ['GET', /^\/api\/portal\/report$/, async () => {
    requireCheck(rules.canReport);
    const c = await catalog(), decks = {};
    state.users.forEach(u => { const d = state.portal[`${u.id}:decks`]; if (d) decks[u.id] = Object.keys(d.done || {}).filter(id => c.decks.some(x => x.id === id)); });
    return {
      users: [...state.users].sort((a, b) => a.name.localeCompare(b.name)).map(u => ({ ...pub(u), last_seen: u.last_seen })),
      results: state.results, decks,
      totals: { academy: c.academy.filter(i => /^m\d/.test(i.id)).length, decks: c.decks.length },
    };
  }],
  ['GET', /^\/api\/portal\/settings$/, () => { requireCheck(rules.isAdmin); return settingsBody(); }],
  ['PUT', /^\/api\/portal\/settings$/, async ({ body }) => {
    requireCheck(rules.isAdmin);
    if (body?.access) state.access = rules.cleanAccess(body.access);
    if (body?.links) state.links = rules.cleanLinks(body.links);
    await save();
    return settingsBody();
  }],

  ['POST', /^\/api\/login$/, async ({ body }) => {
    const u = state.users.find(x => x.username.toLowerCase() === String(body?.username || '').toLowerCase() && x.active);
    if (!u || !(await verifyPassword(String(body?.password || ''), u.password_hash))) fail(401, 'invalid_credentials');
    localStorage.setItem(SESSION_KEY, String(u.id));
    u.last_seen = now(); await save();
    return { user: pub(u) };
  }],
  ['POST', /^\/api\/logout$/, () => { localStorage.removeItem(SESSION_KEY); return { ok: true }; }],
  ['GET', /^\/api\/me$/, () => ({ user: requireAuth() })],
  ['POST', /^\/api\/me\/password$/, async ({ body }) => {
    const me = requireAuth(), u = state.users.find(x => x.id === me.id);
    if (!(await verifyPassword(String(body?.current || ''), u.password_hash))) bad('invalid_credentials');
    if (String(body?.next || '').length < 8) bad('password_too_short');
    u.password_hash = await hashPassword(body.next); await save();
    return { ok: true };
  }],

  ['GET', /^\/api\/users$/, () => { requireCheck(rules.canManageTeam); return { users: [...state.users].sort((a, b) => a.name.localeCompare(b.name)).map(pub) }; }],
  ['POST', /^\/api\/users$/, async ({ body }) => {
    const me = requireCheck(rules.canManageTeam);
    const { username, name, password, roles } = body || {};
    const r = cleanRoles(roles) || [];
    if (!username || !name || String(password || '').length < 8 || !r.length) bad('invalid_user');
    const why = rules.userChangeError(me, null, { roles: r });
    if (why) fail(403, why);
    if (state.users.some(u => u.username.toLowerCase() === String(username).trim().toLowerCase())) bad('username_taken');
    const u = { id: ++state.seq.user, username: String(username).trim(), name: String(name).trim(), roles: r, active: true, password_hash: await hashPassword(password) };
    state.users.push(u); await save();
    return { user: pub(u) };
  }],
  ['PATCH', /^\/api\/users\/(\d+)$/, async ({ body, m }) => {
    const me = requireCheck(rules.canManageTeam);
    const u = state.users.find(x => x.id === Number(m[1])) || fail(404, 'not_found');
    const { name, username, roles, active, password } = body || {};
    const login = username === undefined ? null : String(username).trim();
    if (login === '' || (name !== undefined && !String(name).trim())) bad('invalid_user');
    const r = cleanRoles(roles);
    if (r && !r.length) bad('invalid_user');
    if (password && String(password).length < 8) bad('password_too_short');
    const why = rules.userChangeError(me, pub(u), { roles: r, active });
    if (why) fail(why === 'cannot_demote_self' ? 400 : 403, why);
    if (login) {
      if (state.users.some(x => x.id !== u.id && x.username.toLowerCase() === login.toLowerCase())) bad('username_taken');
      u.username = login;
    }
    if (name) u.name = String(name).trim();
    if (r) u.roles = r;
    if (typeof active === 'boolean') u.active = active;
    if (password) u.password_hash = await hashPassword(password);
    await save();
    return { user: pub(u) };
  }],

  ['POST', /^\/api\/payments$/, async ({ form }) => {
    const u = requireModule('payments');
    const p = rules.cleanPayment(parseData(form)) || bad('validation');
    const photo = form.get('photo');
    if (p.method === 'card' && !(photo instanceof Blob && photo.type.startsWith('image/'))) bad('validation');
    if (photo instanceof Blob && photo.size > 20 * 1024 * 1024) bad('upload_limit_file_size');
    const row = { id: (state.payments.at(-1)?.id || 0) + 1, user_id: u.id, ...p, has_photo: p.method === 'card', created_at: now(), shared_at: null, recorded_at: null };
    if (row.has_photo) await filePut(`pay${row.id}`, photo);
    state.payments.push(row); await save();
    return { payment: await toPayment(row) };
  }],
  ['GET', /^\/api\/payments$/, async ({ q }) => {
    const u = requireAuth(), all = q.get('scope') === 'all';
    if (all && !rules.canAccount(u)) fail(403, 'forbidden');
    const rows = state.payments.filter(p => all || p.user_id === u.id).reverse();
    return { payments: await Promise.all(rows.map(toPayment)) };
  }],
  ['POST', /^\/api\/payments\/(\d+)\/shared$/, async ({ m }) => {
    const u = requireAuth(), p = state.payments.find(x => x.id === Number(m[1]) && x.user_id === u.id) || fail(404, 'not_found');
    p.shared_at = now(); await save();
    return { ok: true };
  }],
  ['POST', /^\/api\/payments\/(\d+)\/recorded$/, async ({ body, m }) => {
    requireRole('accountant', 'admin');
    const p = state.payments.find(x => x.id === Number(m[1])) || fail(404, 'not_found');
    p.recorded_at = body?.recorded === true ? now() : null; await save();
    return { ok: true };
  }],

  ['GET', /^\/api\/forms$/, () => { requireAuth(); return { forms: Object.values(FORMS).map(f => ({ type: f.type, title: f.title, prefix: f.prefix })) }; }],
  ['GET', /^\/api\/submissions$/, async ({ q }) => {
    const u = requireAuth();
    let list = state.submissions;
    if (q.get('type')) list = list.filter(s => s.form_type === q.get('type'));
    if (q.get('status')) { const st = q.get('status').split(',').filter(x => STATUSES.includes(x)); if (st.length) list = list.filter(s => st.includes(s.status)); }
    if (q.get('scope') === 'mine' || !(u.roles.includes('admin') || u.roles.includes('accountant'))) list = list.filter(s => s.created_by === u.id);
    else if (!u.roles.includes('admin')) list = list.filter(s => ['approved', 'processed'].includes(s.status) || s.created_by === u.id);
    list = [...list].sort((a, b) => b.updated_at.localeCompare(a.updated_at)).slice(0, 500);
    return { submissions: await Promise.all(list.map(s => toSubmission(s))) };
  }],
  ['GET', /^\/api\/stats$/, () => {
    const u = requireAuth();
    const visible = u.roles.includes('admin') ? state.submissions
      : u.roles.includes('accountant') ? state.submissions.filter(s => ['approved', 'processed'].includes(s.status) || s.created_by === u.id)
        : state.submissions.filter(s => s.created_by === u.id);
    const counts = Object.fromEntries(STATUSES.map(s => [s, 0]));
    visible.forEach(s => counts[s.status]++);
    const mine = {};
    state.submissions.filter(s => s.created_by === u.id).forEach(s => { mine[s.status] = (mine[s.status] || 0) + 1; });
    return { counts, mine };
  }],
  ['GET', /^\/api\/submissions\/(\d+)$/, async ({ m }) => {
    const u = requireAuth(), s = getSub(m[1]);
    if (!s || !canView(u, s)) fail(404, 'not_found');
    return { submission: await toSubmission(s, true) };
  }],
  ['POST', /^\/api\/submissions$/, async ({ form }) => {
    const u = requireModule('refunds');
    const f = FORMS[String(form?.get('form_type') || '')] || bad('unknown_form');
    const data = f.sanitize(parseData(form));
    const errors = f.validate(data);
    if (errors.length) bad('validation', { errors });
    const s = { id: ++state.seq.sub, ref: nextRef(f), form_type: f.type, status: 'pending_approval', data, approval: null, accounting: null, created_by: u.id, created_at: now(), updated_at: now() };
    state.submissions.push(s);
    await saveFiles(form, s.id, u.id);
    logEvent(s.id, u.id, 'submitted'); await save();
    return { submission: await toSubmission(s, true) };
  }],
  ['PUT', /^\/api\/submissions\/(\d+)$/, async ({ form, m }) => {
    const u = requireAuth(), s = getSub(m[1]);
    if (!s || s.created_by !== u.id) fail(404, 'not_found');
    if (s.status !== 'needs_info') fail(409, 'not_editable');
    const f = FORMS[s.form_type];
    const data = f.sanitize(parseData(form));
    const errors = f.validate(data);
    if (errors.length) bad('validation', { errors });
    Object.assign(s, { data, status: 'pending_approval', updated_at: now() });
    await saveFiles(form, s.id, u.id);
    logEvent(s.id, u.id, 'resubmitted', String(form.get('note') || '').slice(0, 1000) || null); await save();
    return { submission: await toSubmission(s, true) };
  }],
  ['POST', /^\/api\/submissions\/(\d+)\/decision$/, async ({ body, m }) => {
    const u = requireRole('admin'), s = getSub(m[1]) || fail(404, 'not_found');
    if (s.status !== 'pending_approval') fail(409, 'not_pending');
    const { action, note, approved_amount, approver_name, signature } = body || {};
    const cleanNote = String(note || '').trim().slice(0, 2000);
    const approval = { action, note: cleanNote, by: u.name, by_id: u.id, at: now() };
    let status;
    if (action === 'approve') {
      const amt = Math.round(Number(approved_amount) * 100) / 100;
      if (!(amt > 0) || (s.data.amount_paid != null && amt > s.data.amount_paid)) bad('validation', { errors: [{ field: 'approved_amount', code: 'amount' }] });
      if (typeof signature !== 'string' || !/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(signature)) bad('validation', { errors: [{ field: 'signature', code: 'required' }] });
      Object.assign(approval, { approved_amount: amt, approver_name: String(approver_name || u.name).slice(0, 200), signature });
      status = 'approved';
    } else if (action === 'reject' || action === 'return') {
      if (!cleanNote) bad('validation', { errors: [{ field: 'note', code: 'required' }] });
      status = action === 'reject' ? 'rejected' : 'needs_info';
    } else bad('invalid_action');
    Object.assign(s, { status, approval, updated_at: now() });
    logEvent(s.id, u.id, action === 'approve' ? 'approved' : action === 'reject' ? 'rejected' : 'returned', cleanNote || null); await save();
    return { submission: await toSubmission(s, true) };
  }],
  ['POST', /^\/api\/submissions\/(\d+)\/accounting$/, async ({ body, m }) => {
    const u = requireRole('accountant', 'admin'), s = getSub(m[1]) || fail(404, 'not_found');
    if (s.status !== 'approved') fail(409, 'not_approved');
    const b = body || {}, str = (v, n = 200) => String(v ?? '').trim().slice(0, n);
    const acc = {
      doc_no_1c: str(b.doc_no_1c, 60), payment_ref: str(b.payment_ref, 120), refund_date: str(b.refund_date, 10),
      amount_refunded: Math.round(Number(b.amount_refunded) * 100) / 100, method_used: str(b.method_used, 60), note: str(b.note, 2000),
      by: u.name, by_id: u.id, at: now(),
    };
    const errors = [];
    if (!acc.doc_no_1c) errors.push({ field: 'doc_no_1c', code: 'required' });
    if (!/^\d{4}-\d{2}-\d{2}$/.test(acc.refund_date)) errors.push({ field: 'refund_date', code: 'date' });
    if (!(acc.amount_refunded > 0)) errors.push({ field: 'amount_refunded', code: 'amount' });
    else if (s.approval?.approved_amount && acc.amount_refunded > s.approval.approved_amount) errors.push({ field: 'amount_refunded', code: 'exceeds_approved' });
    if (!acc.method_used) errors.push({ field: 'method_used', code: 'required' });
    if (errors.length) bad('validation', { errors });
    Object.assign(s, { status: 'processed', accounting: acc, updated_at: now() });
    logEvent(s.id, u.id, 'processed', acc.note || null); await save();
    return { submission: await toSubmission(s, true) };
  }],
  ['POST', /^\/api\/submissions\/(\d+)\/comment$/, async ({ body, m }) => {
    const u = requireAuth(), s = getSub(m[1]);
    if (!s || !canView(u, s)) fail(404, 'not_found');
    const note = String(body?.note || '').trim().slice(0, 2000);
    if (!note) bad('validation', { errors: [{ field: 'note', code: 'required' }] });
    logEvent(s.id, u.id, 'comment', note); s.updated_at = now(); await save();
    return { ok: true };
  }],
];

/** Same contract as fetch()+JSON on the real server: resolves {status, data}. */
export async function demoApi(path, { method = 'GET', body, form } = {}) {
  await load();
  const url = new URL(path, 'http://demo');
  const route = routes.find(([m, re]) => m === method && re.test(url.pathname));
  if (!route) return { status: 404, data: { error: 'not_found' } };
  try {
    const data = await route[2]({ body, form, q: url.searchParams, m: url.pathname.match(route[1]) });
    return { status: 200, data };
  } catch (e) {
    if (e instanceof HttpError) return { status: e.status, data: e.data };
    console.error(e);
    return { status: 500, data: { error: 'server_error' } };
  }
}
