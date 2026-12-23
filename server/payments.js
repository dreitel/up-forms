'use strict';
// Showroom payments: staff record them, accounting tracks them.
const path = require('path');
const fs = require('fs');
const { db, UPLOAD_DIR } = require('./db');
const auth = require('./auth');
const portal = require('./portal');
const rules = require('../public/js/portal/rules.mjs');

const SELECT = 'SELECT p.*, u.name AS user_name FROM payments p JOIN users u ON u.id = p.user_id';
const out = ({ stored_name, mime, recorded_by, ...p }) => ({ ...p, photo_url: stored_name ? `api/payments/${p.id}/photo` : null });
const get = id => db.prepare(`${SELECT} WHERE p.id = ?`).get(Number(id));
const mayRead = (user, row) => row && (row.user_id === user.id || rules.canAccount(user));

module.exports = (app, upload) => {
  app.post('/api/payments', portal.requireModule('payments'), upload.single('photo'), (req, res) => {
    const reject = error => { if (req.file) fs.rm(req.file.path, { force: true }, () => {}); res.status(400).json({ error }); };
    let raw;
    try { raw = JSON.parse(req.body.data || '{}'); } catch { return reject('invalid_json'); }
    const p = rules.cleanPayment(raw);
    if (!p) return reject('validation');
    if (p.method === 'card' && !req.file?.mimetype.startsWith('image/')) return reject('validation');
    if (p.method === 'cash' && req.file) fs.rm(req.file.path, { force: true }, () => {});
    const file = p.method === 'card' ? req.file : null;
    const info = db.prepare(`INSERT INTO payments (user_id, method, invoice_no, amount, change_given, ref, note, stored_name, mime, created_at)
                             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(req.user.id, p.method, p.invoice_no, p.amount, p.change_given, p.ref, p.note, file?.filename ?? null, file?.mimetype ?? null, new Date().toISOString());
    res.json({ payment: out(get(info.lastInsertRowid)) });
  });

  app.get('/api/payments', auth.requireAuth, (req, res) => {
    const all = req.query.scope === 'all';
    if (all && !rules.canAccount(req.user)) return res.status(403).json({ error: 'forbidden' });
    const rows = all ? db.prepare(`${SELECT} ORDER BY p.id DESC LIMIT 2000`).all()
      : db.prepare(`${SELECT} WHERE p.user_id = ? ORDER BY p.id DESC LIMIT 100`).all(req.user.id);
    res.json({ payments: rows.map(out) });
  });

  app.post('/api/payments/:id/shared', auth.requireAuth, (req, res) => {
    const row = get(req.params.id);
    if (!row || row.user_id !== req.user.id) return res.status(404).json({ error: 'not_found' });
    db.prepare('UPDATE payments SET shared_at = ? WHERE id = ?').run(new Date().toISOString(), row.id);
    res.json({ ok: true });
  });

  app.post('/api/payments/:id/recorded', auth.requireRole('accountant', 'admin'), (req, res) => {
    const row = get(req.params.id);
    if (!row) return res.status(404).json({ error: 'not_found' });
    const on = req.body?.recorded === true;
    db.prepare('UPDATE payments SET recorded_at = ?, recorded_by = ? WHERE id = ?').run(on ? new Date().toISOString() : null, on ? req.user.id : null, row.id);
    res.json({ ok: true });
  });

  app.get('/api/payments/:id/photo', auth.requireAuth, (req, res) => {
    const row = get(req.params.id);
    if (!mayRead(req.user, row) || !row.stored_name) return res.status(404).end();
    res.setHeader('Content-Type', row.mime);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.sendFile(path.join(UPLOAD_DIR, row.stored_name));
  });
};
