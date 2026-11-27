/* Synthetic API fixtures only; optional saved live extraction data never writes to an account. */
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { respond } = require('./fixtures/review-data.cjs');
const base = process.env.OVEZI_REVIEW_URL || 'http://localhost:8090';
const output = path.resolve(__dirname, '../../output/receipt-scanning-review');
const image = process.env.OVEZI_RECEIPT_IMAGE_PATH ? fs.readFileSync(process.env.OVEZI_RECEIPT_IMAGE_PATH) : Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j4l8AAAAASUVORK5CYII=', 'base64');
const result = process.env.OVEZI_SCAN_RESULT_PATH ? JSON.parse(fs.readFileSync(process.env.OVEZI_SCAN_RESULT_PATH, 'utf8')).result : { document_type: 'receipt', merchant: 'Synthetic Harbour Cafe', category: 'Food', date: '2026-10-23', currency: 'MVR', total: '110.00', amount_paid: '110.00', amount_due: '0.00', invoice_number: null, due_date: null,
  items: [{ label: 'Dinner', quantity: '1', amount: '60.00', page: 1, evidence: 'Dinner 60.00' }, { label: 'Lunch', quantity: '1', amount: '40.00', page: 1, evidence: 'Lunch 40.00' }],
  adjustments: [{ label: 'Tax', amount: '10.00' }], warnings: [] };
(async () => {
  fs.mkdirSync(output, { recursive: true });
  const browser = await chromium.launch({ headless: true, executablePath: process.env.OVEZI_CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' });
  try {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' });
    await context.addInitScript(() => { sessionStorage.setItem('ovezi.auth-token', 'synthetic-scan-session'); localStorage.setItem('ovezi.onboarding-complete', 'true'); });
    const docs = [], writes = [], removals = []; let failUpload = false, failRemove = false, canScan = true;
    await context.route('**/api/v1/**', route => {
      const req = route.request(), url = new URL(req.url()), p = url.pathname.replace(/^.*\/api\/v1/, '');
      if (p === '/documents' && req.method() === 'GET') return route.fulfill({ json: { data: docs, meta: { can_scan: canScan } } });
      if (p === '/documents' && req.method() === 'POST') {
        if (failUpload) return route.fulfill({ status: 503, json: { message: 'Synthetic upload unavailable.' } });
        const doc = { id: docs.length + 1, expense_id: null, filename: docs.length ? 'later-receipt.png' : 'synthetic-receipt.png', mime_type: 'image/png', bytes: image.length, page_count: 1, url: `${url.origin}/api/v1/documents/${docs.length + 1}/file`, created_at: new Date().toISOString(), expires_at: null, scan: null };
        docs.push(doc); return route.fulfill({ status: 201, json: { data: doc } });
      }
      if (/^\/documents\/\d+$/.test(p) && req.method() === 'DELETE') {
        if (failRemove) return route.fulfill({ status: 503, json: { message: 'Synthetic removal unavailable.' } });
        const id = Number(p.split('/').at(-1)); removals.push(id); docs.splice(docs.findIndex(doc => doc.id === id), 1);
        return route.fulfill({ status: 204 });
      }
      if (p.endsWith('/file')) return route.fulfill({ contentType: 'image/png', body: image });
      if (/\/documents\/\d+\/scans$/.test(p)) {
        assert.equal(req.postDataJSON().consent, true); docs[0].scan = { id: 101, status: 'ready' };
        return route.fulfill({ status: 202, json: { data: { id: 101, status: 'queued' } } });
      }
      if (p === '/document-scans/101') return route.fulfill({ json: { data: { id: 101, expense_document_id: 1, status: 'ready', result, error_message: null, retry_at: null, first_page: 1, last_page: 1 } } });
      if (p === '/expenses' && req.method() === 'POST') { writes.push(req.postDataJSON()); return route.fulfill({ status: 422, json: { message: 'Synthetic expense save captured.' } }); }
      return route.fulfill({ json: respond(req.url()) });
    });
    const p = await context.newPage(), errors = []; p.on('pageerror', e => errors.push(e.message));
    const button = name => p.getByRole('button', { name, exact: true });
    await p.goto(base + '/expenses/create?groupId=1');
    await button('Add receipt').waitFor();
    await p.screenshot({ path: output + '/receipt-entry-light.png' });
    await button('Add receipt').click();
    await p.screenshot({ path: output + '/receipt-source-picker-light.png' });
    const chooser = p.waitForEvent('filechooser'); await button('Choose file').click();
    failUpload = true; await (await chooser).setFiles({ name: 'synthetic-receipt.png', mimeType: 'image/png', buffer: image });
    await p.getByText(/Synthetic upload unavailable/).waitFor(); failUpload = false;
    await button('Retry upload').click(); await p.getByText('synthetic-receipt.png', { exact: true }).waitFor();
    await p.screenshot({ path: output + '/receipt-attached-light.png' });
    await button('Scan receipt').click(); await button('Start scan').click();
    await p.getByText('Matches receipt total', { exact: true }).waitFor();
    assert.equal(await p.getByLabel('Item 1', { exact: true }).count(), 0);
    await button('Edit expense details').click();
    assert.equal(await p.getByLabel('Receipt description', { exact: true }).inputValue(), 'Synthetic Harbour Cafe');
    await p.getByLabel('Receipt total', { exact: true }).fill('111.00');
    await p.getByText(/still to account for/).waitFor();
    await p.getByLabel('Receipt total', { exact: true }).fill('110.00');
    await p.getByText('Matches receipt total', { exact: true }).waitFor();
    await button('Edit expense details').click();
    await p.getByText('Synthetic Harbour Cafe', { exact: true }).scrollIntoViewIfNeeded();
    await p.screenshot({ path: output + '/scan-review-light.png' });
    await button('Split by items').click(); await p.getByText('Confirm that this records a payment that has happened.', { exact: true }).waitFor();
    await p.getByRole('checkbox', { name: /I confirm this records/ }).click();
    await button('Split by items').click();
    try { await p.getByText('0 of 2 items assigned', { exact: true }).waitFor(); }
    catch (error) { await p.screenshot({ path: output + '/assignment-failure.png' }); console.error((await p.locator('body').innerText()).slice(-2200), errors); throw error; }
    assert(await button('Use item split').isDisabled());
    assert.equal(await p.getByLabel('Item 1 name', { exact: true }).count(), 0);
    await p.getByRole('checkbox', { name: 'Ahmed Umar shares item 1', exact: true }).click();
    await p.getByRole('checkbox', { name: 'Aishath Mariyam Mohamed shares item 2', exact: true }).click();
    await p.getByText('2 of 2 items assigned', { exact: true }).waitFor();
    await p.getByText('Ahmed Umar · MVR 66.00', { exact: true }).waitFor();
    await p.getByRole('checkbox', { name: 'Ahmed Umar shares item 2', exact: true }).click();
    await button('Adjust shares for item 2').click();
    await p.getByLabel('Aishath Mariyam Mohamed shares for item 2', { exact: true }).fill('2');
    await p.getByText('Ahmed Umar · MVR 80.68', { exact: true }).waitFor();
    await p.getByText('Aishath Mariyam Mohamed · MVR 29.32', { exact: true }).waitFor();
    await p.getByRole('checkbox', { name: 'Ahmed Umar shares item 2', exact: true }).click();
    await p.getByText('Ahmed Umar · MVR 66.00', { exact: true }).waitFor();
    await button('Adjust shares for item 2').click();
    await p.getByText('2 of 2 items assigned', { exact: true }).scrollIntoViewIfNeeded();
    await p.screenshot({ path: output + '/item-split-light.png' });
    await button('Use item split').click();
    assert.equal(await p.getByLabel('Expense amount', { exact: true }).inputValue(), '110.00');
    await button('Add expense').click();
    await p.getByText('Synthetic expense save captured.', { exact: true }).waitFor();
    const saved = writes.at(-1); assert.equal(saved.amount_minor, 11000); assert.equal(saved.split_type, 'exact');
    assert.deepEqual(saved.participants.map(person => person.value), [6600, 4400, 0, 0]);
    assert.deepEqual(saved.document_ids, [1]); assert.equal(saved.applied_scan_id, 101); assert.equal(saved.payment_confirmed, true);
    assert.equal(saved.item_split.items.length, 2);
    await p.emulateMedia({ colorScheme: 'dark' }); await p.setViewportSize({ width: 320, height: 740 });
    await button('Review item split · 2 items').click();
    await p.screenshot({ path: output + '/item-split-dark-narrow.png' });
    assert(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await button('Done with split by items').click(); await button('Switch to a normal split').click();
    await button('Add expense').click(); await p.getByText('Synthetic expense save captured.', { exact: true }).waitFor();
    assert.equal(writes.at(-1).item_split, null); assert.equal(writes.at(-1).split_type, 'equal');
    docs[0].scan.status = 'applied';
    await p.goto(base + '/expenses/1'); await p.getByRole('heading', { name: /Receipts/, exact: false }).waitFor();
    await button('Add receipt').click();
    const countBeforeAttachment = writes.length;
    const laterChooser = p.waitForEvent('filechooser'); await button('Choose file').click();
    await (await laterChooser).setFiles({ name: 'later-receipt.png', mimeType: 'image/png', buffer: image });
    await p.getByText('later-receipt.png', { exact: true }).waitFor();
    assert.equal(writes.length, countBeforeAttachment);
    await p.getByRole('heading', { name: /Receipts/, exact: false }).scrollIntoViewIfNeeded();
    await p.screenshot({ path: output + '/existing-manual-expense-documents.png' });
    assert.deepEqual(errors, []);
    await p.getByText('Details used', { exact: true }).waitFor();
    await button('Receipt options for synthetic-receipt.png').click();
    await button('Scan again').click();
    await button('Start scan').waitFor();
    await button('Done with scan receipt').click();
    await button('Receipt options for later-receipt.png').click();
    await button('Open receipt').waitFor();
    await p.screenshot({ path: output + '/receipt-options-dark-narrow.png', animations: 'disabled' });
    await button('Remove receipt').click();
    await button('Keep receipt').click();
    assert.equal(removals.length, 0);
    await button('Receipt options for later-receipt.png').click();
    await button('Remove receipt').click();
    failRemove = true; await button('Remove receipt').click();
    await p.getByText('Synthetic removal unavailable.', { exact: true }).waitFor();
    failRemove = false; await button('Remove receipt').click();
    await p.getByText('later-receipt.png', { exact: true }).waitFor({ state: 'detached' });
    assert.deepEqual(removals, [2]); assert.equal(writes.length, countBeforeAttachment);
    await p.emulateMedia({ colorScheme: 'light' }); await p.setViewportSize({ width: 390, height: 844 });
    await p.getByRole('heading', { name: /Receipts/ }).scrollIntoViewIfNeeded();
    await p.screenshot({ path: output + '/receipt-used-light.png' });
    const longFilename = 'Harbour-Cafe-family-dinner-and-shared-groceries-receipt-October-2026.png';
    docs[0].filename = longFilename;
    docs[0].scan.status = 'processing';
    await p.reload(); await p.getByText('Scanning…', { exact: true }).waitFor();
    docs[0].scan.status = 'ready';
    await p.getByText('Ready to review', { exact: true }).waitFor();
    await button('Review receipt').waitFor();
    assert.equal(await button('Scan again').count(), 0);
    await p.emulateMedia({ colorScheme: 'dark' }); await p.setViewportSize({ width: 320, height: 740 });
    await p.getByRole('heading', { name: /Receipts/ }).scrollIntoViewIfNeeded();
    await p.evaluate(() => {
      for (const el of document.querySelectorAll('[dir="auto"]')) {
        const style = getComputedStyle(el);
        el.style.fontSize = `${parseFloat(style.fontSize) * 1.5}px`;
        el.style.lineHeight = `${parseFloat(style.lineHeight) * 1.5}px`;
      }
    });
    await button(`Open ${longFilename}`).scrollIntoViewIfNeeded();
    await p.screenshot({ path: output + '/receipt-large-text-dark-narrow.png' });
    assert(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    canScan = false; await p.reload();
    await p.getByText('Scanning is unavailable. You can still attach receipts.', { exact: true }).waitFor();
    await button(`Receipt options for ${longFilename}`).click();
    await button('Open receipt').waitFor(); assert.equal(await button('Scan again').count(), 0);
    await button('Cancel').click();
    assert.deepEqual(errors, []);
    console.log('PASS scan status refresh, long filenames, enlarged text, unavailable scanning, receipt menus, removal retry, rescan access, upload retry, reviewed payment confirmation, exact item splits, manual fallback and later attachments');
    await context.close();
  } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
