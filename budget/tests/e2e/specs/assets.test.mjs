import { assert, browserTests, dates } from '../lib/app.mjs';

const app = browserTests('assets', {
    seed: (api) => api.post('/api/accounts', { name: 'Everyday', type: 'checking', currency: 'GBP', balance: 1000 }),
});

const card = (name) => app.$('.asset-card', { hasText: name });
const asset = async (name) => (await app.api.get('/api/assets')).find((a) => a.name === name);
const chart = (name) => app.page.evaluate((n) => {
    const c = window.budgetApp.charts[n];
    return { labels: c.data.labels, data: c.data.datasets[0].data };
}, name);

/** Fill in the asset box; what isn't named stays as it is. */
async function fill({ type, currency, 'purchase-date': date, ...rest }) {
    if (type) await app.$('#asset-type').selectOption(type);
    if (currency) await app.$('#asset-currency').selectOption(currency);
    if (date !== undefined) await app.setDate('#asset-purchase-date', date);
    for (const [key, value] of Object.entries(rest)) await app.$(`#asset-${key}`).fill(value);
}

async function openAsset(name) {
    await app.open('assets');
    await card(name).locator('.asset-view-btn').click();
    await app.$('#asset-details-view').waitFor();
    await app.settle();
}

async function setValue(value, date) {
    await app.click('#update-value-btn');
    await app.setDate('#asset-value-date', date);
    await app.$('#asset-value-amount').fill(value);
    await app.click('#asset-value-form [type=submit]');
    await app.toast('Value updated');
    await app.settle();
}

app.feature('an asset of each type is added and counted in the total', ['assets.manage'], async ({ $, view, click, toast, text, api, shot }) => {
    await view('assets');
    await click('#empty-assets-add-btn');
    await click('#asset-form [type=submit]');
    assert.ok(await $('#asset-modal').isVisible(), 'a name is needed');
    await fill({ name: 'Cottage', type: 'real_estate', currency: 'GBP', 'current-value': '200000', 'purchase-price': '160000', 'purchase-date': dates.inMonth(-30, 5), 'annual-change-rate': '3', description: 'By the sea' });
    await click('#asset-form [type=submit]');
    await toast('Asset added');
    for (const [type, name, value] of [['vehicle', 'Old van', '8000'], ['jewelry', 'Ring', '1500.50'], ['collectibles', 'Stamps', '99.50'], ['other', 'Piano', '']]) {
        await click('#add-asset-btn');
        await fill({ name, type, currency: 'GBP', 'current-value': value });
        await click('#asset-form [type=submit]');
        await toast('Asset added');
    }
    assert.equal((await api.get('/api/assets')).length, 5);
    // 200,000 + 8,000 + 1,500.50 + 99.50
    assert.equal(await text('#assets-total-worth'), '£209,600.00');
    assert.equal(await text('#assets-count'), '5');
    // 200,000 × 1.03^10 = 268,783.28; the rest stay as they are
    assert.equal(await text('#assets-projected-value'), '£278,383.28');
    const cottage = await card('Cottage').innerText();
    for (const part of ['Real Estate', '£200,000.00', '+3.0%/yr', 'Purchased at £160,000.00', 'By the sea']) assert.ok(cottage.toLowerCase().includes(part.toLowerCase()), `${part} in ${cottage}`);
    assert.ok((await card('Piano').innerText()).includes('--'));
    await shot('list');
});

app.feature('details show gain, rate and the ten-year projection', ['assets.values'], async ({ text, api, shot }) => {
    await openAsset('Cottage');
    assert.equal(await text('#asset-detail-value'), '£200,000.00');
    assert.equal(await text('#asset-detail-gain-loss'), '+£40,000.00 (+25.0%)');
    assert.equal(await text('#asset-detail-rate'), '+3.0%/year');
    assert.equal(await text('#asset-detail-projected'), '£268,783.28');
    assert.equal(await text('#asset-detail-snapshots'), '1');
    const projected = await chart('assetProjection');
    const year = new Date().getFullYear();
    assert.deepEqual(projected.labels, Array.from({ length: 11 }, (_, i) => String(year + i)));
    assert.deepEqual(projected.data.slice(0, 3), [200000, 206000, 212180]);
    const { id } = await asset('Cottage');
    const shown = await api.get(`/api/assets/${id}`);
    assert.equal(shown.name, 'Cottage');
    await shot('details');
});

app.feature('a new value is kept with its date, and the newest one counts', ['assets.values'], async ({ text, click, api }) => {
    await openAsset('Old van');
    await setValue('7200', dates.today());
    assert.equal(await text('#asset-detail-value'), '£7,200.00');
    // What it was worth earlier fills in the history, no more
    await setValue('9000', dates.day(-20));
    assert.equal((await chart('assetValue')).data[0], 9000);
    assert.equal(await text('#asset-detail-value'), '£7,200.00', 'an older value is not the current one');
    await click('#back-to-assets-btn');
    assert.equal(await text('#assets-total-worth'), '£208,800.00');
    const { history, change } = await api.get('/api/assets/value-history?days=30');
    assert.equal(history.length, 31);
    assert.deepEqual([history[0].totalValue, history[15].totalValue, history.at(-1).totalValue], [0, 9000, 208800]);
    assert.equal(change.amount, 208800);
});

app.feature('two values on one day are one point, the later one', ['assets.values'], async () => {
    await openAsset('Ring');
    await setValue('1600', dates.today());
    const line = await chart('assetValue');
    assert.deepEqual([line.labels, line.data], [[dates.today()], [1600]]);
});

app.feature('a value removed through the API is not the current one any more', ['assets.values'], async ({ api }) => {
    const { id } = await asset('Stamps');
    const wrong = await api.post(`/api/assets/${id}/snapshots`, { value: 9950, date: dates.today() });
    await api.del(`/api/assets/snapshots/${wrong.id}`);
    assert.deepEqual((await api.get(`/api/assets/${id}/snapshots`)).map((s) => Number(s.value)), [99.5]);
    assert.equal(Number((await asset('Stamps')).currentValue), 99.5, 'the value goes back to the one that is left');
});

app.feature('a value typed wrong is removed on the page', ['assets.values'], async ({ $, text, click, confirm, toast, settle, shot }) => {
    await openAsset('Old van');
    const listed = async () => (await $('#asset-values-body tr').allInnerTexts()).map((s) => s.replace(/\s+/g, ' ').trim());
    const before = await listed();
    await setValue('72000', dates.today());
    assert.equal(await text('#asset-detail-value'), '£72,000.00');
    assert.equal((await listed()).length, before.length + 1);
    assert.match((await listed())[0], /£72,000\.00/, 'the newest first');
    await $('#asset-values-section').scrollIntoViewIfNeeded();
    await shot('values');

    await $('#asset-values-body .delete-asset-value-btn').first().click();
    await confirm(false);
    assert.equal((await listed()).length, before.length + 1);
    await $('#asset-values-body .delete-asset-value-btn').first().click();
    assert.match(await confirm(), /Delete the value of £72,000\.00/);
    await toast('Value deleted');
    await settle();
    assert.deepEqual(await listed(), before);
    assert.equal(await text('#asset-detail-value'), '£7,200.00', 'back to the one before');
    assert.equal(await text('#asset-detail-snapshots'), String(before.length));
    await click('#back-to-assets-btn');
    assert.ok((await card('Old van').innerText()).includes('£7,200.00'));
});

app.feature('an asset is edited', ['assets.manage'], async ({ $, click, toast, text, view }) => {
    await view('assets');
    await card('Cottage').locator('.asset-edit-btn').click();
    assert.equal(await $('#asset-current-value').inputValue(), '200000');
    await fill({ name: 'Beach house', 'current-value': '210000', 'annual-change-rate': '-7' });
    await click('#asset-form [type=submit]');
    await toast('Asset updated');
    await app.open('assets');
    const shown = await card('Beach house').innerText();
    assert.ok(shown.includes('£210,000.00') && shown.includes('-7.0%/yr'), shown);
    // 210,000 × 0.93^10 = 101,636.28
    await openAsset('Beach house');
    assert.equal(await text('#asset-detail-projected'), '£101,636.28');
    await click('#asset-edit-detail-btn');
    assert.equal(await $('#asset-annual-change-rate').inputValue(), '-7', 'the rate comes back as it was typed');
    await click('#asset-modal .cancel-btn');
});

app.feature('boxes of an asset can be emptied again', ['assets.manage'], async ({ click, toast, view }) => {
    await view('assets');
    await card('Beach house').locator('.asset-edit-btn').click();
    await fill({ description: '', 'purchase-price': '', 'purchase-date': '', 'annual-change-rate': '' });
    await click('#asset-form [type=submit]');
    await toast('Asset updated');
    const saved = await asset('Beach house');
    assert.deepEqual([saved.description || '', saved.purchasePrice, saved.purchaseDate || null, saved.annualChangeRate], ['', null, null, null]);
});

app.feature('bad values are refused', ['assets.manage'], async ({ $, click, view, toast, api }) => {
    await view('assets');
    await click('#add-asset-btn');
    await fill({ name: 'Boat', type: 'other', 'current-value': '5', 'annual-change-rate': '150' });
    app.expectHttp(400, '/api/assets');
    await click('#asset-form [type=submit]');
    await toast(/rate/i);
    assert.ok(await $('#asset-modal').isVisible());
    await click('#asset-modal .cancel-btn');
    assert.equal((await api.get('/api/assets')).length, 5);
});

app.feature('an asset is deleted after asking', ['assets.manage'], async ({ view, confirm, toast, text }) => {
    await view('assets');
    await card('Piano').locator('.asset-delete-btn').click();
    await confirm(false);
    assert.ok(await asset('Piano'));
    await card('Piano').locator('.asset-delete-btn').click();
    await confirm();
    await toast('Asset deleted');
    assert.equal(await text('#assets-count'), '4');
    assert.equal(await asset('Piano'), undefined);
});

app.feature('an asset in a currency without a rate is left out of the total, and it says so', ['assets.manage'], async ({ api, text }) => {
    const before = (await api.get('/api/assets/summary')).totalAssetWorth;
    await api.post('/api/assets', { name: 'Island plot', type: 'real_estate', currency: 'XPF', currentValue: 1000000 });
    const summary = await api.get('/api/assets/summary');
    if (!summary.unconvertedCurrencies) return; // the feed has a rate for it
    await app.open('assets');
    assert.equal(summary.totalAssetWorth, before);
    assert.ok((await text('#assets-conversion-warning')).includes('XPF'));
});
