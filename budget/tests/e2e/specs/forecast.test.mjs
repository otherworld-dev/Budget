import { assert, browserTests, dates } from '../lib/app.mjs';
import { chartText, maker, monthName } from './reports-help.mjs';

/*
 * Six complete months, each with 1000 in and 600 out on the 1st: 400 a month
 * left over. Checking opened with 1000, so it holds 3400 of that. A car was
 * sold for 5000 last month, which is not expected again. Closet is left out
 * of reports, and 200 a month is moved to Savings, which is neither income
 * nor spending.
 */
const app = browserTests('forecast', {
    others: ['newcomer'],
    seed: async (api) => {
        const make = maker(api);
        await api.put('/api/settings', { default_currency: 'GBP' });
        const checking = await make.account('Checking', { openingBalance: 1000 });
        const savings = await make.account('Savings', { type: 'savings' });
        const closet = await make.account('Closet', { openingBalance: 777, excludedFromReports: true });
        const salary = await make.category('Salary', 'income');
        const spending = {};
        for (const name of ['Rent', 'Food', 'Fun', 'Travel', 'Phone', 'Water', 'Gifts', 'Pets', 'Books', 'Sport', 'Music']) spending[name] = await make.category(name);
        for (let ago = 1; ago <= 6; ago++) {
            const day = dates.inMonth(-ago, 1);
            await make.tx(checking, day, 1000, 'Pay', { categoryId: salary.id });
            await make.tx(checking, day, -400, 'Rent', { categoryId: spending.Rent.id });
            await make.tx(checking, day, -110, 'Shop', { categoryId: spending.Food.id });
            for (const name of ['Fun', 'Travel', 'Phone', 'Water', 'Gifts', 'Pets', 'Books', 'Sport', 'Music']) {
                await make.tx(checking, day, -10, name, { categoryId: spending[name].id });
            }
            await make.link(await make.tx(checking, day, -200, 'Put by'), await make.tx(savings, day, 200, 'Put by'));
            await make.tx(closet, day, 300, 'Not in reports');
        }
        const car = await make.tx(checking, dates.inMonth(-1, 1), 5000, 'Sold the car', { categoryId: salary.id, excludedFromForecast: true });
        return { checking, savings, car, rent: spending.Rent };
    },
});

const NOW = 1000 + 6 * 400 + 5000;
const money = (n) => `${n < 0 ? '-' : ''}£${Math.abs(n).toLocaleString('en-GB', { minimumFractionDigits: 2 })}`;
const last = (months) => monthName(dates.month(months));
const result = () => app.text('#forecast-scenario-result');

app.feature('the forecast carries on what came in and went out', ['forecast.view'], async ({ page, view, text, shot }) => {
    const drawn = await chartText(page);
    await view('forecast');
    assert.equal(await text('#current-balance'), money(NOW), 'both accounts, not the one left out of reports');
    assert.equal(await text('#projected-balance'), money(NOW + 6 * 400));
    assert.equal(await text('#balance-change'), '+£2,400.00 (+28.6%)', '2400 of 8400');
    assert.equal(await text('#avg-income'), '£1,000.00');
    assert.equal(await text('#avg-expenses'), '£600.00');
    assert.equal(await text('#avg-savings'), '£400.00');
    assert.equal(await text('#savings-rate'), '40% of income saved');
    for (const id of ['income', 'expense', 'savings']) assert.equal(await text(`#${id}-direction`), '→', `${id} is steady`);
    assert.match(await text('#data-info'), /6 month\(s\) of data/);
    assert.match(await text('#forecast-confidence'), /^\d+%$/);
    const labels = (await drawn('balance-projection-chart')).join(' ');
    assert.ok(labels.includes('Projected Balance'), labels);
    assert.ok(labels.includes(last(6)), labels);
    await shot('forecast');
});

app.feature('three, twelve and twenty-four months', ['forecast.view'], async ({ page, view, settle, text }) => {
    await view('forecast');
    for (const months of [3, 12, 24]) {
        await page.selectOption('#forecast-horizon', String(months));
        await settle();
        assert.equal(await text('#projected-balance'), money(NOW + months * 400), `${months} months`);
    }
    await page.selectOption('#forecast-horizon', '6');
    await settle();
});

app.feature('what each category costs a month', ['forecast.view'], async ({ page, view, click, text }) => {
    await view('forecast');
    const list = page.locator('.category-trend-item');
    assert.match((await list.nth(0).innerText()).replace(/\s+/g, ' '), /Rent £400\.00\/mo →/);
    assert.match((await list.nth(1).innerText()).replace(/\s+/g, ' '), /Food £110\.00\/mo →/);
    const few = await list.count();
    assert.match(await text('#category-trends-toggle'), /^Show all \(\d+\)$/);
    await click('#category-trends-toggle');
    assert.ok(await list.count() > few);
    assert.ok((await list.allInnerTexts()).some((t) => t.includes('Music')));
    await click('#category-trends-toggle');
    assert.equal(await list.count(), few);
});

app.feature('what if I earned more, spent less or bought something', ['forecast.what-if'], async ({ page, view, click, text, shot }) => {
    await view('forecast');
    await page.fill('#forecast-scenario-income', '10');
    assert.match(await result(), new RegExp(`By ${last(6)} your balance would be £11,400\\.00\\. \\+£600\\.00 compared`), 'six times 100 more');
    await page.fill('#forecast-scenario-income', '');
    await page.fill('#forecast-scenario-spending', '-50');
    assert.match(await result(), /£12,600\.00\. \+£1,800\.00 compared/, 'six times 300 less spent');
    await page.fill('#forecast-scenario-spending', '');
    await page.fill('#forecast-scenario-monthly', '-150');
    // It counts for what is left of this month too, unless today is its last day
    const months = dates.day(1).slice(0, 7) === dates.month(0) ? 7 : 6;
    assert.ok((await result()).includes(`${money(NOW + 2400 - months * 150)}. ${money(-months * 150)} compared`));

    await page.fill('#forecast-scenario-monthly', '');
    await page.fill('#forecast-scenario-oneoff', '-9500');
    await page.selectOption('#forecast-scenario-oneoff-month', { label: last(2) });
    assert.match(await result(), new RegExp(`£1,300\\.00\\. -£9,500\\.00 compared with the forecast Your balance would go below zero in ${last(2)}`), '8400 + 800 - 9500');
    await shot('forecast-what-if');

    await page.fill('#forecast-scenario-oneoff', '-1000');
    assert.match(await result(), /Lowest point: £8,200\.00/, '8400 + 800 - 1000');
    await click('#forecast-scenario-reset');
    assert.equal(await page.locator('#forecast-scenario-result').innerText(), '');
    assert.equal(await page.inputValue('#forecast-scenario-oneoff'), '');
    assert.equal(await text('#projected-balance'), money(NOW + 2400), 'nothing was changed');
});

// How far ahead each call looks is part of what the server remembers for five
// minutes, so a length nobody asked for before is worked out afresh
let ahead = 30;
const worked = () => app.api.get(`/api/forecast/live?forecastMonths=${++ahead}`);

app.feature('a one-off is left out only while it is marked', ['forecast.what-if'], async ({ page, api, data, view, settle }) => {
    const mark = async (on) => {
        await view('transactions');
        await page.locator('#transactions-view tr', { hasText: 'Sold the car' }).locator('.transaction-edit-btn').click();
        await settle();
        const extras = page.locator('#transaction-modal details:not([open]) summary');
        if (await extras.count()) await extras.first().click();
        await page.setChecked('#transaction-excluded-from-forecast', on);
        await page.locator('#transaction-form [type="submit"]').click();
        await settle();
        assert.equal((await api.get(`/api/transactions/${data.car.id}`)).excludedFromForecast, on);
    };
    await mark(false);
    const counted = await worked();
    assert.equal(counted.trends.avgMonthlyIncome, 1833.33, '6000 and 5000 over six months');
    assert.equal(counted.currentBalance, NOW);
    await mark(true);
    assert.equal((await worked()).trends.avgMonthlyIncome, 1000);
});

app.feature('bills, incomes and money already entered are counted when they fall', ['forecast.view'], async ({ api, data }) => {
    const make = maker(api);
    const { checking } = data;
    const bill = await api.post('/api/bills', { name: 'Gym', amount: 50, accountId: checking.id, frequency: 'monthly', dueDay: 15, startDate: dates.inMonth(1, 15), createTransaction: false });
    const later = await make.tx(checking, dates.inMonth(2, 10), -120, 'Flight');
    try {
        const { currentBalance, monthlyProjections } = await worked();
        assert.equal(currentBalance, NOW, 'neither has happened yet');
        const spent = (n) => monthlyProjections.find((m) => m.yearMonth === dates.month(n)).expenses;
        assert.deepEqual([spent(1), spent(2), spent(3)], [650, 770, 650]);
    } finally {
        await api.del(`/api/bills/${bill.id}`);
        await api.del(`/api/transactions/${later.id}`);
    }
});

app.feature('money entered a moment ago is in the forecast', ['forecast.view'], async ({ api, data, open, text }) => {
    await open('forecast');
    const before = await text('#current-balance');
    const spent = await maker(api).tx(data.checking, dates.today(), -400, 'New tyres');
    try {
        await open('forecast');
        assert.equal(before, money(NOW));
        assert.equal(await text('#current-balance'), money(NOW - 400));
    } finally {
        await api.del(`/api/transactions/${spent.id}`);
    }
});

app.feature('the forecast calls the page does not make', ['forecast.view'], async ({ api, data }) => {
    const one = await api.post('/api/forecast/generate', { accountId: data.savings.id, basedOnMonths: 3, forecastMonths: 3 });
    assert.equal(one.summary.length, 1);
    assert.equal(one.summary[0].accountName, 'Savings');
    assert.equal(one.summary[0].currentBalance, 1200);
    const all = await api.post('/api/forecast/generate', { forecastMonths: 3 });
    assert.deepEqual(all.summary.map((a) => a.accountName).sort(), ['Checking', 'Savings']);

    const flow = await api.get(`/api/forecast/cashflow?startDate=${dates.inMonth(-2, 1)}&endDate=${dates.inMonth(0, 1)}&accountId=${data.checking.id}`);
    assert.ok(flow && typeof flow === 'object');
    const trends = await api.get('/api/forecast/trends?months=6');
    assert.ok(trends && typeof trends === 'object');
    const enhanced = await api.post('/api/forecast/enhanced', { historicalPeriod: 6, forecastHorizon: 3 });
    assert.ok(enhanced && typeof enhanced === 'object');
    const file = await api.post('/api/forecast/export', { forecastData: all });
    assert.ok(JSON.stringify(file).includes('Checking'));
});

app.feature('a new user is told there is not enough to go on', ['forecast.view'], async ({ inBrowserAs }) => {
    await inBrowserAs('newcomer', async () => {
        await app.open('forecast');
        assert.ok(await app.page.locator('#forecast-empty').isVisible());
        assert.equal(await app.page.locator('#forecast-overview').isVisible(), false);
    });
});
