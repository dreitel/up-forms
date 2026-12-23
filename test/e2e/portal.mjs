// Browser test of the employee portal: one sign-in, the training tools saving to
// that person's record, the team report, and who may change whose permissions.
//   E2E_URL=http://localhost:3000/ node test/e2e/portal.mjs
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const { chromium } = createRequire(import.meta.url)('playwright');
const BASE = (process.env.E2E_URL || 'http://localhost:3000/').replace(/\/?$/, '/');
const SHOTS = process.env.E2E_SHOTS || join(dirname(fileURLToPath(import.meta.url)), 'screenshots');
const TAG = process.env.E2E_TAG || 'portal';
mkdirSync(SHOTS, { recursive: true });
const steps = [];
const step = async (name, fn) => {
  try { await fn(); steps.push(`  ✓ ${name}`); }
  catch (e) { steps.push(`  ✗ ${name}`); console.log(steps.join('\n')); await shot('failure'); throw e; }
};
const browser = await chromium.launch(process.env.PW_CHROMIUM ? { executablePath: process.env.PW_CHROMIUM } : {});
const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 } });
const p = await ctx.newPage();
const errors = [];
p.on('pageerror', e => errors.push(e.message));
const shot = (name, full = true) => p.screenshot({ path: join(SHOTS, `${TAG}-${name}.png`), fullPage: full });
const go = path => p.goto(BASE + path);
async function login(user, pw) {
  await go('login'); await p.fill('#u', user); await p.fill('#p', pw);
  await p.click('button[type=submit]'); await p.waitForSelector('.topbar');
}
const logout = async () => { await p.click('#logoutBtn'); await p.waitForURL(/login/); };
const navItems = () => p.locator('.topbar .nav a').allInnerTexts();
const app = () => p.frameLocator('#app');
const saved = () => p.waitForFunction(() => document.getElementById('saveState').textContent === 'Saved');
const row = username => p.locator('#rows tr', { has: p.locator(`td:text-is("${username}")`) });

await step('staff signs in once and sees the tools', async () => {
  await login('staff', 'UnitedPorte!staff');
  await p.waitForSelector('#tools .hub-card');
  assert.deepEqual((await navItems()).map(s => s.trim()), ['Home', 'Training', 'Refunds', 'Settings']);
  await shot('home-staff');
  await p.locator('#tools a[href="training"]').click();
  await p.waitForSelector('#tools a[href="academy"]');
  assert.deepEqual((await p.locator('#tools h3').allInnerTexts()), ['UP Academy', '1C Sandbox', 'Slide decks']);
  await shot('training');
  await p.locator('#tools a[href="decks"]').click();
  await p.waitForSelector('.subnav a.active[href="decks"]');
});

await step('academy opens signed in, and a module quiz is saved', async () => {
  await go('academy');
  await app().locator('#page').waitFor();
  await app().locator('body').evaluate(() => { location.hash = '#m1'; });
  const qs = app().locator('#page .quiz .q');
  await qs.first().waitFor();
  const n = await qs.count();
  for (let i = 0; i < n; i++) {
    const answer = await qs.nth(i).getAttribute('data-answer');
    await qs.nth(i).locator(`.opt[data-i="${answer}"]`).click();
  }
  await saved();
  await shot('academy', false);
  await p.reload(); await app().locator('#page').waitFor();
  const stored = await app().locator('body').evaluate(() => JSON.parse(localStorage.getItem('upa-v2')));
  assert.equal(stored.results.m1.pct, 100);
  assert.equal(stored.profile.name, 'Sales Staff');
});

await step('a graded 1C order is saved', async () => {
  await go('sandbox');
  const f = app();
  await f.locator('#br button').first().waitFor();
  await f.locator('#br [data-v="1c"]').click();
  await f.locator('#nav [data-v="sales"]').click();
  await f.locator('[data-a="openList"]').first().click();
  await f.locator('[data-a="create"]').first().click();
  await f.locator('#br [data-v="train"]').click();
  await f.locator('#train [data-a="submit"]').click();
  await f.locator('[data-a="doSubmit"]').click();
  await saved();
  await shot('sandbox', false);
});

await step('a slide deck can be marked reviewed', async () => {
  await go('decks');
  await p.locator('.deck').first().click();
  await p.click('#vDone');
  await p.waitForSelector('.deck.done');
  await p.waitForSelector('#vDone:not([disabled])');
  await p.reload(); await p.waitForSelector('.deck.done');
  assert.equal(await p.locator('.deck').count(), 25);
  await shot('decks', false);
});

await step('staff cannot reach the report, other people or settings', async () => {
  await go('report-card'); await p.waitForURL(BASE);
  await go('users'); await p.waitForSelector('.topbar');
  assert.ok(await p.locator('#teamCard').isHidden());
  assert.ok(await p.locator('#accessCard').isHidden());
  await logout();
});

await step('owner sees grades from every tool', async () => {
  await login('admin', 'UnitedPorte!admin');
  await go('report-card'); await p.waitForSelector('#rows tr');
  const cells = await p.locator('#rows tr', { hasText: 'Sales Staff' }).locator('td').allInnerTexts();
  assert.equal(cells[1], '1/16'); assert.equal(cells[2], '100%'); assert.equal(cells[5], '1'); assert.equal(cells[7], '1/25');
  assert.ok(!(await p.locator('main').innerText()).toLowerCase().includes('refund'));
  await p.waitForSelector('.subnav a.active[href="report-card"]');
  await p.locator('#rows tr', { hasText: 'Sales Staff' }).click();
  await p.waitForSelector('#detail tbody tr');
  assert.equal(await p.locator('#detail tbody tr').count(), 2);
  await shot('report');
  const [dl] = await Promise.all([p.waitForEvent('download'), p.click('#csv')]);
  assert.match(dl.suggestedFilename(), /\.csv$/);
});

await step('owner adds a person, makes a moderator, and adds a link', async () => {
  await go('users'); await p.waitForSelector('#rows tr');
  await p.click('#addBtn');
  await p.fill('#nu_name', 'Maria Test'); await p.fill('#nu_user', 'maria'); await p.fill('#nu_pw', 'Maria-pass-123');
  await p.click('.modal .btn-primary'); await row('maria').waitFor();
  await row('maria').locator('[data-role="moderator"]').check();
  await p.waitForFunction(() => document.querySelector('.toast'));
  await p.fill('#lTitle', 'Product catalog'); await p.fill('#lUrl', 'https://unitedporte.us');
  await p.click('#lAdd'); await p.waitForSelector('#linkList [data-rm]');
  await shot('settings');
});

await step('owner can turn a tool off for staff, and it is enforced', async () => {
  const box = p.locator('#matrix [data-m="sandbox"][data-r="staff"]');
  await box.uncheck(); await p.waitForTimeout(500);
  await logout(); await login('staff', 'UnitedPorte!staff');
  await p.waitForSelector('#tools .hub-card');
  await go('training'); await p.waitForSelector('#tools .hub-card');
  assert.equal(await p.locator('a[href="sandbox"]').count(), 0);
  await go('sandbox'); await p.waitForURL(BASE);
  await p.waitForSelector('#links .hub-card');
  await logout();
});

await step('moderator sees the report but cannot change roles or touch admins', async () => {
  await login('maria', 'Maria-pass-123');
  await p.waitForSelector('#tools .hub-card');
  await shot('home-moderator');
  await go('report-card'); await p.waitForSelector('#rows tr');
  await go('users'); await p.waitForSelector('#rows tr');
  assert.equal(await p.locator('#rows [data-role]:not([disabled])').count(), 0);
  assert.equal(await row('admin').locator('button').count(), 0);
  assert.ok(await row('staff').locator('[data-act="pw"]').isVisible());
  assert.ok(await p.locator('#accessCard').isHidden());
});

await step('accountant sees refunds only; owner can edit a name', async () => {
  await logout(); await login('accounting', 'UnitedPorte!acct');
  await p.waitForSelector('#tools .hub-card');
  assert.deepEqual((await navItems()).map(x => x.trim()), ['Home', 'Refunds', 'Settings']);
  await go('training'); await p.waitForURL(BASE);
  await logout(); await login('admin', 'UnitedPorte!admin');
  await go('users'); await row('maria').waitFor();
  await row('maria').locator('[data-act="edit"]').click();
  await p.fill('#eu_name', 'Maria Renamed'); await p.click('.modal .btn-primary');
  await p.locator('#rows tr', { hasText: 'Maria Renamed' }).waitFor();
  await shot('roles');
  await logout(); await login('maria', 'Maria-pass-123');
});

await step('phone width has no sideways scrolling', async () => {
  await p.setViewportSize({ width: 390, height: 800 });
  for (const path of ['', 'training', 'decks', 'academy', 'users', 'report-card']) {
    await go(path); await p.waitForSelector('.topbar'); await p.waitForTimeout(400);
    const over = await p.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    assert.ok(over <= 1, `${path || 'home'} overflows by ${over}px`);
    if (!path) await shot('phone', false);
  }
});

await step('no JavaScript errors on any page', () => assert.deepEqual(errors, []));
await browser.close();
console.log(`Portal E2E ${BASE}\n${steps.join('\n')}\nAll ${steps.length} steps passed.`);
