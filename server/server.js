'use strict';
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const express = require('express');
const multer = require('multer');
const { db, UPLOAD_DIR } = require('./db');
const auth = require('./auth');
const { FORMS, getForm } = require('./forms');
const portal = require('./portal');
const rules = require('../public/js/portal/rules.mjs');

const PORT = Number(process.env.PORT || 3000);
const ROOT = path.join(__dirname, '..');
const NM = path.join(ROOT, 'node_modules');

const app = express();
app.disable('x-powered-by');
// Behind a hosting provider's proxy, so the sign-in limit counts each visitor separately.
if (process.env.NODE_ENV === 'production') app.set('trust proxy', 1);
app.use(express.json({ limit: '2mb' }));
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'same-origin');
  next();
});
app.use(auth.loadUser);
app.use((req, _res, next) => {
  if (req.user) db.prepare('UPDATE users SET last_seen = ? WHERE id = ?').run(new Date().toISOString(), req.user.id);
  next();
});
app.use(portal.router);

// ---------- helpers ----------
const STATUSES = ['pending_approval', 'needs_info', 'rejected', 'approved', 'processed'];
const now = () => new Date().toISOString();
const J = s => (s ? JSON.parse(s) : null);
const bad = (res, error, extra = {}) => res.status(400).json({ error, ...extra });

function logEvent(submissionId, userId, action, note = null) {
  db.prepare('INSERT INTO events (submission_id, user_id, action, note) VALUES (?, ?, ?, ?)').run(submissionId, userId, action, note);
}

function canView(user, row) {
  if (!user) return false;
  if (user.roles.includes('admin')) return true;
  if (row.created_by === user.id) return true;
  if (user.roles.includes('accountant') && ['approved', 'processed'].includes(row.status)) return true;
  return false;
}

function rowToSubmission(row, { full = false } = {}) {
  const form = getForm(row.form_type);
  const data = J(row.data);
  const creator = db.prepare('SELECT id, name, username FROM users WHERE id = ?').get(row.created_by);
  const out = {
    id: row.id, ref: row.ref, form_type: row.form_type, status: row.status,
    created_at: row.created_at, updated_at: row.updated_at,
    created_by: creator,
    summary: form ? form.summary(data) : {},
    approval: J(row.approval),
    accounting: J(row.accounting),
  };
  if (full) {
    out.data = data;
    out.attachments = db.prepare('SELECT id, kind, filename, mime, size, created_at FROM attachments WHERE submission_id = ? ORDER BY id').all(row.id)
      .map(a => ({ ...a, url: `api/attachments/${a.id}` }));
    out.events = db.prepare(`SELECT e.action, e.note, e.created_at, u.name AS user_name
                             FROM events e LEFT JOIN users u ON u.id = e.user_id
                             WHERE e.submission_id = ? ORDER BY e.id`).all(row.id);
  }
  return out;
}

function nextRef(form) {
  const year = new Date().getFullYear();
  const like = `${form.prefix}-${year}-%`;
  const last = db.prepare('SELECT ref FROM submissions WHERE ref LIKE ? ORDER BY id DESC LIMIT 1').get(like);
  const n = last ? Number(last.ref.split('-').pop()) + 1 : 1;
  return `${form.prefix}-${year}-${String(n).padStart(4, '0')}`;
}

// ---------- uploads ----------
const ALLOWED_MIME = /^(image\/(png|jpe?g|webp|gif|bmp|tiff|heic|heif)|application\/pdf)$/;
const upload = multer({
  storage: multer.diskStorage({
    destination: UPLOAD_DIR,
    filename: (_req, file, cb) => cb(null, crypto.randomBytes(16).toString('hex') + path.extname(file.originalname).toLowerCase().replace(/[^.a-z0-9]/g, '')),
  }),
  limits: { fileSize: 20 * 1024 * 1024, files: 11 },
  fileFilter: (_req, file, cb) => cb(null, ALLOWED_MIME.test(file.mimetype)),
});
const uploadFields = upload.fields([{ name: 'invoice', maxCount: 1 }, { name: 'supporting', maxCount: 10 }]);

function saveFiles(req, submissionId) {
  const files = req.files || {};
  const ins = db.prepare(`INSERT INTO attachments (submission_id, kind, filename, mime, size, stored_name, uploaded_by)
                          VALUES (?, ?, ?, ?, ?, ?, ?)`);
  for (const kind of ['invoice', 'supporting']) {
    for (const f of files[kind] || []) {
      ins.run(submissionId, kind, f.originalname.slice(0, 200), f.mimetype, f.size, f.filename, req.user.id);
    }
  }
}

function cleanupFiles(req) {
  for (const list of Object.values(req.files || {})) for (const f of list) fs.rm(f.path, { force: true }, () => {});
}

function parseFormData(req, res) {
  let raw;
  try { raw = JSON.parse(req.body.data || '{}'); } catch { bad(res, 'invalid_json'); return null; }
  return raw;
}

// ---------- auth routes ----------
const loginAttempts = new Map();
app.post('/api/login', (req, res) => {
  const key = req.ip;
  const a = loginAttempts.get(key) || { n: 0, t: Date.now() };
  if (Date.now() - a.t > 15 * 60e3) { a.n = 0; a.t = Date.now(); }
  if (a.n >= 20) return res.status(429).json({ error: 'too_many_attempts' });
  const { username, password } = req.body || {};
  const u = db.prepare('SELECT * FROM users WHERE username = ? AND active = 1').get(String(username || ''));
  if (!u || !auth.verifyPassword(String(password || ''), u.password_hash)) {
    a.n++; loginAttempts.set(key, a);
    return res.status(401).json({ error: 'invalid_credentials' });
  }
  loginAttempts.delete(key);
  const s = auth.createSession(u.id);
  res.setHeader('Set-Cookie', `${auth.COOKIE}=${s.token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${auth.SESSION_DAYS * 86400}${process.env.COOKIE_SECURE === '1' ? '; Secure' : ''}`);
  res.json({ user: auth.publicUser(u) });
});

app.post('/api/logout', (req, res) => {
  if (req.sessionToken) db.prepare('DELETE FROM sessions WHERE token = ?').run(req.sessionToken);
  res.setHeader('Set-Cookie', `${auth.COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
  res.json({ ok: true });
});

app.get('/api/me', auth.requireAuth, (req, res) => res.json({ user: req.user }));

app.post('/api/me/password', auth.requireAuth, (req, res) => {
  const { current, next: nextPw } = req.body || {};
  const u = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
  if (!auth.verifyPassword(String(current || ''), u.password_hash)) return bad(res, 'invalid_credentials');
  if (String(nextPw || '').length < 8) return bad(res, 'password_too_short');
  db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(auth.hashPassword(nextPw), u.id);
  res.json({ ok: true });
});

// ---------- users ----------
const manageTeam = (req, res, next) => {
  if (!req.user) return res.status(401).json({ error: 'not_authenticated' });
  if (!rules.canManageTeam(req.user)) return res.status(403).json({ error: 'forbidden' });
  next();
};
app.get('/api/users', manageTeam, (_req, res) => {
  res.json({ users: db.prepare('SELECT * FROM users ORDER BY name').all().map(auth.publicUser) });
});

const cleanRoles = roles => (Array.isArray(roles) ? roles.filter(x => rules.ROLES.includes(x)) : null);
const denied = (res, error) => res.status(403).json({ error });
app.post('/api/users', manageTeam, (req, res) => {
  const { username, name, password, roles } = req.body || {};
  const r = cleanRoles(roles) || [];
  if (!username || !name || String(password || '').length < 8 || !r.length) return bad(res, 'invalid_user');
  const why = rules.userChangeError(req.user, null, { roles: r });
  if (why) return denied(res, why);
  try {
    const info = db.prepare('INSERT INTO users (username, name, password_hash, roles) VALUES (?, ?, ?, ?)')
      .run(String(username).trim(), String(name).trim(), auth.hashPassword(password), r.join(','));
    res.json({ user: auth.publicUser(db.prepare('SELECT * FROM users WHERE id = ?').get(info.lastInsertRowid)) });
  } catch (e) {
    if (/UNIQUE/.test(e.message)) return bad(res, 'username_taken');
    throw e;
  }
});

app.patch('/api/users/:id', manageTeam, (req, res) => {
  const u = db.prepare('SELECT * FROM users WHERE id = ?').get(Number(req.params.id));
  if (!u) return res.status(404).json({ error: 'not_found' });
  const { name, username, roles, active, password } = req.body || {};
  const login = username === undefined ? null : String(username).trim();
  if (login === '' || (name !== undefined && !String(name).trim())) return bad(res, 'invalid_user');
  const r = cleanRoles(roles);
  if (r && !r.length) return bad(res, 'invalid_user');
  if (password && String(password).length < 8) return bad(res, 'password_too_short');
  const why = rules.userChangeError(req.user, auth.publicUser(u), { roles: r, active });
  if (why) return why === 'cannot_demote_self' ? bad(res, why) : denied(res, why);
  if (login) {
    try { db.prepare('UPDATE users SET username = ? WHERE id = ?').run(login, u.id); }
    catch (e) { if (/UNIQUE/.test(e.message)) return bad(res, 'username_taken'); throw e; }
  }
  if (name) db.prepare('UPDATE users SET name = ? WHERE id = ?').run(String(name).trim(), u.id);
  if (r) db.prepare('UPDATE users SET roles = ? WHERE id = ?').run(r.join(','), u.id);
  if (typeof active === 'boolean') {
    db.prepare('UPDATE users SET active = ? WHERE id = ?').run(active ? 1 : 0, u.id);
    if (!active) db.prepare('DELETE FROM sessions WHERE user_id = ?').run(u.id);
  }
  if (password) {
    db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(auth.hashPassword(password), u.id);
    if (u.id !== req.user.id) db.prepare('DELETE FROM sessions WHERE user_id = ?').run(u.id);
  }
  res.json({ user: auth.publicUser(db.prepare('SELECT * FROM users WHERE id = ?').get(u.id)) });
});

// ---------- submissions ----------
app.get('/api/forms', auth.requireAuth, (_req, res) => {
  res.json({ forms: Object.values(FORMS).map(f => ({ type: f.type, title: f.title, prefix: f.prefix })) });
});

app.get('/api/submissions', auth.requireAuth, (req, res) => {
  const { type, status, scope } = req.query;
  const where = [], args = [];
  if (type) { where.push('form_type = ?'); args.push(String(type)); }
  if (status) {
    const list = String(status).split(',').filter(s => STATUSES.includes(s));
    if (list.length) { where.push(`status IN (${list.map(() => '?').join(',')})`); args.push(...list); }
  }
  const u = req.user;
  if (scope === 'mine' || !(u.roles.includes('admin') || u.roles.includes('accountant'))) {
    where.push('created_by = ?'); args.push(u.id);
  } else if (!u.roles.includes('admin')) {
    where.push(`(status IN ('approved','processed') OR created_by = ?)`); args.push(u.id);
  }
  const sql = `SELECT * FROM submissions ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY updated_at DESC LIMIT 500`;
  res.json({ submissions: db.prepare(sql).all(...args).map(r => rowToSubmission(r)) });
});

app.get('/api/stats', auth.requireAuth, (req, res) => {
  const u = req.user;
  const counts = {};
  for (const s of STATUSES) counts[s] = 0;
  let rows;
  if (u.roles.includes('admin')) rows = db.prepare('SELECT status, COUNT(*) n FROM submissions GROUP BY status').all();
  else if (u.roles.includes('accountant')) rows = db.prepare(`SELECT status, COUNT(*) n FROM submissions WHERE status IN ('approved','processed') OR created_by = ? GROUP BY status`).all(u.id);
  else rows = db.prepare('SELECT status, COUNT(*) n FROM submissions WHERE created_by = ? GROUP BY status').all(u.id);
  for (const r of rows) counts[r.status] = r.n;
  const mine = {};
  for (const r of db.prepare('SELECT status, COUNT(*) n FROM submissions WHERE created_by = ? GROUP BY status').all(u.id)) mine[r.status] = r.n;
  res.json({ counts, mine });
});

app.get('/api/submissions/:id', auth.requireAuth, (req, res) => {
  const row = db.prepare('SELECT * FROM submissions WHERE id = ?').get(Number(req.params.id));
  if (!row || !canView(req.user, row)) return res.status(404).json({ error: 'not_found' });
  res.json({ submission: rowToSubmission(row, { full: true }) });
});

app.post('/api/submissions', portal.requireModule('refunds'), uploadFields, (req, res) => {
  const form = getForm(String(req.body.form_type || ''));
  if (!form) { cleanupFiles(req); return bad(res, 'unknown_form'); }
  const raw = parseFormData(req, res); if (!raw) return cleanupFiles(req);
  const data = form.sanitize(raw);
  const errors = form.validate(data);
  if (errors.length) { cleanupFiles(req); return bad(res, 'validation', { errors }); }
  const ref = nextRef(form);
  const info = db.prepare(`INSERT INTO submissions (ref, form_type, status, data, created_by, created_at, updated_at)
                           VALUES (?, ?, 'pending_approval', ?, ?, ?, ?)`).run(ref, form.type, JSON.stringify(data), req.user.id, now(), now());
  const id = Number(info.lastInsertRowid);
  saveFiles(req, id);
  logEvent(id, req.user.id, 'submitted');
  res.json({ submission: rowToSubmission(db.prepare('SELECT * FROM submissions WHERE id = ?').get(id), { full: true }) });
});

// Submitter corrects a request that an admin returned for more information.
app.put('/api/submissions/:id', auth.requireAuth, uploadFields, (req, res) => {
  const row = db.prepare('SELECT * FROM submissions WHERE id = ?').get(Number(req.params.id));
  if (!row || row.created_by !== req.user.id) { cleanupFiles(req); return res.status(404).json({ error: 'not_found' }); }
  if (row.status !== 'needs_info') { cleanupFiles(req); return res.status(409).json({ error: 'not_editable' }); }
  const form = getForm(row.form_type);
  const raw = parseFormData(req, res); if (!raw) return cleanupFiles(req);
  const data = form.sanitize(raw);
  const errors = form.validate(data);
  if (errors.length) { cleanupFiles(req); return bad(res, 'validation', { errors }); }
  db.prepare(`UPDATE submissions SET data = ?, status = 'pending_approval', updated_at = ? WHERE id = ?`).run(JSON.stringify(data), now(), row.id);
  saveFiles(req, row.id);
  logEvent(row.id, req.user.id, 'resubmitted', String(req.body.note || '').slice(0, 1000) || null);
  res.json({ submission: rowToSubmission(db.prepare('SELECT * FROM submissions WHERE id = ?').get(row.id), { full: true }) });
});

// Admin / CEO decision.
require('./payments')(app, upload);

app.post('/api/submissions/:id/decision', auth.requireRole('admin'), (req, res) => {
  const row = db.prepare('SELECT * FROM submissions WHERE id = ?').get(Number(req.params.id));
  if (!row) return res.status(404).json({ error: 'not_found' });
  if (row.status !== 'pending_approval') return res.status(409).json({ error: 'not_pending' });
  const data = J(row.data);
  const { action, note, approved_amount, approver_name, signature } = req.body || {};
  const cleanNote = String(note || '').trim().slice(0, 2000);
  let status;
  const approval = { action, note: cleanNote, by: req.user.name, by_id: req.user.id, at: now() };
  if (action === 'approve') {
    const amt = Math.round(Number(approved_amount) * 100) / 100;
    if (!(amt > 0) || (data.amount_paid != null && amt > data.amount_paid)) return bad(res, 'validation', { errors: [{ field: 'approved_amount', code: 'amount' }] });
    if (typeof signature !== 'string' || !/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(signature) || signature.length > 400_000) {
      return bad(res, 'validation', { errors: [{ field: 'signature', code: 'required' }] });
    }
    Object.assign(approval, { approved_amount: amt, approver_name: String(approver_name || req.user.name).slice(0, 200), signature });
    status = 'approved';
  } else if (action === 'reject' || action === 'return') {
    if (!cleanNote) return bad(res, 'validation', { errors: [{ field: 'note', code: 'required' }] });
    status = action === 'reject' ? 'rejected' : 'needs_info';
  } else return bad(res, 'invalid_action');
  db.prepare('UPDATE submissions SET status = ?, approval = ?, updated_at = ? WHERE id = ?').run(status, JSON.stringify(approval), now(), row.id);
  logEvent(row.id, req.user.id, action === 'approve' ? 'approved' : action === 'reject' ? 'rejected' : 'returned', cleanNote || null);
  res.json({ submission: rowToSubmission(db.prepare('SELECT * FROM submissions WHERE id = ?').get(row.id), { full: true }) });
});

// Accounting records how the approved refund was paid out.
app.post('/api/submissions/:id/accounting', auth.requireRole('accountant', 'admin'), (req, res) => {
  const row = db.prepare('SELECT * FROM submissions WHERE id = ?').get(Number(req.params.id));
  if (!row) return res.status(404).json({ error: 'not_found' });
  if (row.status !== 'approved') return res.status(409).json({ error: 'not_approved' });
  const b = req.body || {};
  const s = (v, m = 200) => String(v ?? '').trim().slice(0, m);
  const acc = {
    doc_no_1c: s(b.doc_no_1c, 60),
    payment_ref: s(b.payment_ref, 120),
    refund_date: s(b.refund_date, 10),
    amount_refunded: Math.round(Number(b.amount_refunded) * 100) / 100,
    method_used: s(b.method_used, 60),
    note: s(b.note, 2000),
    by: req.user.name, by_id: req.user.id, at: now(),
  };
  const approval = J(row.approval) || {};
  const errors = [];
  if (!acc.doc_no_1c) errors.push({ field: 'doc_no_1c', code: 'required' });
  if (!/^\d{4}-\d{2}-\d{2}$/.test(acc.refund_date)) errors.push({ field: 'refund_date', code: 'date' });
  if (!(acc.amount_refunded > 0)) errors.push({ field: 'amount_refunded', code: 'amount' });
  else if (approval.approved_amount && acc.amount_refunded > approval.approved_amount) errors.push({ field: 'amount_refunded', code: 'exceeds_approved' });
  if (!acc.method_used) errors.push({ field: 'method_used', code: 'required' });
  if (errors.length) return bad(res, 'validation', { errors });
  db.prepare(`UPDATE submissions SET status = 'processed', accounting = ?, updated_at = ? WHERE id = ?`).run(JSON.stringify(acc), now(), row.id);
  logEvent(row.id, req.user.id, 'processed', acc.note || null);
  res.json({ submission: rowToSubmission(db.prepare('SELECT * FROM submissions WHERE id = ?').get(row.id), { full: true }) });
});

app.post('/api/submissions/:id/comment', auth.requireAuth, (req, res) => {
  const row = db.prepare('SELECT * FROM submissions WHERE id = ?').get(Number(req.params.id));
  if (!row || !canView(req.user, row)) return res.status(404).json({ error: 'not_found' });
  const note = String((req.body || {}).note || '').trim().slice(0, 2000);
  if (!note) return bad(res, 'validation', { errors: [{ field: 'note', code: 'required' }] });
  logEvent(row.id, req.user.id, 'comment', note);
  db.prepare('UPDATE submissions SET updated_at = ? WHERE id = ?').run(now(), row.id);
  res.json({ ok: true });
});

app.get('/api/attachments/:id', auth.requireAuth, (req, res) => {
  const a = db.prepare('SELECT * FROM attachments WHERE id = ?').get(Number(req.params.id));
  if (!a) return res.status(404).end();
  const row = db.prepare('SELECT * FROM submissions WHERE id = ?').get(a.submission_id);
  if (!canView(req.user, row)) return res.status(404).end();
  res.setHeader('Content-Type', a.mime);
  res.setHeader('Content-Disposition', `${req.query.download ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(a.filename)}`);
  res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox");
  res.sendFile(path.join(UPLOAD_DIR, a.stored_name));
});

// ---------- static ----------
const mjs = { setHeaders: (res, p) => { if (p.endsWith('.mjs')) res.setHeader('Content-Type', 'text/javascript'); } };
app.use('/vendor/tesseract', express.static(path.join(NM, 'tesseract.js', 'dist')));
app.use('/vendor/tesseract-core', express.static(path.join(NM, 'tesseract.js-core')));
app.use('/vendor/lang', express.static(path.join(NM, '@tesseract.js-data', 'eng', '4.0.0_best_int')));
app.use('/vendor/lang', express.static(path.join(NM, '@tesseract.js-data', 'rus', '4.0.0_best_int')));
app.use('/vendor/pdfjs', express.static(path.join(NM, 'pdfjs-dist', 'build'), mjs));
app.use(express.static(path.join(ROOT, 'public'), { extensions: ['html'], ...mjs }));

app.use('/api', (_req, res) => res.status(404).json({ error: 'not_found' }));
// eslint-disable-next-line no-unused-vars
app.use((err, _req, res, _next) => {
  if (err instanceof multer.MulterError) return bad(res, 'upload_' + err.code.toLowerCase());
  console.error(err);
  res.status(500).json({ error: 'server_error' });
});

// ---------- first run: seed accounts ----------
// On a live server only the owner account is created, with a password you choose.
// The well-known starter accounts exist for local testing only.
if (db.prepare('SELECT COUNT(*) n FROM users').get().n === 0) {
  const live = process.env.NODE_ENV === 'production';
  if (live && String(process.env.UP_ADMIN_PASSWORD || '').length < 10) {
    console.error('Set UP_ADMIN_PASSWORD (10+ characters) before the first start.');
    process.exit(1);
  }
  const owner = [process.env.UP_ADMIN_USERNAME || 'admin', 'CEO / Admin', 'admin', process.env.UP_ADMIN_PASSWORD || 'UnitedPorte!admin'];
  const seed = live ? [owner] : [owner,
    ['accounting', 'Accounting', 'accountant', process.env.UP_ACCOUNTING_PASSWORD || 'UnitedPorte!acct'],
    ['staff', 'Sales Staff', 'staff', process.env.UP_STAFF_PASSWORD || 'UnitedPorte!staff'],
  ];
  const ins = db.prepare('INSERT INTO users (username, name, password_hash, roles, owner) VALUES (?, ?, ?, ?, ?)');
  seed.forEach(([u, n, r, p], i) => ins.run(u, n, auth.hashPassword(p), r, i === 0 ? 1 : 0));
  console.log(`\nFirst run: created ${seed.map(x => x[0]).join(', ')}.` + (live ? '' : ' Starter passwords are in the README.'));
}

if (require.main === module) {
  app.listen(PORT, () => console.log(`\nEmployee Portal running at http://localhost:${PORT}\n`));
}
module.exports = app;
