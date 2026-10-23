/* Uses only the named isolated simulator fixture. Never point this at a production API. */
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const { chromium, request } = require('playwright');
const api = 'http://127.0.0.1:8007/api/v1';
const output = path.resolve(__dirname, '../../output/receipt-claiming-review');
(async () => {
  fs.mkdirSync(output, { recursive: true });
  if (process.env.OVEZI_NATIVE_CLAIM_URL) {
    const url = process.env.OVEZI_NATIVE_CLAIM_URL;
    assert(url.startsWith('http://127.0.0.1:8007/receipt-claims/'));
    const browser = await chromium.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true });
    try {
      for (const [name, ownItem] of [['Dinner Tester', 'Dinner'], ['Lunch Tester', 'Lunch']]) {
        const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
        const page = await context.newPage();
        await page.goto(url);
        await page.getByLabel('Your name').selectOption({ label: name });
        await page.getByRole('button', { name: 'Continue', exact: true }).click();
        for (const item of ['Dinner', 'Lunch']) await page.getByRole('checkbox', { name: new RegExp(item) }).setChecked(item === ownItem);
        await page.getByRole('button', { name: 'Save my selections' }).click();
        await page.getByRole('status').waitFor();
        await context.close();
      }
      console.log('PASS guest submissions for native host session');
    } finally { await browser.close(); }
    return;
  }
  const client = await request.newContext();
  const login = await client.post(api + '/auth/login', { data: { email: 'simulator@ovezi.test', password: 'Receipt-Test-2026!', device_name: 'receipt-claim-browser-regression' } });
  assert(login.ok(), 'Isolated simulator API must be available');
  const auth = (await login.json()).data;
  const headers = { Authorization: `Bearer ${auth.token}`, Accept: 'application/json' };
  const before = (await (await client.get(api + '/expenses/1', { headers })).json()).data;
  assert.equal(before.description, 'SYNTHETIC HARBOUR CAFE');
  const browser = await chromium.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true });
  try {
    const host = await browser.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' });
    await host.addInitScript(token => { sessionStorage.setItem('ovezi.auth-token', token); localStorage.setItem('ovezi.onboarding-complete', 'true'); }, auth.token);
    let created, conflictOnce = false; const errors = [], forbiddenWrites = [];
    await host.route('**/api/v1/**', async route => {
      const req = route.request(), suffix = new URL(req.url()).pathname.replace(/^.*\/api\/v1/, '') + new URL(req.url()).search;
      if (req.method() !== 'GET' && !suffix.startsWith('/receipt-claim-sessions')) { forbiddenWrites.push(suffix); return route.fulfill({ status: 422, json: { message: 'Financial writes blocked in claiming test.' } }); }
      if (conflictOnce && suffix.endsWith('/close')) { conflictOnce = false; return route.fulfill({ status: 409, json: { message: 'Claims changed. Refresh and review the latest claims before using them.' } }); }
      const response = await route.fetch({ url: api + suffix, headers: { ...req.headers(), ...headers } });
      if (suffix === '/receipt-claim-sessions' && req.method() === 'POST' && response.ok()) created = (await response.json()).data;
      await route.fulfill({ response });
    });
    const page = await host.newPage(); page.on('pageerror', e => errors.push(e.message));
    const button = name => page.getByRole('button', { name, exact: true });
    await page.goto('http://localhost:8091/expenses/create?expenseId=1', { timeout: 90000, waitUntil: 'domcontentloaded' });
    await button('Review item split · 2 items').click();
    await button('Let people claim their items').click();
    await button('Create claiming link').click();
    await button('Share claiming link').waitFor();
    assert(created?.url.startsWith('http://127.0.0.1:8007/receipt-claims/'));
    const noCsrf = await client.post(created.url + '/join', { data: { participant: created.participants[1].id } });
    assert.equal(noCsrf.status(), 419, 'Public claim forms must require CSRF protection');
    await page.getByAltText('QR code for receipt item claiming', { exact: true }).scrollIntoViewIfNeeded();
    await page.screenshot({ path: output + '/host-qr-light.png' });
    // Start clean: use organizer name recovery to remove the pre-existing manual assignments.
    await button('People and name recovery').click();
    // Existing manual owners can keep their assignments until they choose. Guest deselection below clears them.
    const a = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: 'light' });
    const b = await browser.newContext({ viewport: { width: 320, height: 740 }, colorScheme: 'dark' });
    const pa = await a.newPage(), pb = await b.newPage();
    await pa.goto(created.url); await pb.goto(created.url);
    await pa.getByLabel('Your name').selectOption({ label: 'Dinner Tester' });
    await pa.getByRole('button', { name: 'Continue', exact: true }).click();
    await pb.getByLabel('Your name').selectOption({ label: 'Lunch Tester' });
    await pb.getByRole('button', { name: 'Continue', exact: true }).click();
    await pa.getByRole('checkbox', { name: /Dinner/ }).check();
    await pa.getByRole('checkbox', { name: /Lunch/ }).uncheck();
    await pb.getByRole('checkbox', { name: /Dinner/ }).uncheck();
    await pb.getByRole('checkbox', { name: /Lunch/ }).check();
    await Promise.all([pa.getByRole('button', { name: 'Save my selections' }).click(), pb.getByRole('button', { name: 'Save my selections' }).click()]);
    await pa.getByRole('status').waitFor(); await pb.getByRole('status').waitFor();
    assert(await pb.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await pa.screenshot({ path: output + '/guest-light.png', fullPage: true });
    await pb.screenshot({ path: output + '/guest-dark-narrow.png', fullPage: true });
    // Shared item claims merge rather than overwriting the other browser's selection.
    await pb.getByRole('checkbox', { name: /Dinner/ }).check();
    await pb.getByRole('button', { name: 'Save my selections' }).click();
    const shared = (await (await client.get(api + '/receipt-claim-sessions/' + created.id, { headers })).json()).data;
    assert.equal(shared.item_split.items[0].weights.length, 2);
    await pb.getByRole('checkbox', { name: /Dinner/ }).uncheck();
    await pb.getByRole('button', { name: 'Save my selections' }).click();
    await button('Refresh claims').click();
    await page.getByText('2 of 3 people submitted · 2 of 2 items assigned', { exact: true }).waitFor();
    await page.getByText('2 of 3 people submitted · 2 of 2 items assigned', { exact: true }).scrollIntoViewIfNeeded();
    await page.screenshot({ path: output + '/host-claims-light.png' });
    await page.emulateMedia({ colorScheme: 'dark' }); await page.setViewportSize({ width: 320, height: 740 });
    await page.screenshot({ path: output + '/host-claims-dark-narrow.png' });
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    conflictOnce = true;
    await button('Close link and import claims').click();
    await page.getByText('Claims changed. Refresh and review the latest claims before using them.', { exact: true }).waitFor();
    await button('Close link and import claims').click();
    await page.getByText(/Claims imported\. Review everyone/).waitFor();
    await page.getByText('Dinner Tester · MVR 66.00', { exact: true }).waitFor();
    await page.getByText('Lunch Tester · MVR 44.00', { exact: true }).waitFor();
    await button('Use item split').click();
    const closed = await pa.reload(); assert.equal(closed.status(), 410);
    await pa.getByRole('heading', { name: 'This receipt link has closed' }).waitFor();
    const after = (await (await client.get(api + '/expenses/1', { headers })).json()).data;
    assert.equal(after.lock_version, before.lock_version);
    assert.deepEqual(after.participants, before.participants);
    assert.deepEqual(forbiddenWrites, []); assert.deepEqual(errors, []);
    fs.writeFileSync(output + '/results.json', JSON.stringify({ passed: true, checks: ['host create and QR', 'two independent account-free browser identities', 'concurrent selections', 'shared items merge', 'dark narrow layouts', 'stale close retry', 'close and import', '66/44 reconciled tax', 'closed guest 410', 'no ledger mutation'] }, null, 2));
    console.log('PASS receipt link, two guest browsers, shared items, stale close, import and unchanged ledger');
  } finally { await browser.close(); await client.delete(api + '/auth/session', { headers }); await client.dispose(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
