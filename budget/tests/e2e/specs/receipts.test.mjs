import { assert, browserTests, dates } from '../lib/app.mjs';
import { fakeRequests, occ } from '../lib/server.mjs';

// Which service reads receipts is the administrator's choice, so these run as them
const app = browserTests('receipts', {
    admin: true,
    seed: async (api) => {
        await api.post('/api/setup/factory-reset', { confirmed: true });
        await api.post('/api/setup/initialize');
        await api.put('/api/admin/settings', { ocr: { provider: 'none', apiKey: '' } });
        await api.put('/api/settings', { default_currency: 'GBP' });
        const account = await api.post('/api/accounts', { name: 'Wallet', type: 'cash', currency: 'GBP', balance: 100 });
        const food = (await api.get('/api/categories')).find((c) => c.name === 'Groceries');
        await api.post('/api/import-rules', { name: 'Milk', pattern: 'milk', field: 'description', matchType: 'contains', categoryId: food.id, priority: 1 });
        return { account, food };
    },
});

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const photo = { name: 'receipt.png', mimeType: 'image/png', buffer: PNG };
const provider = async (id, fields = {}) => {
    await app.view('settings');
    await app.$('#setting-ocr-provider').selectOption(id);
    for (const [field, value] of Object.entries(fields)) await app.$(`#setting-ocr-${field}`).fill(value);
    await app.$('#setting-ocr-save').click();
    await app.toast(/./);
    await app.open('transactions');
};
const newTransaction = async () => {
    await app.click('#add-transaction-btn');
    await app.page.locator('#transaction-extras').evaluate((e) => { e.open = true; });
};

app.feature('no provider: scanning is not offered', ['receipts.providers'], async ({ $, view }) => {
    await view('transactions');
    await newTransaction();
    assert.equal(await $('#transaction-scan-group').isVisible(), false);
    await $('#transaction-modal .cancel-btn').first().click();
});

app.feature('a custom endpoint: only the image is sent, and the key is kept secret', ['receipts.providers', 'settings.admin'], async ({ $, view }) => {
    await provider('custom', { endpoint: 'https://ocr.test/v1', model: 'reader-1', 'api-key': 'top-secret-key' });
    assert.ok(!JSON.stringify(await app.api.get('/api/admin/settings')).includes('top-secret-key'));
    const since = Math.floor(Date.now() / 1000) - 1;
    await newTransaction();
    await $('#transaction-scan-input').setInputFiles(photo);
    await $('#transaction-scan-result').waitFor();
    const sent = (await fakeRequests(since)).filter((r) => r.host === 'ocr.test');
    assert.deepEqual(sent.map((r) => [r.path, r.auth]), [['/v1/chat/completions', 'Bearer top-secret-key']]);
    assert.ok(sent[0].body.includes('reader-1') && !sent[0].body.includes('Wallet'));
    await $('#transaction-modal .cancel-btn').first().click();
    await view('settings');
});

app.feature('scan fills the form, splits by item and files the receipt', ['receipts.scan'], async ({ $, data, click }) => {
    await app.open('transactions');
    await newTransaction();
    await $('#transaction-scan-input').setInputFiles(photo);
    await $('.receipt-scan-split-btn').waitFor();
    assert.equal(await $('#transaction-amount').inputValue(), '7.50');
    assert.equal(await $('#transaction-vendor').inputValue(), 'Fake Grocer');
    await $('#transaction-account').selectOption(String(data.account.id));
    await $('.receipt-scan-split-btn').click();
    await click('#transaction-form [type=submit]');
    const row = (await app.api.get(`/api/transactions?accountId=${data.account.id}`)).transactions[0];
    assert.deepEqual([row.date, Number(row.amount), row.type, row.vendor], [dates.day(-1), 7.5, 'debit', 'Fake Grocer']);
    const parts = await app.api.get(`/api/transactions/${row.id}/splits`);
    assert.deepEqual(parts.map((p) => [p.description, Number(p.amount), p.categoryId]).sort(), [['Bread', 5, null], ['Milk', 2.5, data.food.id]], 'the rule for milk picked its category');
    assert.equal((await app.api.get(`/api/transactions/${row.id}/attachments`)).length, 1);
    assert.equal(Number((await app.api.get(`/api/accounts/${data.account.id}`)).balance), 92.5);
});

app.feature('a failing provider says so and leaves the form usable', ['receipts.providers'], async ({ $ }) => {
    for (const [key, says] of [['fail-key', /could not be read/i], ['quota-key', /quota/i]]) {
        await provider('custom', { endpoint: 'https://ocr.test/v1', model: 'reader-1', 'api-key': key });
        await newTransaction();
        app.expectHttp(key === 'fail-key' ? 422 : 429, 'receipt');
        await $('#transaction-scan-input').setInputFiles(photo);
        await $('#transaction-modal, .budget-toast', { hasText: says }).first().waitFor();
        await $('#transaction-amount').fill('1.00');
        await $('#transaction-modal .cancel-btn').first().click();
    }
});

app.feature('the hosted relay, Nextcloud AI, and off again', ['receipts.providers'], async ({ $, view, page }) => {
    await app.api.put('/api/admin/settings', { ocr: { apiKey: '' } });
    await app.open('settings');
    await view('settings');
    await $('#setting-ocr-provider').selectOption('relay');
    assert.ok(await $('#setting-ocr-plan').isVisible());
    await provider('relay', { 'api-key': 'licence' });
    await newTransaction();
    await $('#transaction-scan-input').setInputFiles(photo);
    await $('.receipt-scan-split-btn').waitFor();
    await $('#transaction-modal .cancel-btn').first().click();
    await view('settings');
    const tab = page.context().waitForEvent('page');
    await $('#setting-ocr-portal-btn').click();
    await (await tab).close();
    await $('#setting-ocr-provider').selectOption('nextcloud');
    assert.match(await app.text('#setting-ocr-provider-hint'), /./, 'says this server has no AI for it');
    await $('#setting-ocr-provider').selectOption('none');
    await $('#setting-ocr-save').click();
    await app.toast(/./);
});

app.feature('the occ command shows and changes the provider', ['occ.commands'], async () => {
    await app.api.put('/api/admin/settings', { ocr: { provider: 'none', apiKey: '' } });
    assert.match(await occ('budget:ocr'), /provider:\s+none/);
    assert.match(await occ('budget:ocr', 'set', '--provider=custom', '--endpoint=https://ocr.test/v1', '--model=m', '--api-key=shh'), /usable:\s+yes/);
    assert.ok(!(await occ('budget:ocr')).includes('shh'));
    await assert.rejects(occ('budget:ocr', 'set', '--endpoint=not a url'), /valid/);
    await occ('budget:ocr', 'set', '--provider=none', '--api-key=');
    assert.match(await occ('budget:ocr'), /api key:\s+not set/);
});
