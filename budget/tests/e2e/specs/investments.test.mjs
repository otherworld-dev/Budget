import { assert, browserTests, dates } from '../lib/app.mjs';

const app = browserTests('investments', {
    seed: async (api) => {
        const cash = await api.post('/api/accounts', { name: 'Broker cash', type: 'checking', currency: 'GBP', balance: 5000 });
        await api.post('/api/accounts', { name: 'Dollar account', type: 'checking', currency: 'USD', balance: 100 });
        const paid = await api.post('/api/transactions', { accountId: cash.id, date: dates.day(-38), amount: 34, type: 'credit', description: 'DIVIDEND WORLD FUND' });
        return { cash, paid };
    },
});

const balance = async () => Number((await app.api.get('/api/accounts')).find((a) => a.id === app.data.cash.id).balance);
const rowsIn = async () => (await app.api.get(`/api/transactions?accountId=${app.data.cash.id}&limit=100`)).transactions;
const card = (name) => app.$('.investment-card', { hasText: name });
/** A table as the user reads it: one array of cells for each row. */
const table = async (selector) => (await app.$(selector).evaluateAll((rows) => rows.map((r) => [...r.cells].map((c) => c.innerText.replace(/\s+/g, ' ').trim()))));
const facts = async (selector) => Object.fromEntries(await app.$(`${selector} dl > div`).evaluateAll((d) => d.map((e) => [e.querySelector('dt').innerText.trim(), e.querySelector('dd').innerText.trim()])));

async function openPortfolio(name) {
    await app.open('investments');
    await card(name).locator('.asset-view-btn').click();
    await app.$('#investment-details-view').waitFor();
    await app.settle();
}

/** Fill in the transaction box and save it. */
async function trade({ type = 'buy', date, security, cash = 'none', ...fields }, save = true) {
    await app.click('#investment-add-transaction-btn');
    await app.$('#investment-tx-type').selectOption(type);
    await app.setDate('#investment-tx-date', date);
    if (security !== undefined) await app.$('#investment-tx-security').selectOption({ label: security });
    for (const [key, value] of Object.entries(fields)) await app.$(`#investment-tx-${key}`).fill(String(value));
    if (type !== 'split') {
        await app.$('#investment-tx-cash').focus();
        await app.$('#investment-tx-cash').selectOption(cash);
    }
    await app.settle();
    if (save) {
        await app.$('#investment-tx-form [type=submit]').click();
        await app.toast('Transaction added');
        await app.settle();
    }
}

async function setPrice(price, date) {
    await app.click('#investment-holdings [data-action=price]');
    await app.setDate('#investment-price-date', date);
    await app.$('#investment-price-value').fill(price);
    await app.$('#investment-price-form [type=submit]').click();
    await app.toast('Price saved');
    await app.settle();
}

app.feature('a portfolio is added with a cash account in its own currency', ['investments.portfolios'], async ({ $, view, click, toast, text, api, data }) => {
    await view('investments');
    assert.ok(await $('#empty-investments').isVisible());
    await click('#empty-investments-add-btn');
    await click('#investment-portfolio-form [type=submit]');
    assert.ok(await $('#investment-portfolio-modal').isVisible(), 'a name is needed');
    assert.deepEqual(await api.get('/api/investments'), []);

    await $('#investment-portfolio-name').fill('Retirement shares');
    await $('#investment-portfolio-currency').selectOption('USD');
    const offered = () => $('#investment-portfolio-account option').allInnerTexts();
    assert.deepEqual((await offered()).map((o) => o.replace(/ \(.*/, '')), ['None', 'Dollar account']);
    await $('#investment-portfolio-currency').selectOption('GBP');
    assert.deepEqual((await offered()).map((o) => o.replace(/ \(.*/, '')), ['None', 'Broker cash']);
    await $('#investment-portfolio-account').selectOption(String(data.cash.id));
    await $('#investment-portfolio-notes').fill('Kept for later');
    await click('#investment-portfolio-form [type=submit]');
    await toast('Portfolio added');
    // A new portfolio opens by itself
    assert.equal(await text('#investment-detail-name'), 'Retirement shares');
    const overview = await text('#investment-overview');
    assert.ok(overview.includes('Cash account: Broker cash · Kept for later'), overview);
    const [saved] = await api.get('/api/investments');
    assert.deepEqual([saved.currency, saved.accountId, saved.inNetWorth], ['GBP', data.cash.id, true]);
    data.portfolio = saved;
});

app.feature('buying adds the security, its cost with fees and tax, and the money paid', ['investments.trades', 'investments.securities'], async ({ $, click, toast, text, settle, api, data }) => {
    await openPortfolio('Retirement shares');
    await click('#investment-add-transaction-btn');
    await click('#investment-tx-form [type=submit]');
    assert.ok(await $('#investment-tx-modal').isVisible(), 'an empty form is not saved');
    await app.setDate('#investment-tx-date', dates.day(-200));
    await $('#investment-tx-new-name').fill('World Fund');
    await $('#investment-tx-new-isin').fill('US0378331006');
    await $('#investment-tx-new-ticker').fill('WRLD');
    await $('#investment-tx-quantity').fill('10');
    await $('#investment-tx-price').fill('100');
    await $('#investment-tx-fees').fill('5');
    await $('#investment-tx-tax').fill('5');
    await $('#investment-tx-cash').selectOption('create');
    assert.equal(await text('#investment-tx-total'), 'You pay £1,010.00');
    app.expectHttp(400, '/securities');
    await click('#investment-tx-form [type=submit]');
    await toast('ISIN');
    await $('#investment-tx-new-isin').fill('us0378331005');
    await click('#investment-tx-form [type=submit]');
    await toast('Transaction added');
    await settle();

    const [holding] = await table('#investment-holdings tbody tr');
    assert.deepEqual(holding.slice(0, 7), ['▸ World Fund US0378331005 · WRLD', '10', '101.00', 'No price, valued at cost', '£1,010.00', '£1,010.00', '£0.00 (0.0%)']);
    assert.equal(await balance(), 5034 - 1010);
    const paid = (await rowsIn()).find((r) => r.date === dates.day(-200));
    assert.deepEqual([paid.type, Number(paid.amount)], ['debit', 1010]);
    assert.equal((await api.get(`/api/investments/${data.portfolio.id}`)).holdings.length, 1, 'the refused try did not add it twice');
});

app.feature('sales use the shares bought first, splits and dividends count as they should', ['investments.trades'], async ({ $, click, text, shot, data }) => {
    await openPortfolio('Retirement shares');
    await trade({ date: dates.day(-150), quantity: 10, price: '120', fees: '', tax: '' });
    // 1,010 + 1,200 over 20 shares
    assert.deepEqual((await table('#investment-holdings tbody tr'))[0].slice(1, 6), ['20', '110.50', 'No price, valued at cost', '£2,210.00', '£2,210.00']);

    // 15 × 130 = 1,950, less 15 fees = 1,935; 20 tax comes off the money only
    await trade({ type: 'sell', date: dates.day(-100), quantity: 15, price: 130, fees: 15, tax: 20, cash: 'create' });
    assert.equal(await balance(), 5034 - 1010 + 1915);
    await trade({ type: 'split', date: dates.day(-50), 'ratio-new': 4, 'ratio-old': 1 });
    // Five shares of the second lot are left, 600 for what are now 20
    assert.deepEqual((await table('#investment-holdings tbody tr'))[0].slice(1, 6), ['20', '30.00', 'No price, valued at cost', '£600.00', '£600.00']);

    await trade({ type: 'dividend', date: dates.day(-40), amount: 40, tax: 6, cash: 'link' }, false);
    assert.equal(await text('#investment-tx-total'), 'You receive £34.00');
    assert.equal(await $('#investment-tx-cash-row').inputValue(), String(data.paid.id), 'the only row that fits is chosen');
    await click('#investment-tx-form [type=submit]');
    await app.toast('Transaction added');
    assert.equal(await balance(), 5034 - 1010 + 1915, 'a linked row is not added again');
    await trade({ type: 'fee', date: dates.day(-30), security: 'Whole portfolio', amount: 12, cash: 'create' });
    assert.equal(await balance(), 5034 - 1010 + 1915 - 12);

    await setPrice('34', dates.today());
    await setPrice('35', dates.today());
    // 20 × 35 = 700 against 600; 1,935 − (1,010 + 600) = 325; 100 + 325 + 40 − 12 − 26 = 427
    assert.deepEqual((await table('#investment-holdings tbody tr'))[0].slice(5, 7), ['£700.00', '+£100.00 (+16.7%)']);
    assert.deepEqual(await facts('#investment-overview'), {
        'Paid for holdings': '£600.00', 'Unrealised gain': '+£100.00 (+16.7%)', 'Realised gain': '+£325.00',
        Dividends: '£40.00', 'Separate fees': '£12.00', 'Tax withheld': '£26.00',
    });
    assert.ok((await text('#investment-overview')).includes('Current Value £700.00 Total return +£427.00'));

    await click('#investment-holdings [data-action=unfold]');
    const lots = await table('.invest-unfolded .invest-subtable tbody tr');
    assert.deepEqual(lots.map((r) => r.slice(1)), [
        ['20', '120.00', '£600.00', '30.00'],
        ['15', '£1,935.00', '£1,610.00', '+£325.00 (+20.2%)'],
        ['10', '£1,290.00', '£1,010.00', '+£280.00 (+27.7%)'],
        ['5', '£645.00', '£600.00', '+£45.00 (+7.5%)'],
    ]);
    assert.equal(await $('.invest-prices li').count(), 1, 'a second price on a day replaces the first');
    assert.ok(await $('#investment-value-chart').isVisible());
    await shot('details');

    await click('#back-to-investments-btn');
    assert.deepEqual(await facts('.investment-card'), { 'Unrealised gain': '+£100.00 (+16.7%)', 'Total return': '+£427.00' });
    assert.equal(await text('#investments-total-value'), '£700.00');
    assert.equal(await text('#investments-total-return'), '+£427.00');
    await shot('list');
});

app.feature('trades move money but are not spending or income; fees and dividends are', ['investments.trades'], async ({ api, data }) => {
    const summary = await api.get(`/api/reports/summary?accountId=${data.cash.id}&startDate=${dates.day(-210)}&endDate=${dates.today()}`);
    assert.equal(Number(summary.totals.totalIncome), 34);
    assert.equal(Number(summary.totals.totalExpenses), 12);
});

app.feature('impossible trades are refused', ['investments.trades'], async ({ click, toast, api, data }) => {
    await openPortfolio('Retirement shares');
    const before = await api.get(`/api/investments/${data.portfolio.id}`);
    await trade({ type: 'sell', date: dates.today(), security: 'World Fund', quantity: '20.5', price: 30 }, false);
    app.expectHttp(400, '/transactions');
    await click('#investment-tx-form [type=submit]');
    await toast(/20/);
    await app.setDate('#investment-tx-date', dates.day(2));
    await app.$('#investment-tx-quantity').fill('1');
    await click('#investment-tx-form [type=submit]');
    await toast(/future/i);
    // Before the first purchase
    await app.setDate('#investment-tx-date', dates.day(-300));
    await click('#investment-tx-form [type=submit]');
    await toast(/./);
    await click('#investment-tx-modal .cancel-btn');
    assert.deepEqual(await api.get(`/api/investments/${data.portfolio.id}`), before);
});

app.feature('correcting an old purchase works everything after it out again', ['investments.trades'], async ({ $, click, toast, text, confirm, settle, api, data }) => {
    await openPortfolio('Retirement shares');
    const entry = (type, date) => $(`#investment-transactions tr[data-entry="${data.entries.find((e) => e.type === type && e.date === date).id}"]`);
    data.entries = (await api.get(`/api/investments/${data.portfolio.id}`)).transactions;

    await entry('buy', dates.day(-200)).locator('[data-action=edit]').click();
    assert.ok(await $('#investment-tx-type').isDisabled());
    assert.equal(await $('#investment-tx-price').inputValue(), '100');
    await $('#investment-tx-price').fill('101');
    await click('#investment-tx-form [type=submit]');
    await toast('Transaction updated');
    await settle();
    // Cost 1,020 instead of 1,010, so the sale gained 10 less
    assert.equal((await facts('#investment-overview'))['Realised gain'], '+£315.00');
    assert.equal(await balance(), 5034 - 1020 + 1915 - 12, 'its cash row follows');

    // Making the first purchase smaller would leave the sale short
    await entry('buy', dates.day(-200)).locator('[data-action=edit]').click();
    await $('#investment-tx-quantity').fill('4');
    app.expectHttp(400, '/transactions/');
    await click('#investment-tx-form [type=submit]');
    await toast(/./);
    await click('#investment-tx-modal .cancel-btn');
    await entry('buy', dates.day(-200)).locator('[data-action=delete]').click();
    await confirm();
    await toast(/./);

    await entry('sell', dates.day(-100)).locator('[data-action=delete]').click();
    const said = await confirm();
    assert.ok(said.includes('Its transaction in the cash account is deleted too.'), said);
    await toast('Transaction deleted');
    // 20 shares became 80, for 1,020 + 1,200
    assert.deepEqual((await table('#investment-holdings tbody tr'))[0].slice(1, 7), ['80', '27.75', (await table('#investment-holdings tbody tr'))[0][3], '£2,220.00', '£2,800.00', '+£580.00 (+26.1%)']);
    assert.equal(await balance(), 5034 - 1020 - 12);

    await entry('dividend', dates.day(-40)).locator('[data-action=delete]').click();
    assert.ok((await confirm()).includes('The linked transaction in the cash account stays'));
    await toast('Transaction deleted');
    assert.equal(await balance(), 5034 - 1020 - 12);
    await app.open('investments');
    // 580 − 12 fee
    assert.equal(await text('#investments-total-return'), '+£568.00');
});

app.feature('securities and prices can be corrected and removed', ['investments.securities'], async ({ $, click, toast, confirm, settle, text, api, data }) => {
    await openPortfolio('Retirement shares');
    await click('#investment-holdings [data-action=edit-security]');
    assert.equal(await $('#investment-security-isin').inputValue(), 'US0378331005');
    await $('#investment-security-isin').fill('US0378331004');
    app.expectHttp(400, '/securities/');
    await click('#investment-security-form [type=submit]');
    await toast('ISIN');
    await $('#investment-security-isin').fill('GB0002634946');
    await $('#investment-security-name').fill('Global Fund');
    await $('#investment-security-exchange').fill('LSE');
    await click('#investment-security-form [type=submit]');
    await toast('Security updated');
    await settle();
    assert.equal((await table('#investment-holdings tbody tr'))[0][0], '▸ Global Fund GB0002634946 · WRLD · LSE');

    // With transactions it can't go
    await click('#investment-holdings [data-action=edit-security]');
    await click('#investment-security-delete-btn');
    await confirm();
    await toast(/./);
    await click('#investment-security-modal .cancel-btn');

    await setPrice('20', dates.day(-10));
    // The latest price still counts
    assert.equal((await table('#investment-holdings tbody tr'))[0][5], '£2,800.00');
    await click('#investment-holdings [data-action=unfold]');
    assert.equal(await $('.invest-prices li').count(), 2);
    await $('.invest-prices li', { hasText: '35.00' }).locator('button').click();
    await confirm();
    await settle();
    // 80 × 20 against 2,220
    assert.deepEqual((await table('#investment-holdings > table > tbody > tr'))[0].slice(5, 7), ['£1,600.00', '-£620.00 (-27.9%)']);

    // One without transactions can
    const spare = await api.post(`/api/investments/${data.portfolio.id}/securities`, { name: 'Spare' });
    await openPortfolio('Retirement shares');
    await $(`#investment-holdings tr[data-security="${spare.id}"] [data-action=edit-security]`).click();
    await click('#investment-security-delete-btn');
    await confirm();
    await toast('Security deleted');
    assert.ok(!(await text('#investment-holdings')).includes('Spare'));
});

app.feature('a portfolio is edited, left out of net worth, and deleted', ['investments.portfolios'], async ({ $, click, toast, confirm, text, shot, api, data }) => {
    await app.open('investments');
    await click('.investment-card .investment-edit-btn');
    assert.equal(await $('#investment-portfolio-account').inputValue(), String(data.cash.id));
    // It has transactions, so its currency stays
    if (await $('#investment-portfolio-currency').isEnabled()) {
        await $('#investment-portfolio-currency').selectOption('USD');
        app.expectHttp(400, '/investments/');
        await click('#investment-portfolio-form [type=submit]');
        await toast(/currency/i);
        await $('#investment-portfolio-currency').selectOption('GBP');
        await $('#investment-portfolio-account').selectOption(String(data.cash.id));
    }
    await $('#investment-portfolio-name').fill('Old shares');
    await $('#investment-portfolio-networth').uncheck();
    await click('#investment-portfolio-form [type=submit]');
    await toast('Portfolio updated');
    assert.equal((await text('.investment-card .asset-type-badge')).toLowerCase(), '1 holding · not in net worth');
    assert.equal(await text('.investment-card .asset-name'), 'Old shares');
    assert.equal((await api.get('/api/investments'))[0].inNetWorth, false);
    await shot('not-in-net-worth');

    const before = await balance();
    await click('.investment-card .investment-delete-btn');
    await confirm(false);
    assert.equal(await $('.investment-card').count(), 1);
    await click('.investment-card .investment-delete-btn');
    assert.ok((await confirm()).includes('Transactions already in your cash account stay there.'));
    await toast('Portfolio deleted');
    assert.ok(await $('#empty-investments').isVisible());
    assert.equal(await balance(), before);
    assert.deepEqual(await api.get('/api/investments'), []);
});
