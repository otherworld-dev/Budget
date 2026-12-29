import { deflateSync } from 'node:zlib';
import { assert, browserTests, dates } from '../lib/app.mjs';

const app = browserTests('transactions-links', {});

/** A small plain PNG. */
const png = () => {
    const table = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
    const crc = (b) => { let c = 0xffffffff; for (const x of b) c = table[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
    const chunk = (type, data) => {
        const body = Buffer.concat([Buffer.from(type), data]);
        const out = Buffer.alloc(body.length + 8);
        out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(crc(body), body.length + 4);
        return out;
    };
    const head = Buffer.from([0, 0, 0, 20, 0, 0, 0, 20, 8, 2, 0, 0, 0]);
    const pixels = Buffer.alloc(20 * 61, 200);
    for (let y = 0; y < 20; y++) pixels[y * 61] = 0;
    return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(pixels)), chunk('IEND', Buffer.alloc(0))]);
};
const receipt = (name = 'receipt.png') => ({ name, mimeType: 'image/png', buffer: png() });

let made = 0;
/** Two accounts of £500, used by one test only. */
const pair = async () => {
    const out = {};
    for (const side of ['from', 'to']) {
        const acc = await app.api.post('/api/accounts', { name: `${side} ${++made}`, type: 'checking', balance: 500, currency: 'GBP' });
        out[side] = acc.id;
        out[`${side}Name`] = acc.name;
    }
    out.balances = async () => [(await app.api.get(`/api/accounts/${out.from}`)).balance, (await app.api.get(`/api/accounts/${out.to}`)).balance];
    return out;
};
const add = async (accountId, amount, type, description, date = dates.day(-2)) => (await app.api.post('/api/transactions', { accountId, date, amount, type, description })).id;
const get = (id) => app.api.get(`/api/transactions/${id}`);
const line = (id) => app.page.locator(`#transactions-table tr[data-transaction-id="${id}"]`);
const menu = async (id, item) => { await line(id).locator('.more-actions-btn').click(); await app.page.locator(`.action-menu-fixed .transaction-${item}-btn`).click(); await app.settle(); };
const pick = (selector, value) => app.page.locator(selector).selectOption(String(value), { force: true });
const save = () => app.click('#transaction-form [type="submit"]');
/** Take every row out of the way of the scan for transfers. */
const clear = async () => {
    const { transactions } = await app.api.get('/api/transactions?limit=500');
    if (transactions.length) await app.api.post('/api/transactions/bulk-delete', { ids: transactions.map((t) => t.id) });
};

app.feature('move money between two accounts', ['transactions.transfer'], async ({ page, $, open, click, toast, api, shot }) => {
    const p = await pair();
    await open('transactions');
    await click('#add-transaction-btn');
    await click('#transaction-type-toggle [data-value="transfer"]');
    await page.fill('#transaction-amount', '120.50');
    await pick('#transaction-account', p.from);
    await page.fill('#transaction-description', 'To savings');
    await save();
    assert.ok(await $('#transaction-modal').isVisible(), 'it needs the other account');
    await pick('#transfer-to-account', p.to);
    await shot('transfer');
    await save();
    await toast('Transfer created successfully');
    await app.settle();
    assert.deepEqual(await p.balances(), [379.5, 620.5]);
    const rows = (await api.get('/api/transactions?search=To%20savings')).transactions;
    assert.equal(rows.length, 2);
    assert.equal(rows[0].linkedTransactionId, rows[1].id);
    assert.equal(rows[1].linkedTransactionId, rows[0].id);
    await open('transactions');
    assert.ok(await line(rows[0].id).locator('.linked-indicator').isVisible());
});

app.feature('a transfer keeps its receipt and stays out of the forecast when told to', ['transactions.transfer', 'transactions.receipts'], async ({ page, $, open, click, toast, api }) => {
    const p = await pair();
    await open('transactions');
    await click('#add-transaction-btn');
    await click('#transaction-type-toggle [data-value="transfer"]');
    await page.fill('#transaction-amount', '15');
    await pick('#transaction-account', p.from);
    await pick('#transfer-to-account', p.to);
    await page.fill('#transaction-description', 'With paper');
    await click('#transaction-extras > summary');
    await page.setInputFiles('#attachment-file-input', receipt());
    await app.settle();
    await $('#transaction-excluded-from-forecast').check();
    await save();
    await toast('Transfer created successfully');
    await app.settle();
    const legs = (await api.get('/api/transactions?search=With%20paper')).transactions;
    const receipts = (await Promise.all(legs.map((t) => api.get(`/api/transactions/${t.id}/attachments`)))).flat();
    assert.deepEqual([receipts.length, legs.map((t) => !!t.excludedFromForecast)], [1, [true, true]]);
});

app.feature('find the other side of a transfer, link it and unlink it', ['transactions.match'], async ({ page, $, open, toast, confirm, shot, api }) => {
    const p = await pair();
    const out = await add(p.from, 77, 'debit', 'Sent');
    const back = await add(p.to, 77, 'credit', 'Received', dates.day(-1));
    const other = await add(p.to, 78, 'credit', 'Not this');
    assert.deepEqual((await api.get(`/api/transactions/${out}/matches`)).matches.map((m) => m.id), [back]);
    await open('transactions');
    await menu(out, 'match');
    await shot('matching');
    assert.equal(await $(`#matching-modal .link-match-btn[data-target-id="${other}"]`).count(), 0);
    await $(`#matching-modal .link-match-btn[data-target-id="${back}"]`).click();
    await toast('Transactions linked as transfer');
    await app.settle();
    assert.equal((await get(out)).linkedTransactionId, back);
    assert.ok(await line(out).locator('.linked-indicator').isVisible());
    assert.deepEqual(await p.balances(), [423, 655], 'linking moves no money');
    await menu(out, 'unlink');
    if (await page.locator('.budget-dialog').count()) await confirm();
    await toast('Transaction unlinked');
    await app.settle();
    assert.deepEqual([(await get(out)).linkedTransactionId, (await get(back)).linkedTransactionId], [null, null]);
    assert.equal(await line(out).locator('.linked-indicator').count(), 0);
});

app.feature('turn a transaction into a transfer', ['transactions.transfer', 'transactions.match'], async ({ open, toast, click }) => {
    const p = await pair();
    const out = await add(p.from, 60, 'debit', 'Topped up');
    await open('transactions');
    await menu(out, 'match');
    await pick('#matching-convert-account', p.to);
    await click('#matching-convert-btn');
    await toast('Transfer created and linked');
    const leg = await get((await get(out)).linkedTransactionId);
    assert.deepEqual([leg.accountId, leg.type, leg.amount, leg.date], [p.to, 'credit', 60, dates.day(-2)]);
    assert.deepEqual(await p.balances(), [440, 560]);
});

app.feature('match all: exact pairs by themselves, the rest to choose', ['transactions.match'], async ({ page, $, open, click, text, toast, shot }) => {
    await clear();
    const p = await pair();
    const one = await add(p.from, 31, 'debit', 'Single out');
    const oneIn = await add(p.to, 31, 'credit', 'Single in');
    const two = await add(p.from, 45, 'debit', 'Choice out');
    const inA = await add(p.to, 45, 'credit', 'Choice A');
    const inB = await add(p.to, 45, 'credit', 'Choice B');
    await open('transactions');
    const scan = async () => { await click('#transactions-view .header-menu-toggle'); await click('#bulk-match-btn'); };
    await scan();
    await click('#start-scan-btn');
    await page.locator('#auto-matched-count').waitFor();
    await app.settle();
    await shot('match-all');
    assert.equal(await text('#auto-matched-count'), '1');
    assert.equal((await get(one)).linkedTransactionId, oneIn);
    await page.locator(`#needs-review-list input[value="${inB}"]`).first().check();
    await page.locator(`.link-selected-btn[data-tx-id="${two}"]`).click();
    await toast(/linked/i);
    await app.settle();
    assert.equal((await get(two)).linkedTransactionId, inB);
    assert.equal((await get(inA)).linkedTransactionId, null);
    await page.locator(`.undo-match-btn[data-tx-id="${one}"]`).click();
    await toast('Match undone');
    assert.equal((await get(one)).linkedTransactionId, null);
    await click('#bulk-match-close-btn');
});

app.feature('match all can be used twice, and looks at the same day only when asked', ['transactions.match'], async ({ page, $, open, click, toast, text }) => {
    await clear();
    const p = await pair();
    const far = await add(p.from, 12, 'debit', 'Day one', dates.day(-6));
    await add(p.to, 12, 'credit', 'Day two', dates.day(-5));
    await open('transactions');
    const start = async (days, mode) => {
        await click('#transactions-view .header-menu-toggle');
        await click('#bulk-match-btn');
        await $('#match-date-window').fill(String(days));
        await page.locator(`input[name="match-mode"][value="${mode}"]`).check({ force: true });
        assert.ok(await $('#start-scan-btn').isVisible(), 'there is a button to scan with');
        await click('#start-scan-btn');
        await app.settle();
    };
    await start(0, 'auto');
    assert.equal((await get(far)).linkedTransactionId, null, 'a day apart is not the same day');
    await click('#bulk-match-close-btn');
    await start(3, 'review');
    assert.equal((await get(far)).linkedTransactionId, null, 'nothing is linked before it is confirmed');
    await click('#confirm-selected-btn');
    await toast('Linked 1 pair');
    assert.notEqual((await get(far)).linkedTransactionId, null);
    assert.equal(await text('#auto-matched-count'), '1');
});

app.feature('link the ticked rows as transfers to one account', ['transactions.bulk-link'], async ({ page, $, open, click, text, api }) => {
    await clear();
    const p = await pair();
    const there = await add(p.from, 21, 'debit', 'Has a side');
    const side = await add(p.to, 21, 'credit', 'The side');
    const lone = await add(p.from, 22, 'debit', 'Has none');
    const left = await add(p.from, 23, 'debit', 'Not ticked');
    await open('transactions');
    for (const id of [there, lone]) await page.locator(`.transaction-checkbox[data-transaction-id="${id}"]`).check();
    await click('#bulk-actions-btn');
    await click('#bulk-transfer-btn');
    const offered = await $('#bulk-transfer-account').innerText();
    assert.ok(!offered.includes(p.fromName) && offered.includes(p.toName));
    await pick('#bulk-transfer-account', p.to);
    await pick('#bulk-transfer-mode', 'match');
    await click('#bulk-transfer-submit-btn');
    assert.match(await text('#bulk-transfer-result'), /1 linked.*0 other sides created.*1 skipped/);
    await click('#bulk-transfer-close-btn');
    assert.equal((await get(there)).linkedTransactionId, side);
    assert.deepEqual(await p.balances(), [434, 521]);

    await page.locator(`.transaction-checkbox[data-transaction-id="${lone}"]`).check();
    if (!await $('#bulk-transfer-btn').isVisible()) await click('#bulk-actions-btn');
    await click('#bulk-transfer-btn');
    await pick('#bulk-transfer-account', p.to);
    await pick('#bulk-transfer-mode', 'create');
    await click('#bulk-transfer-submit-btn');
    assert.match(await text('#bulk-transfer-result'), /1 other side created/);
    await click('#bulk-transfer-close-btn');
    assert.deepEqual(await p.balances(), [434, 543]);
    assert.equal((await get(left)).linkedTransactionId, null);
    // The call an app would make: find and link what is left
    const third = await add(p.to, 23, 'credit', 'Its side');
    await api.post('/api/transactions/bulk-match', { dateWindow: 3 });
    assert.equal((await get(left)).linkedTransactionId, third);
});

app.feature('file a payment under its bill', ['transactions.bill-link'], async ({ page, $, open, click, toast, api, shot, confirm }) => {
    const p = await pair();
    const bill = await api.post('/api/bills', { name: 'Water', amount: 31.4, frequency: 'monthly', dueDay: 5, accountId: p.from, createTransaction: false });
    await api.post('/api/bills', { name: 'Elsewhere', amount: 31.4, frequency: 'monthly', dueDay: 5, accountId: p.to, createTransaction: false });
    const id = await add(p.from, 31.4, 'debit', 'Water board');
    await open('transactions');
    await menu(id, 'link-bill');
    const box = $('#bill-link-modal');
    assert.match(await box.innerText(), /Water[\s\S]*Exact amount/);
    assert.doesNotMatch(await box.innerText(), /Elsewhere/, 'only bills paid from this account');
    await shot('bill');
    // The dialog ignores a click that comes right after it opens
    const choice = box.locator('input[type="radio"]');
    while (!await choice.isChecked()) await choice.click({ force: true });
    await box.locator('.confirm-btn').click();
    await toast('Transaction linked to Water');
    await app.settle();
    assert.equal((await get(id)).billId, bill.id);
    assert.equal((await get(id)).amount, 31.4);
    await menu(id, 'unlink-bill');
    if (await page.locator('.budget-dialog').count()) await confirm();
    await app.settle();
    assert.equal((await get(id)).billId ?? null, null);
});

app.feature('attach a receipt, see it, count it and take it off', ['transactions.receipts'], async ({ page, $, open, click, toast, api, shot, confirm }) => {
    const p = await pair();
    const id = await add(p.from, 5, 'debit', 'Kept paper');
    await open('transactions');
    await line(id).locator('.transaction-edit-btn').click();
    await app.settle();
    if (!await $('#transaction-attachments-list').isVisible()) await click('#transaction-extras > summary');
    await page.setInputFiles('#attachment-file-input', receipt('till roll.png'));
    await app.settle();
    await page.locator('.attachment-item', { hasText: 'Kept paper 5.00.png' }).waitFor();
    await shot('receipt');
    await save();
    await toast('Transaction updated');
    await app.settle();
    const [file] = await api.get(`/api/transactions/${id}/attachments`);
    assert.equal(file.fileName ?? file.name, `${dates.day(-2)} Kept paper 5.00.png`);
    assert.ok(await line(id).locator('.attachment-indicator').isVisible());
    const counts = await api.get('/api/attachments/transaction-ids');
    assert.match(JSON.stringify(counts), new RegExp(`\\b${id}\\b`));

    await line(id).locator('.transaction-edit-btn').click();
    await app.settle();
    if (!await $('.attachment-item').first().isVisible()) await click('#transaction-extras > summary');
    await $('.attachment-remove').first().click();
    if (await page.locator('.budget-dialog').count()) await confirm();
    await app.settle();
    assert.deepEqual(await api.get(`/api/transactions/${id}/attachments`), []);
    await open('transactions');
    assert.equal(await line(id).locator('.attachment-indicator').count(), 0);
});
