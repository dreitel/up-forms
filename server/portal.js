'use strict';
// Portal routes: what each person can open, saved training progress, the
// gradebook, and the permission settings.
const path = require('path');
const fs = require('fs');
const express = require('express');
const { db } = require('./db');
const auth = require('./auth');
const rules = require('../public/js/portal/rules.mjs');

const CONTENT = path.join(__dirname, '..', 'portal-content');
const catalog = JSON.parse(fs.readFileSync(path.join(CONTENT, 'catalog.json'), 'utf8'));

const getSetting = (key, fallback) => {
  const r = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return r ? JSON.parse(r.value) : fallback;
};
const setSetting = (key, value) => db.prepare(
  'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, JSON.stringify(value));

const canUse = (user, id) => rules.canUse(user, id, getSetting('access', {}));
const requireModule = id => (req, res, next) => {
  if (!req.user) return res.status(401).json({ error: 'not_authenticated' });
  if (!canUse(req.user, id)) return res.status(403).json({ error: 'forbidden' });
  next();
};
const requireCheck = check => (req, res, next) => {
  if (!req.user) return res.status(401).json({ error: 'not_authenticated' });
  if (!check(req.user)) return res.status(403).json({ error: 'forbidden' });
  next();
};

const router = express.Router();

router.get('/api/portal/me', auth.requireAuth, (req, res) => {
  const u = req.user;
  res.json({
    modules: rules.MODULES.filter(m => canUse(u, m.id)).map(m => m.id),
    links: rules.linksFor(u, getSetting('links', [])),
    admin: rules.isAdmin(u), report: rules.canReport(u),
  });
});

router.get('/api/portal/catalog', auth.requireAuth, (req, res) => {
  res.json({ academy: canUse(req.user, 'academy') ? catalog.academy : [], decks: canUse(req.user, 'decks') ? catalog.decks : [] });
});

const appGuard = (req, res, next) => (rules.APPS.includes(req.params.app)
  ? requireModule(req.params.app)(req, res, next) : res.status(404).json({ error: 'not_found' }));

router.get('/api/portal/state/:app', appGuard, (req, res) => {
  const r = db.prepare('SELECT data FROM portal_state WHERE user_id = ? AND app = ?').get(req.user.id, req.params.app);
  res.json({ data: r ? JSON.parse(r.data) : null });
});

router.put('/api/portal/state/:app', appGuard, (req, res) => {
  const app = req.params.app, data = req.body?.data;
  if (data === null || typeof data !== 'object') return res.status(400).json({ error: 'validation' });
  db.prepare(`INSERT INTO portal_state (user_id, app, data, updated_at) VALUES (?, ?, ?, ?)
              ON CONFLICT(user_id, app) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at`)
    .run(req.user.id, app, JSON.stringify(data), new Date().toISOString());
  const add = db.prepare(`INSERT OR IGNORE INTO results (user_id, source, item_id, item, pct, passed, detail, taken_at)
                          VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
  for (const r of rules.deriveResults(app, data, catalog)) {
    add.run(req.user.id, app, r.item_id, r.item, r.pct, r.passed ? 1 : 0, JSON.stringify(r.detail), r.taken_at);
  }
  res.json({ ok: true });
});

router.get('/api/portal/report', requireCheck(rules.canReport), (_req, res) => {
  const users = db.prepare('SELECT * FROM users ORDER BY name').all().map(u => ({ ...auth.publicUser(u), last_seen: u.last_seen }));
  const results = db.prepare('SELECT user_id, source, item_id, item, pct, passed, detail, taken_at FROM results ORDER BY id').all()
    .map(r => ({ ...r, passed: !!r.passed, detail: JSON.parse(r.detail) }));
  const decks = {};
  for (const r of db.prepare(`SELECT user_id, data FROM portal_state WHERE app = 'decks'`).all()) {
    decks[r.user_id] = Object.keys(JSON.parse(r.data).done || {}).filter(id => catalog.decks.some(d => d.id === id));
  }
  const refunds = db.prepare('SELECT ref, status, data, created_by, created_at FROM submissions ORDER BY id DESC').all().map(s => {
    const d = JSON.parse(s.data);
    return { ref: s.ref, status: s.status, user_id: s.created_by, created_at: s.created_at, customer_name: d.customer_name, invoice_no: d.invoice_no, refund_amount: d.refund_amount };
  });
  res.json({ users, results, decks, refunds, totals: { academy: catalog.academy.filter(i => /^m\d/.test(i.id)).length, decks: catalog.decks.length } });
});

router.get('/api/portal/settings', requireCheck(rules.isAdmin), (_req, res) => {
  res.json({ access: rules.accessMap(getSetting('access', {})), links: getSetting('links', []) });
});
router.put('/api/portal/settings', requireCheck(rules.isAdmin), (req, res) => {
  if (req.body?.access) setSetting('access', rules.cleanAccess(req.body.access));
  if (req.body?.links) setSetting('links', rules.cleanLinks(req.body.links));
  res.json({ access: rules.accessMap(getSetting('access', {})), links: getSetting('links', []) });
});

// The training apps live outside public/, so they are only sent to signed-in people with access.
for (const id of ['academy', 'sandbox']) {
  router.get(`/app/${id}.html`, requireModule(id), (_req, res) => res.sendFile(path.join(CONTENT, `${id}.html`)));
}

module.exports = { router, requireModule };
