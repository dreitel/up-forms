// Portal permissions and result tracking. Used by BOTH the Node server and the
// browser demo, so the two can never disagree about who may do what.
// 'staff' is shown as Sales (the id is kept so existing accounts carry over).
export const ROLES = ['staff', 'service', 'moderator', 'accountant', 'admin'];
// Ordinary employee roles: what a moderator may create and look after.
const PLAIN = ['staff', 'service'];
const ALL_TOOLS = ['staff', 'service', 'moderator'];

// The tools inside the portal. To add one: add a row here, its page in public/,
// and a nav string (nav_<id>) in i18n.js. Admins then choose who sees it in Settings.
export const MODULES = [
  { id: 'academy', href: 'academy', icon: '🎓', roles: ALL_TOOLS },
  { id: 'sandbox', href: 'sandbox', icon: '🧾', roles: ALL_TOOLS },
  { id: 'decks', href: 'decks', icon: '📊', roles: ALL_TOOLS },
  { id: 'refunds', href: 'refunds', icon: '💵', roles: ALL_TOOLS },
  { id: 'payments', href: 'payments', icon: '💳', roles: ALL_TOOLS },
];

const has = (u, ...r) => r.some(x => u.roles.includes(x));
export const isAdmin = u => !!u.owner || has(u, 'admin');
export const canReport = u => isAdmin(u) || has(u, 'moderator');
export const canManageTeam = canReport;
export const canAccount = u => isAdmin(u) || has(u, 'accountant');

/** Check a showroom payment. Cash is never counted: we keep what the person says they took and gave back. */
export function cleanPayment(raw = {}) {
  const money = v => Math.round(Number(v) * 100) / 100;
  const s = (v, n) => String(v ?? '').trim().slice(0, n);
  const p = { method: raw.method === 'cash' ? 'cash' : 'card', invoice_no: s(raw.invoice_no, 40), amount: money(raw.amount), change_given: null, ref: '', note: s(raw.note, 300) };
  if (p.method === 'cash') p.change_given = money(raw.change_given ?? NaN);
  else p.ref = s(raw.ref, 40);
  const ok = p.invoice_no && p.amount > 0 && p.amount < 1e7 && (p.method === 'card' || (p.change_given >= 0 && p.change_given < 1e7));
  return ok ? p : null;
}

export function accessMap(saved = {}) {
  return Object.fromEntries(MODULES.map(m => [m.id, Array.isArray(saved[m.id]) ? saved[m.id] : m.roles]));
}
export const canUse = (u, moduleId, saved) => isAdmin(u) || (accessMap(saved)[moduleId] || []).some(r => u.roles.includes(r));

export function cleanAccess(raw = {}) {
  return Object.fromEntries(MODULES.map(m => [m.id, ROLES.filter(r => r !== 'admin' && (raw[m.id] || []).includes(r))]));
}
export function cleanLinks(raw) {
  return (Array.isArray(raw) ? raw : []).slice(0, 40).map((l, i) => ({
    id: String(l.id || `l${Date.now()}${i}`).slice(0, 40),
    title: String(l.title || '').trim().slice(0, 80),
    desc: String(l.desc || '').trim().slice(0, 200),
    url: String(l.url || '').trim().slice(0, 500),
    roles: ROLES.filter(r => (l.roles || []).includes(r)),
  })).filter(l => l.title && /^https:\/\//i.test(l.url));
}
export const linksFor = (u, links = []) => links.filter(l => isAdmin(u) || l.roles.some(r => u.roles.includes(r)));

/**
 * Who may change whom.
 *  - Nobody but the owner can touch the owner.
 *  - Only the owner gives or removes the Admin role.
 *  - Admins manage everyone else, including moderators.
 *  - Moderators add sales and customer service people and reset or disable them; they never change roles.
 * Returns an error code, or null when allowed. `target` is null when creating a user.
 */
export function userChangeError(actor, target, change) {
  const roles = change.roles;
  if (target?.owner && !actor.owner) return 'owner_protected';
  if (target && target.id === actor.id) {
    if (change.active === false) return 'cannot_demote_self';
    if (roles && !actor.owner && ['admin', 'moderator'].some(r => actor.roles.includes(r) !== roles.includes(r))) return 'cannot_demote_self';
  }
  if (!actor.owner) {
    const had = !!target?.roles.includes('admin');
    if (roles && roles.includes('admin') !== had) return 'owner_only';
    if (had && target.id !== actor.id) return 'owner_only';
  }
  if (!isAdmin(actor)) {
    if (target) {
      if (roles) return 'forbidden';
      if (target.id !== actor.id && target.roles.some(r => !PLAIN.includes(r))) return 'forbidden';
    } else if (!roles?.length || roles.some(r => !PLAIN.includes(r))) return 'forbidden';
  }
  return null;
}

// ---------- results ----------
export const APPS = ['academy', 'sandbox', 'decks'];
const MAIN_KEY = { academy: 'upa-v2', sandbox: 'sbx-hist', decks: 'decks' };
export const stateKey = app => MAIN_KEY[app];
const pct = v => Math.max(0, Math.min(100, Math.round(Number(v) || 0)));
const txt = (v, n = 200) => String(v ?? '').slice(0, n);

/** Turn an app's saved state into gradebook rows. Rows are only ever added, never removed. */
export function deriveResults(app, value, catalog) {
  if (app === 'academy') {
    const names = Object.fromEntries(catalog.academy.map(i => [i.id, i.title]));
    return Object.entries(value?.results || {}).filter(([id, r]) => names[id] && r && typeof r === 'object').map(([id, r]) => ({
      item_id: id, item: names[id], pct: pct(r.pct), passed: !!r.pass, taken_at: txt(r.date, 40),
      detail: { score: Number(r.score) || 0, total: Number(r.total) || 0, grade: txt(r.grade, 4), attempt: Number(r.attempt) || 1,
        missed: (Array.isArray(r.missed) ? r.missed : []).slice(0, 60).map(m => txt(m)) },
    }));
  }
  if (app === 'sandbox') {
    return (Array.isArray(value) ? value : []).slice(0, 50).filter(r => r && /^h\d+$/.test(r.id)).map(r => ({
      item_id: r.id, item: `${txt(r.mkt, 60)} order ${txt(r.no, 30)}`, pct: pct(r.score), passed: pct(r.score) >= 80,
      taken_at: new Date(Number(r.id.slice(1))).toISOString(),
      detail: { level: txt(r.level, 20), missed: (Array.isArray(r.it) ? r.it : []).filter(x => x && !x.ok).slice(0, 40).map(x => `${txt(x.label, 80)}: ${txt(x.msg)}`) },
    }));
  }
  return [];
}
