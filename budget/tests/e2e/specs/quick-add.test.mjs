import { deflateSync } from 'node:zlib';
import { assert, browserTests, dates } from '../lib/app.mjs';
import { BASE } from '../lib/server.mjs';

const app = browserTests('quick-add', {
    seed: async (api) => {
        const main = await api.post('/api/accounts', { name: 'Purse', type: 'cash', balance: 100, currency: 'GBP' });
        const coins = await api.post('/api/accounts', { name: 'Coins', type: 'cryptocurrency', balance: 1, currency: 'BTC' });
        const shut = await api.post('/api/accounts', { name: 'Shut', type: 'savings', balance: 0, currency: 'GBP' });
        await api.put(`/api/accounts/${shut.id}`, { closed: true });
        const lunch = await api.post('/api/categories', { name: 'Lunch', type: 'expense' });
        const wages = await api.post('/api/categories', { name: 'Wages', type: 'income' });
        return { main: main.id, coins: coins.id, lunch: lunch.id, wages: wages.id };
    },
});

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

const load = async () => { await app.page.goto(`${BASE}/index.php/apps/budget/quick-add`); await app.page.waitForFunction(() => window.OC?.requestToken); await app.settle(); };
const status = (words) => app.page.locator('#qa-status', { hasText: words }).waitFor({ timeout: 8000 });
const save = () => app.click('.qa-submit-btn');
const find = async (words) => (await app.api.get(`/api/transactions?search=${encodeURIComponent(words)}`)).transactions;
const options = (selector) => app.page.locator(`${selector} option`).allInnerTexts();

app.feature('a payment from the quick add page', ['transactions.quick-add'], async ({ page, $, api, data, shot }) => {
    await load();
    assert.equal(await $('#qa-date').inputValue(), dates.today(), 'today is filled in');
    const accounts = (await options('#qa-account')).join('|');
    assert.match(accounts, /Purse/);
    assert.ok(!/Shut/.test(accounts), 'a closed account is not offered');
    assert.deepEqual((await options('#qa-category')).map((o) => o.trim()), ['Uncategorized', 'Lunch']);
    await page.selectOption('#qa-account', String(data.main));
    await page.fill('#qa-amount', '12.35');
    await page.fill('#qa-description', 'Soup and bread');
    await page.fill('#qa-vendor', 'Corner Cafe');
    await page.selectOption('#qa-category', String(data.lunch));
    await page.fill('#qa-notes', 'with Sam');
    await shot('filled');
    await save();
    await status('Transaction saved!');
    const [row, ...rest] = await find('Soup and bread');
    assert.equal(rest.length, 0, 'saved once');
    assert.deepEqual([row.accountId, row.date, row.type, Number(row.amount), row.vendor, row.categoryId, row.notes],
        [data.main, dates.today(), 'debit', 12.35, 'Corner Cafe', data.lunch, 'with Sam']);
    assert.equal((await api.get(`/api/accounts/${data.main}`)).balance, 87.65);
    assert.equal(await $('#qa-description').inputValue(), '', 'ready for the next one');
    assert.equal(await $('#qa-amount').inputValue(), '');
    assert.equal(await $('#qa-date').inputValue(), dates.today());
});

app.feature('income offers the income categories', ['transactions.quick-add'], async ({ page, data }) => {
    await load();
    await page.selectOption('#qa-type', 'credit');
    assert.deepEqual((await options('#qa-category')).map((o) => o.trim()), ['Uncategorized', 'Wages']);
    await page.selectOption('#qa-account', String(data.main));
    await page.fill('#qa-amount', '40');
    await page.fill('#qa-description', 'Odd job');
    await page.selectOption('#qa-category', String(data.wages));
    await save();
    await status('Transaction saved!');
    const [row] = await find('Odd job');
    assert.deepEqual([row.type, Number(row.amount), row.categoryId], ['credit', 40, data.wages]);
    assert.deepEqual((await options('#qa-category')).map((o) => o.trim()), ['Uncategorized', 'Lunch'], 'back to expenses afterwards');
});

app.feature('nothing is saved without a description or an amount', ['transactions.quick-add'], async ({ page, $, data }) => {
    await load();
    await page.selectOption('#qa-account', String(data.main));
    await page.fill('#qa-description', 'No amount');
    await save();
    await page.fill('#qa-amount', '3');
    await page.fill('#qa-description', '   ');
    await save();
    await status('Please fill in all required fields');
    await page.fill('#qa-description', 'Cleared away');
    await page.click('.qa-reset-btn');
    assert.equal(await $('#qa-description').inputValue(), '');
    assert.equal((await find('No amount')).length, 0);
    assert.equal((await find('Cleared away')).length, 0);
});

app.feature('a receipt is attached when the payment is saved', ['transactions.quick-add', 'transactions.receipts'], async ({ page, $, api, data, shot }) => {
    await load();
    await page.locator('#qa-receipt').setInputFiles({ name: 'till.png', mimeType: 'image/png', buffer: png() });
    assert.equal(await $('#qa-receipt-name').innerText(), 'till.png');
    await page.click('#qa-receipt-remove');
    assert.ok(!await $('#qa-receipt-name').isVisible());
    await page.locator('#qa-receipt').setInputFiles({ name: 'till.png', mimeType: 'image/png', buffer: png() });
    await page.locator('#qa-receipt-note', { hasText: 'The photo will be attached when you save.' }).waitFor();
    await shot('receipt');
    await page.selectOption('#qa-account', String(data.main));
    await page.fill('#qa-amount', '4.20');
    await page.fill('#qa-description', 'Stamps');
    // The page never reads the upload's answer, so it counts as loading until
    // the page is left: no save() here, and the page is left at the end
    await page.click('.qa-submit-btn');
    await status('Transaction saved!');
    const [row] = await find('Stamps');
    const files = await api.get(`/api/transactions/${row.id}/attachments`);
    assert.equal(files.length, 1);
    assert.ok(!await $('#qa-receipt-name').isVisible(), 'gone from the form');
    await page.goto('about:blank');
});

app.feature('a small crypto amount', ['transactions.quick-add'], async ({ page, api, data }) => {
    await load();
    await page.selectOption('#qa-account', String(data.coins));
    await page.locator('#qa-amount').pressSequentially('0.00012345');
    await page.fill('#qa-description', 'Coffee in coins');
    await save();
    await status('Transaction saved!');
    assert.equal((await api.get(`/api/accounts/${data.coins}`)).balance, 0.99987655);
});

app.feature('an amount typed with a decimal comma', ['transactions.quick-add'], async ({ page, data }) => {
    await load();
    await page.selectOption('#qa-account', String(data.main));
    await page.locator('#qa-amount').pressSequentially('7,25');
    await page.fill('#qa-description', 'Comma lunch');
    await save();
    await status('Transaction saved!');
    assert.equal(Number((await find('Comma lunch'))[0].amount), 7.25);
});
