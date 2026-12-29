import { assert, browserTests, dates } from '../lib/app.mjs';
import { maker } from './reports-help.mjs';

/*
 * The stand-in feeds say 1 EUR = 1.25 USD = 0.8 GBP = 11.5 SEK = 160 JPY, and
 * a bitcoin is 50000 EUR. In pounds: 1 GBP = 1.5625 USD = 1.25 EUR, and a
 * bitcoin is 40000 GBP.
 */
const app = browserTests('rates', {
    seed: async (api) => {
        const make = maker(api);
        await api.put('/api/settings', { default_currency: 'GBP' });
        const pounds = await make.account('Pounds', { openingBalance: 1000 });
        const dollars = await make.account('Dollars', { currency: 'USD', openingBalance: 312.5 });
        const euros = await make.account('Euros', { currency: 'EUR', openingBalance: 50 });
        const coins = await make.account('Coins', { type: 'cryptocurrency', currency: 'BTC', openingBalance: 0.005 });
        const food = await make.category('Food');
        await make.tx(pounds, dates.today(), -30, 'Lunch', { categoryId: food.id });
        await make.tx(dollars, dates.today(), -31.25, 'Diner', { categoryId: food.id });
        return { pounds, dollars, euros, coins, food };
    },
});

const rate = (code) => app.page.locator(`.rate-card[data-currency="${code}"]`);
const value = async (code) => (await rate(code).locator('.rate-value').innerText()).replace(/\s+/g, ' ').trim();
const count = (what) => app.text(`#rates-${what}-count`).then(Number);

app.feature('fetch the latest rates and read them', ['rates.view'], async ({ view, click, toast, api, shot }) => {
    await view('exchange-rates');
    await click('#refresh-rates-btn');
    await toast(/rates refreshed/);
    assert.equal(await value('USD'), '1 GBP = 1.56 USD');
    assert.equal(await value('EUR'), '1 GBP = 1.25 EUR');
    assert.equal(await value('SEK'), '1 GBP = 14.38 SEK');
    assert.match(await value('JPY'), /^1 GBP = 200 JPY$/);
    assert.match(await value('BTC'), /^1 GBP = 0\.0000250* BTC$/);
    assert.match(await value('KES'), /No rate available/);
    assert.equal(await rate('GBP').count(), 0, 'not the base currency itself');
    assert.equal(await count('total'), await app.$('.rate-card').count());
    assert.equal(await count('manual'), 0);
    assert.equal((await api.get('/api/exchange-rates/latest')).baseCurrency, 'GBP');
    await shot('all');
});

app.feature('filter the rates', ['rates.view'], async ({ view, page }) => {
    await view('exchange-rates');
    const shown = () => page.locator('.rate-card').evaluateAll((cards) => cards.filter((c) => c.checkVisibility()).map((c) => c.dataset.currency));
    const pick = (filter) => page.locator(`.exchange-rates-tabs [data-filter="${filter}"]`).click();
    const all = await shown();
    await pick('crypto');
    const crypto = await shown();
    assert.ok(crypto.includes('BTC') && !crypto.includes('USD'));
    await pick('fiat');
    const fiat = await shown();
    assert.ok(fiat.includes('USD') && !fiat.includes('BTC'));
    assert.equal(fiat.length + crypto.length, all.length);
    await pick('no-rate');
    const none = await shown();
    assert.ok(none.includes('KES') && !none.includes('USD'));
    assert.equal(none.length, all.length - await count('auto'), 'every other one has an automatic rate');
    await pick('manual');
    assert.deepEqual(await shown(), []);
    await pick('all');
    assert.deepEqual(await shown(), all);
});

app.feature('convert an amount', ['rates.view'], async ({ api }) => {
    const convert = (from, to, amount) => api.get(`/api/exchange-rates/convert?from=${from}&to=${to}&amount=${amount}`);
    assert.equal((await convert('GBP', 'USD', 100)).convertedAmount, 156.25);
    assert.equal((await convert('USD', 'EUR', 10)).convertedAmount, 8);
    assert.equal((await convert('GBP', 'GBP', 12.34)).convertedAmount, 12.34);
    assert.equal((await convert('BTC', 'GBP', 0.5)).convertedAmount, 20000);
});

const startTransfer = async (from, to, amount) => {
    const { page, view, click, settle } = app;
    await view('transactions');
    await click('#add-transaction-btn');
    await page.locator('#transaction-type-toggle').getByText('Transfer', { exact: true }).click();
    await page.selectOption('#transaction-account', String(from.id));
    await page.selectOption('#transfer-to-account', String(to.id));
    await page.locator('#transaction-amount').fill(String(amount));
    await page.locator('#transaction-amount').press('Tab');
    await settle(700);
    const got = await page.inputValue('#transfer-dest-amount');
    await page.locator('#transaction-modal .cancel-btn').first().click();
    return Number(got);
};

app.feature('a transfer between currencies fills in what arrives', ['rates.view'], async ({ data }) => {
    assert.equal(await startTransfer(data.pounds, data.dollars, 100), 156.25);
});

app.feature('a transfer into a coin keeps all its decimals', ['rates.view'], async ({ data }) => {
    assert.equal(await startTransfer(data.pounds, data.coins, 100), 0.0025, '£100 at £40,000 a bitcoin');
});

/** What the dashboard and the accounts page say everything is worth */
const worth = async () => {
    await app.open('dashboard');
    const hero = await app.text('#hero-net-worth-value');
    const spent = await app.text('#hero-expenses-value');
    await app.view('accounts');
    return { hero, spent, page: await app.text('#summary-net-worth') };
};

app.feature('totals add every currency up in pounds', ['rates.mixed'], async ({ api, text, view, shot }) => {
    // 970 + $281.25 (180) + EUR 50 (40) + 0.005 bitcoin (200)
    const total = await worth();
    assert.equal(total.hero, '£1,390.00');
    assert.equal(total.page, '£1,390.00');
    assert.equal(total.spent, '£50.00', '30 and $31.25');
    assert.equal(await text('#summary-total-assets'), '£1,390.00');
    assert.equal((await api.get('/api/net-worth/current')).netWorth, 1390);
    await view('dashboard');
    await shot('dashboard');
});

app.feature('set your own rate, change it and take it off', ['rates.manual', 'rates.mixed'], async ({ page, view, click, toast, confirm, api, open }) => {
    await view('exchange-rates');
    await rate('USD').locator('.set-manual-rate-btn').click();
    assert.match(await app.text('#manual-rate-modal'), /USD — US Dollar.*1 GBP =/i);
    await click('#manual-rate-save-btn');
    await toast(/enter a rate/);
    await page.locator('#manual-rate-value').fill('0');
    await click('#manual-rate-save-btn');
    await toast(/positive number/);
    await page.locator('#manual-rate-value').fill('');
    await page.locator('#manual-rate-value').pressSequentially('2,5');
    await click('#manual-rate-save-btn');
    await toast(/Manual rate set for USD/);
    assert.equal(await value('USD'), '1 GBP = 2.50 USD', 'a decimal comma is a point');
    assert.equal(await count('manual'), 1);

    await rate('USD').locator('.edit-manual-rate-btn').click();
    assert.equal(Number(await page.inputValue('#manual-rate-value')), 2.5);
    await page.locator('#manual-rate-value').fill('2');
    await click('#manual-rate-save-btn');
    await toast(/Manual rate set/);
    // $281.25 at 2 is 140.63, so 970 + 140.625 + 40 + 200
    let total = await worth();
    assert.equal(total.hero, '£1,350.63');
    assert.equal(total.page, '£1,350.63');
    assert.equal(total.spent, '£45.63', '30 and $31.25 at 2');

    await open('exchange-rates');
    await page.locator('.exchange-rates-tabs [data-filter="manual"]').click();
    assert.equal(await page.locator('.rate-card:visible').count(), 1);
    await rate('USD').locator('.remove-manual-rate-btn').click();
    assert.match(await confirm(false), /USD/);
    assert.equal(await value('USD'), '1 GBP = 2.00 USD');
    await rate('USD').locator('.remove-manual-rate-btn').click();
    await confirm();
    await toast(/Manual rate removed/);
    assert.equal(await value('USD'), '1 GBP = 1.56 USD');
    assert.equal(Object.keys((await api.get('/api/exchange-rates')).manualRates).length, 0);
    total = await worth();
    assert.equal(total.hero, '£1,390.00');
});

app.feature('a transfer uses your own rate', ['rates.manual'], async ({ data, api }) => {
    await api.post('/api/exchange-rates/manual', { currency: 'USD', rate: '2' });
    try {
        assert.equal(await startTransfer(data.pounds, data.dollars, 100), 200);
    } finally {
        await api.del('/api/exchange-rates/manual/USD');
    }
});

app.feature('a currency without a rate can be given one', ['rates.manual', 'rates.mixed'], async ({ api, view, click, toast, page }) => {
    const shillings = await maker(api).account('Shillings', { currency: 'KES', openingBalance: 1700 });
    try {
        assert.equal((await worth()).hero, '£1,390.00', 'not counted as pounds');
        await view('exchange-rates');
        await rate('KES').locator('.set-manual-rate-btn').click();
        await page.locator('#manual-rate-value').fill('170');
        await click('#manual-rate-save-btn');
        await toast(/Manual rate set for KES/);
        assert.equal((await worth()).hero, '£1,400.00');
    } finally {
        await api.del(`/api/accounts/${shillings.id}`);
        await api.del('/api/exchange-rates/manual/KES');
    }
});

app.feature('rates that make no sense are refused', ['rates.manual'], async ({ api }) => {
    for (const body of [{ currency: 'GBP', rate: '2' }, { currency: 'EUR', rate: '2' }, { currency: 'XXQ', rate: '2' }, { currency: 'USD', rate: '-1' }, { currency: 'USD', rate: 'lots' }, { currency: 'USD' }]) {
        assert.equal((await api.post('/api/exchange-rates/manual', body, { raw: true })).status, 400, JSON.stringify(body));
    }
});
