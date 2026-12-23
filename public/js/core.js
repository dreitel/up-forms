// Shared runtime for every UP Forms page: language, API, top bar, helpers.
import { DICT } from './i18n.js';

// ---------- language ----------
const LANG_KEY = 'up_lang';
let current = localStorage.getItem(LANG_KEY) === 'ru' ? 'ru' : 'en';
const listeners = new Set();

export const lang = () => current;
export function t(key, vars = {}) {
  const s = DICT[current][key] ?? DICT.en[key] ?? key;
  return s.replace(/\{(\w+)\}/g, (_, k) => (vars[k] ?? ''));
}
export function applyI18n(root = document) {
  root.querySelectorAll('[data-i18n]').forEach(el => { el.textContent = t(el.dataset.i18n); });
  root.querySelectorAll('[data-i18n-ph]').forEach(el => { el.placeholder = t(el.dataset.i18nPh); });
  root.querySelectorAll('[data-i18n-title]').forEach(el => { el.title = t(el.dataset.i18nTitle); });
  document.documentElement.lang = current;
}
export function setLang(l) {
  current = l === 'ru' ? 'ru' : 'en';
  localStorage.setItem(LANG_KEY, current);
  applyI18n();
  listeners.forEach(fn => fn(current));
}
export const toggleLang = () => setLang(current === 'en' ? 'ru' : 'en');
export const onLang = fn => listeners.add(fn);

// ---------- formatting ----------
export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const money = n => (n == null || n === '' || Number.isNaN(Number(n)) ? t('none')
  : new Intl.NumberFormat(current === 'ru' ? 'ru-RU' : 'en-US', { style: 'currency', currency: 'USD' }).format(Number(n)));
export function fmtDate(v, withTime = false) {
  if (!v) return t('none');
  const d = /^\d{4}-\d{2}-\d{2}$/.test(v) ? new Date(v + 'T12:00:00') : new Date(v.includes('T') || v.endsWith('Z') ? v : v.replace(' ', 'T') + 'Z');
  if (Number.isNaN(d.getTime())) return esc(v);
  const opts = withTime ? { dateStyle: 'medium', timeStyle: 'short' } : { dateStyle: 'medium' };
  return new Intl.DateTimeFormat(current === 'ru' ? 'ru-RU' : 'en-US', opts).format(d);
}
export const today = () => { const d = new Date(); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 10); };
export const statusBadge = s => `<span class="status status-${esc(s)}">${esc(t('status_' + s))}</span>`;

// ---------- API ----------
// The GitHub Pages build adds <meta name="up-static">: there is no server, so API calls are
// answered by js/demo-api.js inside this browser. Otherwise they go to the Node server.
export const STATIC = !!document.querySelector('meta[name="up-static"]');

async function send(path, { method, body, form }) {
  if (STATIC) return (await import('./demo-api.js')).demoApi(path, { method, body, form });
  const opts = { method, headers: {}, credentials: 'same-origin' };
  if (form) opts.body = form;
  else if (body !== undefined) { opts.headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(body); }
  const res = await fetch(new URL(path.replace(/^\//, ''), document.baseURI), opts);
  return { status: res.status, data: await res.json().catch(() => ({})) };
}

export async function api(path, { method = 'GET', body, form } = {}) {
  const { status, data } = await send(path, { method, body, form });
  if (status === 401 && !path.startsWith('/api/login')) {
    location.href = 'login?next=' + encodeURIComponent(location.pathname + location.search);
    throw new Error('not_authenticated');
  }
  if (status >= 400) { const e = new Error(data.error || 'error'); e.status = status; e.data = data; throw e; }
  return data;
}

export async function resetDemo() {
  await (await import('./demo-api.js')).resetDemo();
  location.href = 'login';
}

// ---------- page shell ----------
// What this person may open, filled in by boot().
export const portal = { modules: [], links: [], admin: false, report: false };
// Academy, sandbox and decks live together under Training.
export const TRAINING = ['academy', 'sandbox', 'decks'];
const NAV = [
  { href: './', id: 'home' },
  { href: 'training', id: 'training', when: () => portal.report || TRAINING.some(m => portal.modules.includes(m)) },
  { href: 'refunds', id: 'refunds', module: 'refunds' },
  { href: 'payments', id: 'payments', module: 'payments' },
  { href: 'accounting', id: 'accounting', role: ['accountant', 'admin'], count: 'approved' },
  { href: 'users', id: 'users' },
];
const TRAINING_NAV = [
  { href: 'training', key: 'p_overview', id: 'training' },
  ...TRAINING.map(m => ({ href: m, key: 'nav_' + m, id: m, module: m })),
  { href: 'report-card', key: 'nav_report_card', id: 'report_card', when: () => portal.report },
];
// The refund workflow has its own row of tabs.
const REFUND_NAV = [
  { href: 'refunds', key: 'nav_requests', id: 'refunds', module: 'refunds' },
  { href: 'forms/refund/new', key: 'nav_new_refund', id: 'new', module: 'refunds' },
  { href: 'admin', key: 'nav_approvals', id: 'admin', role: 'admin', count: 'pending_approval' },
];
const ACCOUNTING_NAV = [
  { href: 'accounting', key: 'nav_refunds', id: 'accounting', role: ['accountant', 'admin'], count: 'approved' },
  { href: 'payments-log', key: 'nav_payments', id: 'payments_log', role: ['accountant', 'admin'] },
];
export const hasRole = (user, r) => (Array.isArray(r) ? r : [r]).some(x => user.roles.includes(x));

export async function boot({ active, roles, module, report } = {}) {
  applyI18n();
  const { user } = await api('/api/me');
  Object.assign(portal, await api('/api/portal/me'));
  if ((roles && !hasRole(user, roles)) || (module && !portal.modules.includes(module)) || (report && !portal.report)) {
    location.replace('./'); await new Promise(() => {});   // leaving the page
  }
  renderTopbar(user, active);
  refreshCounts(user);
  return user;
}

function renderTopbar(user, active) {
  const section = active === 'payments_log' ? 'accounting' : ['new', 'admin'].includes(active) ? 'refunds' : TRAINING.includes(active) || active === 'report_card' ? 'training' : active;
  const bar = document.createElement('header');
  bar.className = 'topbar';
  bar.innerHTML = `
    <div class="topbar-inner">
      <a class="brand" href="./"><img src="img/logo-mark.svg" alt=""><span class="wordmark"><b>United</b> Porte</span>
        <span class="brand-sub" data-i18n="app_name"></span></a>
      <nav class="nav">${NAV.filter(n => (!n.module || portal.modules.includes(n.module)) && (!n.when || n.when()) && (!n.role || hasRole(user, n.role))).map(n =>
        `<a href="${n.href}" class="${n.id === section ? 'active' : ''}" data-count="${n.count || ''}"><span data-i18n="nav_${n.id}"></span></a>`).join('')}</nav>
      <span class="spacer"></span>
      <div class="user-box">
        <button class="lang-btn" id="langBtn" type="button" data-i18n-title="lang_switch_title"><span aria-hidden="true">🌐</span><span data-i18n="lang_switch"></span></button>
        <span><b>${esc(user.name)}</b><br><span class="muted small">${(user.owner ? ['owner', ...user.roles] : user.roles).map(r => `<span data-i18n="role_${r}"></span>`).join(', ')}</span></span>
        <button class="btn btn-sm" id="logoutBtn" type="button" data-i18n="logout"></button>
      </div>
    </div>`;
  document.body.prepend(bar);
  let after = bar;
  const tabs = { refunds: REFUND_NAV, training: TRAINING_NAV, accounting: ACCOUNTING_NAV }[section];
  if (tabs) {
    const sub = document.createElement('nav');
    sub.className = 'subnav nav no-print';
    sub.innerHTML = tabs.filter(n => (!n.when || n.when()) && (!n.role || hasRole(user, n.role)) && (!n.module || portal.modules.includes(n.module))).map(n =>
      `<a href="${n.href}" class="${n.id === active ? 'active' : ''}" data-count="${n.count || ''}"><span data-i18n="${n.key}"></span></a>`).join('');
    bar.after(sub);
    applyI18n(sub);
    after = sub;
  }
  if (STATIC) {
    const demo = document.createElement('div');
    demo.className = 'demo-bar no-print';
    demo.innerHTML = `<span>🧪 <b data-i18n="demo_title"></b> <span data-i18n="demo_banner"></span></span>
      <button type="button" class="btn btn-sm" id="demoReset" data-i18n="demo_reset"></button>`;
    after.after(demo);
    applyI18n(demo);
    demo.querySelector('#demoReset').onclick = async () => {
      if (await modal({ title: esc(t('demo_reset')), body: `<p>${esc(t('demo_reset_confirm'))}</p>`,
        actions: [{ label: t('cancel'), value: false }, { label: t('demo_reset'), cls: 'btn-bad', value: true }] })) resetDemo();
    };
  }
  applyI18n(bar);
  bar.querySelector('#langBtn').onclick = toggleLang;
  bar.querySelector('#logoutBtn').onclick = async () => { await api('/api/logout', { method: 'POST' }); location.href = 'login'; };
}

export async function refreshCounts() {
  try {
    const { counts } = await api('/api/stats');
    document.querySelectorAll('.nav a[data-count]').forEach(a => {
      const k = a.dataset.count; if (!k) return;
      a.querySelector('.count')?.remove();
      if (counts[k]) a.insertAdjacentHTML('beforeend', `<span class="count">${counts[k]}</span>`);
    });
  } catch { /* counts are cosmetic */ }
}

// ---------- UI helpers ----------
export function toast(msg, ms = 2600) {
  const el = document.createElement('div');
  el.className = 'toast'; el.textContent = msg; el.setAttribute('role', 'status');
  document.body.appendChild(el);
  setTimeout(() => el.remove(), ms);
}

export function errorText(code) { return t('err_' + code) !== 'err_' + code ? t('err_' + code) : t('err_generic'); }

// Show server/client validation errors next to inputs carrying data-field="name".
export function showFieldErrors(root, errors) {
  root.querySelectorAll('.err[data-for]').forEach(e => e.remove());
  root.querySelectorAll('.invalid').forEach(e => e.classList.remove('invalid'));
  let first = null;
  for (const { field, code } of errors) {
    const host = root.querySelector(`[data-field="${field}"]`);
    if (!host) continue;
    host.classList.add('invalid');
    host.insertAdjacentHTML('beforeend', `<span class="err" data-for="${field}">${esc(errorText(code))}</span>`);
    first = first || host;
  }
  first?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  first?.querySelector('input,select,textarea')?.focus({ preventScroll: true });
  return !!first;
}
export function clearFieldErrors(root) { showFieldErrors(root, []); }

export function modal({ title, body, actions }) {
  return new Promise(resolve => {
    const back = document.createElement('div');
    back.className = 'modal-back';
    back.innerHTML = `<div class="modal" role="dialog" aria-modal="true"><div class="modal-head"><h2>${title}</h2></div>
      <div class="modal-body"></div><div class="modal-foot"></div></div>`;
    const bodyEl = back.querySelector('.modal-body');
    if (typeof body === 'string') bodyEl.innerHTML = body; else bodyEl.appendChild(body);
    const foot = back.querySelector('.modal-foot');
    const close = v => { back.remove(); resolve(v); };
    for (const a of actions) {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'btn ' + (a.cls || ''); b.textContent = a.label;
      b.onclick = async () => { if (a.onClick && (await a.onClick(bodyEl)) === false) return; close(a.value); };
      foot.appendChild(b);
    }
    document.body.appendChild(back);
    back.querySelector('input,select,textarea,button')?.focus();
  });
}

// Simple pressure-free signature pad that exports a PNG data URL.
export class SignaturePad {
  constructor(canvas) {
    this.c = canvas; this.ctx = canvas.getContext('2d'); this.empty = true; this.drawing = false;
    const ro = new ResizeObserver(() => this.resize()); ro.observe(canvas); this.resize();
    const pos = e => { const r = canvas.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
    canvas.addEventListener('pointerdown', e => { canvas.setPointerCapture(e.pointerId); this.drawing = true; this.last = pos(e); this.dot(this.last); });
    canvas.addEventListener('pointermove', e => { if (!this.drawing) return; const p = pos(e); this.line(this.last, p); this.last = p; });
    const end = () => { if (this.drawing) { this.drawing = false; this.onChange?.(); } };
    canvas.addEventListener('pointerup', end); canvas.addEventListener('pointercancel', end); canvas.addEventListener('pointerleave', end);
  }
  resize() {
    const data = this.empty ? null : this.c.toDataURL();
    const r = this.c.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
    if (!r.width) return;
    this.c.width = r.width * dpr; this.c.height = r.height * dpr;
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.ctx.lineCap = 'round'; this.ctx.lineJoin = 'round'; this.ctx.lineWidth = 2.2; this.ctx.strokeStyle = '#1a2a6c'; this.ctx.fillStyle = '#1a2a6c';
    if (data) this.load(data);
  }
  dot([x, y]) { this.ctx.beginPath(); this.ctx.arc(x, y, 1.1, 0, Math.PI * 2); this.ctx.fill(); this.empty = false; }
  line([x1, y1], [x2, y2]) { this.ctx.beginPath(); this.ctx.moveTo(x1, y1); this.ctx.lineTo(x2, y2); this.ctx.stroke(); this.empty = false; }
  clear() { this.ctx.save(); this.ctx.setTransform(1, 0, 0, 1, 0, 0); this.ctx.clearRect(0, 0, this.c.width, this.c.height); this.ctx.restore(); this.empty = true; this.onChange?.(); }
  load(url) {
    const img = new Image();
    img.onload = () => { const r = this.c.getBoundingClientRect(); this.ctx.drawImage(img, 0, 0, r.width, r.height); this.empty = false; };
    img.src = url;
  }
  toDataURL() { return this.empty ? '' : this.c.toDataURL('image/png'); }
}

export async function copyText(text, btn) {
  try { await navigator.clipboard.writeText(text); }
  catch { const ta = document.createElement('textarea'); ta.value = text; document.body.appendChild(ta); ta.select(); document.execCommand('copy'); ta.remove(); }
  if (btn) { const old = btn.textContent; btn.textContent = t('copied'); setTimeout(() => (btn.textContent = old), 1200); }
}
