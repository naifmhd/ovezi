/* Synthetic fixtures only: no real account or financial writes. */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { respond } = require('./fixtures/review-data.cjs');
const base = process.env.OVEZI_REVIEW_URL || 'http://localhost:8089';
const output = path.resolve(__dirname, '../../output/spending-review');
const summary = { group_id: 1, currency_code: 'MVR', total_minor: 472000, your_share_minor: 118000, expense_count: 12,
  categories: [{ category: 'travel', total_minor: 248000, expense_count: 2 }, { category: 'food', total_minor: 124000, expense_count: 5 },
    { category: 'transport', total_minor: 68000, expense_count: 3 }, { category: null, total_minor: 32000, expense_count: 2 }] };
(async () => {
  fs.mkdirSync(output, { recursive: true });
  const browser = await chromium.launch({ headless: true, executablePath: process.env.OVEZI_CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' });
  try {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' });
    await context.addInitScript(() => { sessionStorage.setItem('ovezi.auth-token', 'synthetic-spending-review'); localStorage.setItem('ovezi.onboarding-complete', 'true'); });
    let failSpending = false, empty = false;
    await context.route('**/api/v1/**', route => {
      const url = route.request().url();
      assert.equal(route.request().method(), 'GET', 'Review must not write records');
      if (url.endsWith('/groups/1/spending')) {
        return failSpending ? route.fulfill({ status: 500, json: { message: 'Synthetic spending error' } }) : route.fulfill({ json: { data: empty ? { ...summary, total_minor: 0, your_share_minor: 0, expense_count: 0, categories: [] } : summary } });
      }
      return route.fulfill({ json: respond(url, empty) });
    });
    const p = await context.newPage(); const errors = [];
    p.on('pageerror', error => errors.push(error.message));
    await p.goto(base + '/groups/1');
    await p.getByText('All time · 12 expenses', { exact: true }).waitFor();
    await p.getByText(/Your share · MVR\s*1,180\.00/).waitFor();
    await p.getByText('Group spending', { exact: true }).scrollIntoViewIfNeeded();
    await p.screenshot({ path: output + '/group-spending-light.png' });
    await p.getByRole('button', { name: 'View all 4 categories', exact: true }).click();
    await p.getByText('Uncategorized', { exact: true }).waitFor();
    await p.getByRole('button', { name: 'Show fewer categories', exact: true }).click();
    assert.equal(await p.getByText('Uncategorized', { exact: true }).count(), 0);
    await p.emulateMedia({ colorScheme: 'dark' }); await p.setViewportSize({ width: 320, height: 740 });
    await p.getByRole('button', { name: 'View all 4 categories', exact: true }).click();
    await p.getByText('By category', { exact: true }).scrollIntoViewIfNeeded();
    await p.screenshot({ path: output + '/group-spending-dark-narrow.png' });
    assert(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    failSpending = true; await p.reload();
    await p.getByText('Spending couldn’t refresh', { exact: true }).waitFor();
    assert.equal(await p.getByText('All time · 0 expenses', { exact: true }).count(), 0);
    failSpending = false; empty = true; await p.getByRole('button', { name: 'Try again', exact: true }).click();
    await p.getByText('Add an expense to start tracking this group’s spending.', { exact: true }).waitFor();
    await p.getByText('Group spending', { exact: true }).scrollIntoViewIfNeeded();
    await p.screenshot({ path: output + '/group-spending-empty.png' });
    empty = false;
    summary.categories[0].category = 'Accommodation and excursions for the whole family';
    await p.reload();
    await p.getByText('All time · 12 expenses', { exact: true }).waitFor();
    await p.getByText('By category', { exact: true }).scrollIntoViewIfNeeded();
    assert(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await p.screenshot({ path: output + '/group-spending-long-category.png' });
    await p.goto(base + '/groups/create');
    await p.getByLabel('Group name', { exact: true }).fill('A long weekend with the whole family');
    await p.setViewportSize({ width: 320, height: 400 });
    await p.getByRole('button', { name: 'Create group', exact: true }).scrollIntoViewIfNeeded();
    await p.screenshot({ path: output + '/group-form-short-viewport.png' });
    await p.goto(base + '/profile/edit');
    await p.getByLabel('Name', { exact: true }).fill('Aishath Mariyam Mohamed');
    await p.getByRole('button', { name: 'Save profile', exact: true }).scrollIntoViewIfNeeded();
    await p.screenshot({ path: output + '/profile-form-short-viewport.png' });
    assert(await p.getByRole('button', { name: 'Save profile', exact: true }).isVisible());
    assert.deepEqual(errors, []);
    console.log('PASS spending totals, category expansion, dark/narrow layout, error/retry, empty state and scrollable forms');
    await context.close();
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
