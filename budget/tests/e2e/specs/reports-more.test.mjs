import { assert, browserTests, dates } from '../lib/app.mjs';
import { runJob } from '../lib/server.mjs';
import { body, csv, maker, monthName } from './reports-help.mjs';

const Y = Number(dates.today().slice(0, 4));

/*
 * Pounds and dollars (1 GBP = 1.5625 USD), pounds being the base currency.
 *
 *         1 January this year        10 March last year              10 March before that
 * in      1000 salary                800 salary, 50 food refund
 * Food    200, and $156.25 = 100     400 and 30                      100
 * Fun                                $312.50 = 200
 */
const app = browserTests('reports-more', {
    seed: async (api) => {
        const make = maker(api);
        await api.put('/api/settings', { default_currency: 'GBP' });
        await api.post('/api/exchange-rates/refresh');
        const pounds = await make.account('Pounds', { openingBalance: 5000 });
        const dollars = await make.account('Dollars', { currency: 'USD', openingBalance: 1562.5 });
        const salary = await make.category('Salary', 'income');
        const food = await make.category('Food');
        const fun = await make.category('Fun');
        await api.put(`/api/categories/${food.id}`, { budgetAmount: 400, budgetPeriod: 'monthly' });
        await api.put(`/api/categories/${fun.id}`, { budgetAmount: 1200, budgetPeriod: 'yearly' });

        const kind = await api.post('/api/tag-sets', { categoryId: food.id, name: 'Kind' });
        const place = await api.post('/api/tag-sets', { categoryId: food.id, name: 'Place' });
        const inSet = (set, name) => api.post(`/api/tag-sets/${set.id}/tags`, { name, color: '#228833' });
        const [organic, town, village] = [await inSet(kind, 'Organic'), await inSet(place, 'Town'), await inSet(place, 'Village')];
        const holiday = await make.tag('Holiday');

        await make.tx(pounds, `${Y}-01-01`, 1000, 'Pay', { categoryId: salary.id });
        await make.setTags(await make.tx(pounds, `${Y}-01-01`, -200, 'Village shop', { categoryId: food.id }), [organic, village]);
        await make.tx(dollars, `${Y}-01-01`, -156.25, 'Diner', { categoryId: food.id });
        await make.tx(pounds, `${Y - 1}-03-10`, 800, 'Pay', { categoryId: salary.id });
        await make.setTags(await make.tx(pounds, `${Y - 1}-03-10`, -400, 'Town shop', { categoryId: food.id }), [organic, town, holiday]);
        await make.tx(pounds, `${Y - 1}-03-10`, 50, 'Town shop refund', { categoryId: food.id });
        await make.tx(pounds, `${Y - 1}-03-10`, -30, 'Snack', { categoryId: food.id });
        await make.setTags(await make.tx(dollars, `${Y - 1}-03-10`, -312.5, 'Theme park', { categoryId: fun.id }), [holiday]);
        await make.tx(pounds, `${Y - 2}-03-10`, -100, 'Old shop', { categoryId: food.id });
        return { pounds, dollars, salary, food, fun, kind, place, organic, town, village, holiday };
    },
});

const report = async (type, preset) => {
    await app.view('reports');
    if (preset) await app.page.selectOption('#report-period-preset', preset);
    if (await app.page.inputValue('#report-type') !== type) await app.page.selectOption('#report-type', type);
    else await app.page.locator('#generate-report-btn').click();
    await app.settle();
};
const save = async (type, format) => {
    const file = await app.download(`#export-${format}-btn`);
    await app.toast(new RegExp(`exported as ${format}`, 'i'));
    assert.ok(file.name.endsWith(`.${format}`), file.name);
    return file;
};
const isPdf = (file) => {
    assert.equal(file.body.subarray(0, 5).toString(), '%PDF-');
    assert.ok(file.body.length > 5000, `only ${file.body.length} bytes`);
};
const cell = (table, name) => table.find((r) => r[0].trim() === name) ?? [];

app.feature('two currencies are converted before they are added', ['reports.summary', 'reports.spending', 'reports.cashflow', 'rates.mixed'], async ({ page, text }) => {
    await report('summary', 'last-year');
    assert.equal(await text('#report-total-income'), '£850.00');
    assert.equal(await text('#report-total-expenses'), '£630.00', '400 + 30 + $312.50 at 1.5625');
    assert.equal(cell(await body(page, '#report-accounts-table'), 'Dollars')[2], '$312.50', 'an account in its own currency');
    await report('spending');
    assert.deepEqual(await body(page, '#report-categories-table'), [['Food', '£430.00', '68.3%', '2'], ['Fun', '£200.00', '31.7%', '1']]);
    await report('income-expense');
    assert.deepEqual((await body(page, '#report-income-expense-totals')).map((r) => r[1]), ['£850.00', '£630.00', '£220.00']);
    await report('cashflow');
    assert.deepEqual(await body(page, '#report-cashflow-table'), [[monthName(`${Y - 1}-03`), '£850.00', '£630.00', '£220.00', '£220.00']]);
});

app.feature('category by month says it does not convert', ['reports.category-monthly'], async ({ page, text, shot }) => {
    await report('category-monthly', 'last-year');
    assert.match(await text('#category-monthly-table'), /more than one currency.*without conversion/);
    const table = await body(page, '#category-monthly-table table');
    assert.equal(cell(table, 'Food').at(-1), '-£380.00');
    assert.equal(cell(table, 'Fun').at(-1), '-£312.50');
    assert.equal(cell(table, 'Food').length, 14, 'a name, twelve months and the total');
    await shot('category-monthly-year');
});

const card = async (year) => (await app.page.locator('.yoy-year-card', { hasText: String(year) }).innerText()).replace(/\s+/g, ' ');

app.feature('year over year', ['reports.yoy'], async ({ page, click, text, shot }) => {
    await report('yoy');
    await click('#generate-yoy-btn');
    assert.equal(await page.locator('.yoy-year-card').count(), 3);
    assert.match(await card(`${Y} `), /YTD.*£1,000\.00.*£300\.00.*£700\.00.*\+17\.6%.*-52\.4%/);
    assert.match(await card(Y - 1), /£850\.00.*£630\.00.*£220\.00.*\+100\.0%.*\+530\.0%/);
    assert.match(await card(Y - 2), /£0\.00.*£100\.00.*-£100\.00/);
    assert.equal(await text('#yoy-chart-title'), 'Annual Income & Expenses');
    await shot('yoy');

    const table = csv(await save('yoy', 'csv'));
    assert.deepEqual(cell(table, String(Y)).slice(1), ['1000', '300', '700', '3', '17.6%', '-52.4%']);
    assert.deepEqual(cell(table, String(Y - 1)).slice(1, 5), ['850', '630', '220', '5']);
    isPdf(await save('yoy', 'pdf'));

    await page.selectOption('#yoy-years', '2');
    await click('#generate-yoy-btn');
    assert.equal(await page.locator('.yoy-year-card').count(), 2);
});

app.feature('the same month in other years', ['reports.yoy'], async ({ page, click, text }) => {
    await report('yoy');
    await page.selectOption('#yoy-comparison-type', 'month');
    await page.selectOption('#yoy-month', '3');
    await page.selectOption('#yoy-years', '3');
    await click('#generate-yoy-btn');
    assert.match(await text('#yoy-chart-title'), /March/);
    assert.match(await card(Y - 1), /£850\.00.*£630\.00.*£220\.00/);
    assert.match(await card(Y - 2), /£0\.00.*£100\.00/);
    const table = csv(await save('yoy', 'csv'));
    assert.match(table[0][0], /March/);
    assert.deepEqual(cell(table, String(Y - 1)).slice(1, 4), ['850', '630', '220']);
    isPdf(await save('yoy', 'pdf'));
});

app.feature('category spending over the years, refunds taken off', ['reports.yoy'], async ({ page, click, shot }) => {
    await report('yoy');
    await page.selectOption('#yoy-comparison-type', 'categories');
    await page.selectOption('#yoy-years', '3');
    await click('#generate-yoy-btn');
    assert.deepEqual((await page.locator('#yoy-category-header').innerText()).split(/\s+/).map((s) => s.toLowerCase()), ['category', `${Y}`, `${Y - 1}`, `${Y - 2}`, 'change']);
    assert.deepEqual(await body(page, '#yoy-category-table'), [
        ['Food', '£300.00', '£380.00', '£100.00', '-21.1%'],
        ['Fun', '£0.00', '£200.00', '£0.00', '-100.0%'],
    ]);
    await shot('yoy-categories');
    const table = csv(await save('yoy', 'csv'));
    assert.deepEqual(table[0].slice(1, 4), [`${Y - 2}`, `${Y - 1}`, `${Y}`]);
    assert.deepEqual(cell(table, 'Food'), ['Food', '100', '380', '300', '-21.1%']);
    isPdf(await save('yoy', 'pdf'));
});

app.feature('year over year for one account, and its months', ['reports.yoy', 'reports.filters'], async ({ api, data }) => {
    const years = (await api.get(`/api/yoy/years?years=2&accountIds[]=${data.dollars.id}`));
    assert.equal(years.currency, 'USD');
    assert.deepEqual(years.years.map((y) => y.expenses), [156.25, 312.5], 'one account stays in its own currency');
    const trends = await api.get('/api/yoy/trends?years=2');
    assert.equal(trends.years[0].months[0].expenses, 300);
    assert.equal(trends.years[1].months[2].savings, 220);
    assert.equal(trends.years[1].totalExpenses, 630);
    assert.equal(trends.years[1].avgMonthlyExpenses, 52.5);
});

/* ---------------------------------------------------------------- tags */

const pickTag = async (name) => {
    await app.page.locator('#report-tags-input').click();
    await app.page.locator('#report-tags-filter .tags-autocomplete-item', { hasText: name }).click();
    await app.page.locator('#reports-view h2').click();
    await app.click('#generate-report-btn');
};

app.feature('the summary and cash flow for a tag', ['reports.filters', 'reports.tags'], async ({ page, text }) => {
    await report('summary', 'last-year');
    await pickTag('Holiday');
    try {
        assert.equal(await text('#report-total-expenses'), '£600.00', '400 + $312.50 at 1.5625');
        assert.equal(await text('#report-total-income'), '£0.00');
        await page.check('#report-include-untagged');
        await app.click('#generate-report-btn');
        assert.equal(await text('#report-total-expenses'), '£630.00');
        assert.equal(await text('#report-total-income'), '£850.00');
        await page.uncheck('#report-include-untagged');
        await report('cashflow');
        assert.deepEqual((await body(page, '#report-cashflow-table')).map((r) => r.slice(1, 4)), [['£0.00', '£600.00', '-£600.00']]);
    } finally {
        await pickTag('Holiday');
    }
});

app.feature('spending by category for a tag', ['reports.filters', 'reports.tags'], async ({ page }) => {
    await report('spending', 'last-year');
    await pickTag('Holiday');
    try {
        assert.deepEqual((await body(page, '#report-categories-table')).map((r) => r.slice(0, 2)), [['Food', '£400.00'], ['Fun', '£200.00']]);
    } finally {
        await pickTag('Holiday');
    }
});

app.feature('income and expenses for a tag', ['reports.filters'], async ({ page }) => {
    await report('income-expense', 'last-year');
    await pickTag('Holiday');
    try {
        assert.deepEqual((await body(page, '#report-income-expense-totals')).map((r) => r[1]), ['£0.00', '£600.00', '-£600.00']);
    } finally {
        await pickTag('Holiday');
    }
});

app.feature('a file saved for a tag holds what is on screen', ['reports.export', 'reports.filters'], async ({ text }) => {
    await report('summary', 'last-year');
    await pickTag('Holiday');
    try {
        assert.equal(await text('#report-total-expenses'), '£600.00');
        assert.equal(Number(cell(csv(await save('summary', 'csv')), 'Total Expenses')[1]), 600);
    } finally {
        await pickTag('Holiday');
    }
});

const twoYears = `startDate=${Y - 1}-01-01&endDate=${Y}-12-31`;

app.feature('spending by tag, tag pairs and tags together', ['reports.tags'], async ({ api, data }) => {
    const { kind, place, organic, town, village, food } = data;
    const breakdown = await api.get(`/api/reports/tags/breakdown?tagSetId=${place.id}&${twoYears}`);
    assert.deepEqual(breakdown.tags.map((t) => [t.name, t.total, Math.round(t.percentage)]), [['Town', 400, 67], ['Village', 200, 33]]);
    assert.equal(breakdown.totals.amount, 600);

    const cross = await api.get(`/api/reports/tags/crosstab?tagSetId1=${kind.id}&tagSetId2=${place.id}&${twoYears}`);
    assert.equal(cross.matrix[organic.id][town.id].total, 400);
    assert.equal(cross.matrix[organic.id][village.id].total, 200);
    assert.equal(cross.grandTotal, 600);

    const together = await api.get(`/api/reports/tags/combinations?${twoYears}`);
    assert.deepEqual(together.combinations.map((c) => c.total), [400, 200]);

    const dimensions = await api.get(`/api/reports/tags/dimensions?categoryId=${food.id}&${twoYears}`);
    assert.ok(JSON.stringify(dimensions).includes('Village'));
});

app.feature('a tag month by month', ['reports.tags'], async ({ api, data }) => {
    const trends = await api.get(`/api/reports/tags/trends?tagIds[]=${data.holiday.id}&startDate=${Y - 1}-01-01&endDate=${Y - 1}-12-31`);
    assert.equal(trends.tags[0].trend.length, 12);
    assert.equal(trends.tags[0].trend[2].total, 600, 'March, dollars converted');
});

app.feature('a tag trend from the end of a month has every month', ['reports.tags'], async ({ api, data }) => {
    const trends = await api.get(`/api/reports/tags/trends?tagIds[]=${data.holiday.id}&startDate=${Y - 1}-01-31&endDate=${Y - 1}-03-15`);
    assert.deepEqual(trends.tags[0].trend.map((m) => m.month), [`${Y - 1}-01`, `${Y - 1}-02`, `${Y - 1}-03`]);
});

/* ------------------------------------------------------ saved, budget */

const typePrompt = async (text, ok = true) => {
    const box = app.page.locator('.budget-dialog').last();
    await box.locator('.budget-dialog-input').fill(text);
    await box.locator(ok ? '.budget-dialog-confirm' : '.budget-dialog-cancel').click();
    await app.settle();
};

app.feature('save a report, load it after a reload, change it and delete it', ['reports.saved'], async ({ page, open, toast, confirm, expectHttp, api, text }) => {
    await report('spending', 'custom');
    await app.setDate('#report-start-date', `${Y - 1}-03-01`);
    await app.setDate('#report-end-date', `${Y - 1}-03-31`);
    await page.locator('#report-account-multiselect .custom-multiselect-toggle').click();
    await page.locator('#report-account-multiselect .custom-multiselect-option', { hasText: 'Dollars' }).click();
    await app.settle();

    await page.locator('#report-save-btn').click();
    await typePrompt('  ');
    await toast(/enter a name/);
    assert.equal((await api.get('/api/reports/saved')).length, 0);
    await page.locator('#report-save-btn').click();
    await typePrompt('Dollar fun in March');
    await toast(/Report saved/);
    await page.locator('#report-save-btn').click();
    expectHttp(400, '/api/reports/saved');
    await typePrompt('Dollar fun in March');
    await toast(/already exists/);

    await open('reports');
    assert.equal(await page.inputValue('#report-type'), 'summary');
    await page.selectOption('#report-saved-select', { label: 'Dollar fun in March' });
    await app.settle();
    assert.equal(await page.inputValue('#report-type'), 'spending');
    assert.equal(await page.inputValue('#report-start-date'), `${Y - 1}-03-01`);
    assert.equal(await text('#report-account-multiselect .custom-multiselect-summary'), 'Dollars');
    assert.deepEqual((await body(page, '#report-categories-table')).map((r) => r.slice(0, 2)), [['Fun', '$312.50']], 'one account in its own currency');

    const [mine] = await api.get('/api/reports/saved');
    await api.put(`/api/reports/saved/${mine.id}`, { name: 'All fun', config: { ...mine.config, accountIds: [] } });
    await open('reports');
    await page.selectOption('#report-saved-select', { label: 'All fun' });
    await app.settle();
    assert.deepEqual((await body(page, '#report-categories-table')).map((r) => r.slice(0, 2)), [['Food', '£430.00'], ['Fun', '£200.00']]);

    await page.locator('#report-delete-saved-btn').click();
    assert.match(await confirm(false), /All fun/);
    assert.equal((await api.get('/api/reports/saved')).length, 1);
    await page.locator('#report-delete-saved-btn').click();
    await confirm();
    await toast(/deleted/);
    assert.equal((await api.get('/api/reports/saved')).length, 0);
    assert.ok(await page.locator('#report-delete-saved-btn').isDisabled());
});

app.feature('the budget report for a month and a year', ['reports.budget', 'reports.export'], async ({ api }) => {
    const names = (r) => Object.fromEntries(r.categories.map((c) => [c.categoryName, [c.budgeted, c.spent, c.remaining, c.status]]));
    const month = await api.get(`/api/reports/budget?startDate=${Y - 1}-03-01&endDate=${Y - 1}-03-31`);
    assert.deepEqual(names(month), { Food: [400, 380, 20, 'danger'], Fun: [100, 200, -100, 'over'] }, 'a yearly 1200 is 100 a month, dollars converted');
    assert.deepEqual(month.totals, { budgeted: 500, spent: 580, remaining: -80 });
    const year = await api.get(`/api/reports/budget?startDate=${Y - 1}-01-01&endDate=${Y - 1}-12-31`);
    assert.deepEqual(names(year), { Food: [4800, 380, 4420, 'good'], Fun: [1200, 200, 1000, 'good'] });

    const file = async (format) => ({ body: Buffer.from(await (await api.post('/api/reports/export', { type: 'budget', format, startDate: `${Y - 1}-03-01`, endDate: `${Y - 1}-03-31` }, { raw: true })).arrayBuffer()) });
    assert.deepEqual(cell(csv(await file('csv')), 'Food').slice(1, 4).map(Number), [400, 380, 20]);
    isPdf(await file('pdf'));
});

app.feature('budget months in the reports', ['reports.filters', 'reports.cashflow'], async ({ api, page, open, text }) => {
    // With the month starting on the 26th, 10 March is March and 28 March is April
    const late = await maker(api).tx(app.data.pounds, `${Y - 1}-03-28`, -70, 'Late shop', { categoryId: app.data.food.id });
    await api.put('/api/settings', { budget_start_day: '26', report_month_grouping: 'budget' });
    try {
        await open('reports');
        await report('cashflow', 'this-month');
        const started = Number(dates.today().slice(8)) >= 26 ? 0 : -1;
        assert.equal(await page.inputValue('#report-start-date'), dates.inMonth(started, 26));
        assert.equal(await page.inputValue('#report-end-date'), dates.inMonth(started + 1, 25));
        await page.selectOption('#report-period-preset', 'custom');
        await app.setDate('#report-start-date', `${Y - 2}-12-26`);
        await app.setDate('#report-end-date', `${Y - 1}-12-25`);
        await app.click('#generate-report-btn');
        assert.deepEqual(await body(page, '#report-cashflow-table'), [
            [monthName(`${Y - 1}-03`), '£850.00', '£630.00', '£220.00', '£220.00'],
            [monthName(`${Y - 1}-04`), '£0.00', '£70.00', '-£70.00', '£150.00'],
        ]);
        assert.match(await text('#report-cashflow-month-note'), /starting on day 26/);
    } finally {
        await api.put('/api/settings', { budget_start_day: '1', report_month_grouping: 'calendar' });
        await api.del(`/api/transactions/${late.id}`);
        await open('reports');
    }
});

app.feature('net worth is recorded by hand and by the daily job', ['reports.net-worth'], async ({ api, view, settle, page, shot }) => {
    // 5000 + 1850 - 730 pounds; 1562.50 - 468.75 = 1093.75 dollars = 700 pounds
    const worth = 5000 + 1850 - 730 + 700;
    assert.equal((await api.get('/api/net-worth/current')).netWorth, worth);
    await view('dashboard');
    const card = page.locator('.dashboard-card[data-widget-id="netWorthHistory"]');
    await card.scrollIntoViewIfNeeded();
    await card.locator('button:visible', { hasText: 'Record' }).click();
    await settle();
    let [snapshot] = await api.get('/api/net-worth/snapshots?days=30');
    assert.equal(snapshot.netWorth, worth);
    assert.equal(snapshot.date, dates.today());
    assert.equal(snapshot.source, 'manual');
    await shot('net-worth');
    await api.del(`/api/net-worth/snapshots/${snapshot.id}`);
    assert.deepEqual(await api.get('/api/net-worth/snapshots?days=30'), []);
    await runJob('NetWorthSnapshotJob');
    [snapshot] = await api.get('/api/net-worth/snapshots?days=30');
    assert.equal(snapshot.netWorth, worth);
    assert.equal(snapshot.source, 'auto');
});
