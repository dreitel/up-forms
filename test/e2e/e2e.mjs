// End-to-end browser test of the whole refund flow.
// Runs against the Node server or the GitHub Pages build — the UI is identical.
//
//   E2E_URL=http://localhost:3000/ node test/e2e/e2e.mjs
//   E2E_URL=http://localhost:4173/up-forms/ node test/e2e/e2e.mjs
//
// Needs Playwright with Chromium (CI: npx playwright install --with-deps chromium).
// Screenshots go to E2E_SHOTS (default test/e2e/screenshots).
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const { chromium } = createRequire(import.meta.url)('playwright');
const HERE = dirname(fileURLToPath(import.meta.url));
const BASE = (process.env.E2E_URL || 'http://localhost:3000/').replace(/\/?$/, '/');
const SHOTS = process.env.E2E_SHOTS || join(HERE, 'screenshots');
const TAG = process.env.E2E_TAG || 'run';
mkdirSync(SHOTS, { recursive: true });

const steps = [];
const step = async (name, fn) => {
  const t0 = Date.now();
  try { await fn(); steps.push(`  ✓ ${name} (${Date.now() - t0} ms)`); }
  catch (e) { steps.push(`  ✗ ${name}`); console.log(steps.join('\n')); throw e; }
};

const browser = await chromium.launch(process.env.PW_CHROMIUM ? { executablePath: process.env.PW_CHROMIUM } : {});
const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
const p = await ctx.newPage();
const pageErrors = [];
p.on('pageerror', e => pageErrors.push(e.message));
const shot = name => p.screenshot({ path: join(SHOTS, `${TAG}-${name}.png`), fullPage: true });
const url = path => BASE + path;

async function login(user, pw) {
  await p.goto(url('login'));
  await p.fill('#u', user); await p.fill('#p', pw);
  await p.click('button[type=submit]');
  await p.waitForSelector('.topbar');
}
async function logout() { await p.click('#logoutBtn'); await p.waitForURL(/login/); }
async function sign(sel) {
  await p.locator(sel).scrollIntoViewIfNeeded(); await p.waitForTimeout(600);
  const b = await p.locator(sel).boundingBox();
  await p.mouse.move(b.x + 30, b.y + 90); await p.mouse.down();
  for (let i = 0; i < 14; i++) await p.mouse.move(b.x + 40 + i * 20, b.y + 70 + Math.sin(i) * 35, { steps: 3 });
  await p.mouse.up();
}
const val = name => p.inputValue(`[name=${name}]`);

// Invoice fixtures rendered on the fly: a photo-like PNG (OCR path) and a PDF (text-layer path).
const fx = await browser.newPage({ viewport: { width: 840, height: 640 } });
await fx.goto('file://' + join(HERE, '..', 'fixtures', 'invoice.html'));
const invoicePng = join(SHOTS, 'fixture-invoice.png'), invoicePdf = join(SHOTS, 'fixture-invoice.pdf');
await fx.screenshot({ path: invoicePng, fullPage: true });
await fx.pdf({ path: invoicePdf, format: 'Letter' });
await fx.close();

await step('staff signs in', () => login('staff', 'UnitedPorte!staff'));

await step('invoice photo is read by OCR and the missing phone is asked for', async () => {
  await p.goto(url('forms/refund/new'));
  await p.setInputFiles('#invoiceInput', invoicePng);
  await p.waitForSelector('.modal', { timeout: 120000 });
  assert.deepEqual(await p.locator('.modal [data-m]').evaluateAll(els => els.map(e => e.dataset.m)), ['phone']);
  await shot('missing-prompt');
  await p.fill('.modal [data-m="phone"]', '(718) 555-3301');
  await p.click('.modal .btn-primary');
  await p.waitForSelector('section[data-step="1"]:not(.hidden)');
  assert.equal(await val('customer_name'), 'Olga Petrenko');
  assert.equal(await val('invoice_no'), 'MCD1549');
  assert.equal(await val('purchase_date'), '2026-11-14');
  assert.equal(await val('amount_paid'), '2218.88');
  assert.equal(await val('phone'), '(718) 555-3301');
  await shot('details');
});

await step('partial refund: amount above paid is refused, 25% restocking quick-fill works', async () => {
  await p.click('#nextBtn');
  await p.click('.amount-opt[data-type=partial]');
  await p.fill('#refundAmt', '5000');
  await p.selectOption('#method', 'zelle');
  await p.click('#nextBtn');
  await p.waitForSelector('[data-field=refund_amount] .err');
  await p.click('[data-pct="75"]');
  assert.equal(await p.inputValue('#refundAmt'), '1664.16');
  await shot('amount');
  await p.click('#nextBtn');
});

await step('reason, return status, signature and submit', async () => {
  await p.check('input[name=reasons][value=product_defect]');
  await p.fill('[name=reason_details]', 'Door slab arrived with a cracked panel.');
  await p.check('input[name=goods_return][value=planned]');
  await p.fill('[name=goods_return_date]', '2026-12-22');
  await p.click('#nextBtn');
  await p.fill('[name=customer_ack]', 'Olga Petrenko');
  await sign('#sig');
  await p.setInputFiles('#supportInput', invoicePdf);
  await shot('review');
  await p.click('#submitBtn');
  await p.waitForSelector('#sent:not(.hidden)');
  assert.match(await p.textContent('#sentBody'), /RF-\d{4}-0001/);
});

await step('one-click Russian translation of the form', async () => {
  await p.click('#sentView'); await p.waitForSelector('.paper');
  await p.click('#langBtn');
  assert.match(await p.textContent('.paper h1'), /Форма запроса на возврат денежных средств/);
  await shot('view-ru');
  await p.click('#langBtn');
  assert.match(await p.textContent('.paper h1'), /Money Refund Request Form/);
});

await step('PDF invoice is read from its text layer (seller phone is not used)', async () => {
  await p.goto(url('forms/refund/new'));
  await p.setInputFiles('#invoiceInput', invoicePdf);
  await p.waitForSelector('.modal', { timeout: 60000 });
  await p.click('.modal .btn-ghost');
  assert.equal(await val('invoice_no'), 'MCD1549');
  assert.equal(await val('phone'), '');
  await p.click('#nextBtn');
  await p.waitForSelector('[data-field=phone] .err');
});

await step('admin approves with signature → goes to accounting', async () => {
  await logout(); await login('admin', 'UnitedPorte!admin');
  await p.goto(url('admin')); await p.waitForSelector('#decision');
  await p.click('#returnBtn');
  await p.waitForSelector('[data-field=note] .err');          // note required to return
  await p.click('#approveBtn');
  await p.waitForSelector('[data-field=signature] .err');     // signature required to approve
  await sign('#apSig');
  await shot('admin');
  await p.click('#approveBtn');
  await p.waitForSelector('#detail .status-approved');
});

await step('accounting records the refund in 1C and marks it processed', async () => {
  await logout(); await login('accounting', 'UnitedPorte!acct');
  await p.goto(url('accounting')); await p.waitForSelector('#accForm');
  assert.ok((await p.textContent('#detail')).includes('11/14/2026'), '1C date format MM/DD/YYYY');
  await p.fill('#a_doc', 'RT-000812'); await p.fill('#a_ref', 'Zelle conf 8H2K11');
  await shot('accounting');
  await p.click('#processBtn');
  await p.waitForSelector('#detail .status-processed');
  await p.goto(url('forms/refund/view?id=1')); await p.waitForSelector('.paper .stamp.acc');
  await p.emulateMedia({ media: 'print' }); await shot('print'); await p.emulateMedia({ media: 'screen' });
});

await step('no JavaScript errors on any page', () => assert.deepEqual(pageErrors, []));

await browser.close();
console.log(`E2E ${BASE}\n${steps.join('\n')}\nAll ${steps.length} steps passed.`);
