import { assert, browserTests, dates } from '../lib/app.mjs';
import { body, chartText, csv, maker, monthName } from './reports-help.mjs';

const [M0, M1, M2] = [0, -1, -2].map((n) => dates.month(n));

/*
 * Three months of money, worked out by hand. "Internal" is left out of
 * reports, and so is the account "Hidden".
 *
 *               two months ago   last month                                this month
 * income        1800 salary      2000 salary, 20.50 grocery refund
 * Groceries                      120.50, 50 of a 90 receipt                33.33
 * Treats (in it)                 8.80
 * Fun           60               30 of the same receipt
 * no category                    15
 * left out                       10 of the receipt, 40, 77 from Hidden,
 *                                300 moved to Savings
 */
const app = browserTests('reports', {
    seed: async (api) => {
        const make = maker(api);
        await api.put('/api/settings', { default_currency: 'GBP' });
        const current = await make.account('Current', { openingBalance: 1000 });
        const savings = await make.account('Savings', { type: 'savings', openingBalance: 500 });
        const hidden = await make.account('Hidden', { openingBalance: 100, excludedFromReports: true });
        const salary = await make.category('Salary', 'income');
        const food = await make.category('Food');
        const groceries = await make.category('Groceries', 'expense', { parentId: food.id });
        const treats = await make.category('Treats', 'expense', { parentId: groceries.id });
        const fun = await make.category('Fun');
        const internal = await make.category('Internal', 'expense', { excludedFromReports: true });

        await make.tx(current, `${M2}-05`, 1800, 'Pay', { categoryId: salary.id, vendor: 'Employer' });
        await make.tx(current, `${M2}-10`, -60, 'Film night', { categoryId: fun.id, vendor: 'Cinema' });
        await make.tx(current, `${M1}-03`, 2000, 'Pay', { categoryId: salary.id, vendor: 'Employer' });
        await make.tx(current, `${M1}-05`, -120.5, 'Weekly shop', { categoryId: groceries.id, vendor: 'Market' });
        await make.tx(current, `${M1}-06`, 20.5, 'Shop refund', { categoryId: groceries.id, vendor: 'Market' });
        await make.split(await make.tx(current, `${M1}-08`, -90, 'Big receipt', { vendor: 'Superstore' }), [[groceries, 50], [fun, 30], [internal, 10]]);
        await make.tx(current, `${M1}-09`, -15, 'Something', { vendor: 'Kiosk' });
        await make.tx(current, `${M1}-09`, -8.8, 'Chocolate', { categoryId: treats.id, vendor: 'Kiosk' });
        await make.tx(current, `${M1}-10`, -40, 'Moved about', { categoryId: internal.id, vendor: 'Broker' });
        await make.link(await make.tx(current, `${M1}-11`, -300, 'To savings'), await make.tx(savings, `${M1}-11`, 300, 'From current'));
        await make.tx(hidden, `${M1}-07`, -77, 'Not in reports', { categoryId: fun.id, vendor: 'Cinema' });
        await make.tx(current, `${M0}-01`, -33.33, 'Corner shop', { categoryId: groceries.id, vendor: 'Market' });
        return { current, savings, hidden, groceries, fun, internal, salary };
    },
});

const report = async (type) => {
    await app.view('reports');
    await app.page.selectOption('#report-type', type);
    await app.settle();
};
const period = async (from, to) => {
    if (!from) {
        await app.page.selectOption('#report-period-preset', 'last-3-months');
    } else {
        await app.page.selectOption('#report-period-preset', 'custom');
        await app.setDate('#report-start-date', from);
        await app.setDate('#report-end-date', to);
    }
    await app.click('#generate-report-btn');
};
const pickAccounts = async (...names) => {
    await app.page.locator('#report-account-multiselect .custom-multiselect-toggle').click();
    const options = app.page.locator('#report-account-multiselect .custom-multiselect-option');
    if (names.length === 0) await options.first().click();
    for (const name of names) await options.filter({ hasText: name }).click();
    await app.page.locator('#reports-view h2').click();
    await app.settle();
};
const card = (id) => app.text(`#${id}`);

app.feature('summary adds up the last three months', ['reports.summary', 'reports.filters'], async ({ page, text, shot }) => {
    await report('summary');
    assert.equal(await card('report-total-income'), '£3,820.50', '1800 + 2000 + 20.50');
    assert.equal(await card('report-total-expenses'), '£317.63', '60 + 120.50 + 80 of 90 + 15 + 8.80 + 33.33');
    assert.equal(await card('report-net-income'), '£3,502.87');
    assert.equal(await card('report-savings-rate'), '91.7%');
    const accounts = Object.fromEntries((await body(page, '#report-accounts-table')).map((r) => [r[0], r]));
    assert.deepEqual(Object.keys(accounts).sort(), ['Current', 'Savings'], 'the account left out of reports is not listed');
    assert.equal(accounts.Current[4], '£4,152.87', '1000 + 3820.50 - 667.63');
    assert.equal(accounts.Savings[4], '£800.00');
    assert.ok(!(await text('#report-summary')).includes('NaN'));
    await shot('summary');
});

app.feature('summary compares with the days before', ['reports.summary', 'reports.filters'], async () => {
    // 28 days, so the days before start inside the month before and hold its pay and film
    await report('summary');
    await period(`${M1}-01`, `${M1}-28`);
    assert.equal(await card('report-total-income'), '£2,020.50');
    assert.equal(await card('report-total-expenses'), '£224.30');
    assert.equal(await card('report-net-income'), '£1,796.20');
    assert.match(await card('report-income-change'), /^↑ 12\.3% /, '2020.50 against 1800');
    assert.match(await card('report-expenses-change'), /^↑ 273\.8% /, '224.30 against 60');
    assert.match(await card('report-net-change'), /^↑ 3\.2% /, '1796.20 against 1740');
    // Spending more is not good news, whatever way the arrow points
    assert.ok(!(await app.$('#report-expenses-change').getAttribute('class')).includes('positive'), 'more spending is not shown as good');
});

app.feature('one account keeps its own transfers, and its row agrees with the cards', ['reports.filters', 'reports.summary'], async ({ page }) => {
    await report('summary');
    await period();
    await pickAccounts('Current');
    try {
        assert.equal(await card('report-total-income'), '£3,820.50');
        assert.equal(await card('report-total-expenses'), '£617.63', '317.63 and the 300 that left it');
        const table = await body(page, '#report-accounts-table');
        assert.deepEqual(table.map((r) => r[0]), ['Current']);
        assert.equal(table[0][2], '£617.63', 'the account breakdown leaves out the excluded category too');
    } finally {
        await pickAccounts();
    }
});

app.feature('choosing the account that is left out of reports shows it', ['reports.filters'], async () => {
    await report('summary');
    await period();
    await pickAccounts('Hidden');
    try {
        assert.equal(await card('report-total-expenses'), '£77.00');
        await pickAccounts('Savings');
        assert.equal(await app.text('#report-account-multiselect .custom-multiselect-summary'), '2 accounts');
    } finally {
        await pickAccounts();
    }
    assert.equal(await card('report-total-expenses'), '£317.63', 'back to all accounts');
});

app.feature('spending by category and vendor', ['reports.spending'], async ({ page, shot }) => {
    await report('spending');
    await period();
    assert.deepEqual(await body(page, '#report-categories-table'), [
        ['Groceries', '£203.83', '64.2%', '3'],
        ['Fun', '£90.00', '28.3%', '2'],
        ['Uncategorized', '£15.00', '4.7%', '1'],
        ['Treats', '£8.80', '2.8%', '1'],
    ]);
    assert.deepEqual(await body(page, '#report-vendors-table'), [
        ['Market', '£153.83', '2'],
        ['Superstore', '£80.00', '1'],
        ['Cinema', '£60.00', '1'],
        ['Kiosk', '£23.80', '2'],
    ]);
    assert.match(await app.text('#report-spending-legend'), /Groceries £203\.83 64\.2% Fun £90\.00 28\.3%/);
    await shot('spending');
});

/** Click the slice whose middle is this far round the ring, 0 to 1 */
const clickSlice = async (turn) => {
    const canvas = app.$('#report-spending-chart');
    await canvas.scrollIntoViewIfNeeded();
    // The chart grows into place, and a click before it has misses
    await app.page.waitForFunction(() => { const c = document.getElementById('report-spending-chart'); const now = c.toDataURL(); const same = now === window.__last; window.__last = now; return same; }, null, { polling: 300 });
    const box = await canvas.boundingBox();
    const r = Math.min(box.width, box.height) / 2 * 0.8;
    const angle = (turn - 0.25) * 2 * Math.PI;
    await canvas.click({ position: { x: box.width / 2 + r * Math.cos(angle), y: box.height / 2 + r * Math.sin(angle) } });
    await app.page.waitForSelector('#transactions-view.active', { state: 'attached' });
    await app.settle();
};
const listed = () => app.page.locator('#transactions-table tbody .transaction-row').evaluateAll((trs) => trs.map((tr) => tr.innerText.replace(/\s+/g, ' ')));

app.feature('a slice opens the transactions behind it', ['reports.spending'], async ({ shot }) => {
    await report('spending');
    await period();
    await clickSlice(0.32);
    let found = await listed();
    assert.equal(found.length, 3, 'the three grocery payments, not the refund');
    for (const [name, amount] of [['Weekly shop', '120.50'], ['Big receipt', '50.00'], ['Corner shop', '33.33']]) {
        assert.ok(found.some((t) => t.includes(name) && t.includes(amount)), `${name} for ${amount} in ${found.join(' | ')}`);
    }
    await shot('drill-down');
    await report('spending');
    await clickSlice(0.642 + 0.14);
    found = await listed();
    assert.deepEqual(found.map((t) => t.match(/Film night|Big receipt|Not in reports/)?.[0]).sort(), ['Big receipt', 'Film night'], 'no payment from the account left out of reports');
});

app.feature('the slice of money with no category opens only what it counted', ['reports.spending'], async () => {
    await report('spending');
    await period();
    await clickSlice(0.642 + 0.283 + 0.0235);
    const found = await listed();
    assert.deepEqual(found.map((t) => t.match(/Something|To savings/)?.[0]), ['Something'], 'the £15 of the slice, not the transfer to savings');
});

app.feature('income and expenses in two tables', ['reports.income-expense'], async ({ page }) => {
    await report('income-expense');
    await period();
    assert.deepEqual(await body(page, '#report-income-table'), [['Salary', '£3,800.00', '2'], ['Groceries', '£20.50', '1']]);
    const spent = await body(page, '#report-expenses-table');
    assert.deepEqual([...spent].sort(), [['Fun', '£90.00', '2'], ['Groceries', '£203.83', '3'], ['Treats', '£8.80', '1'], ['Uncategorized', '£15.00', '1']]);
    assert.deepEqual(await body(page, '#report-income-expense-totals'), [['Total Income', '£3,820.50'], ['Total Expenses', '£317.63'], ['Net', '£3,502.87']]);
    await period('2001-01-01', '2001-12-31');
    assert.deepEqual(await body(page, '#report-income-table'), [['Nothing in this period']]);
    assert.deepEqual((await body(page, '#report-income-expense-totals')).map((r) => r[1]), ['£0.00', '£0.00', '£0.00']);
});

app.feature('cash flow month by month', ['reports.cashflow'], async ({ page, shot }) => {
    await report('cashflow');
    await period();
    assert.deepEqual(await body(page, '#report-cashflow-table'), [
        [monthName(M2), '£1,800.00', '£60.00', '£1,740.00', '£1,740.00'],
        [monthName(M1), '£2,020.50', '£224.30', '£1,796.20', '£3,536.20'],
        [monthName(M0), '£0.00', '£33.33', '-£33.33', '£3,502.87'],
    ]);
    assert.equal(await card('report-avg-income'), '£1,273.50');
    assert.equal(await card('report-avg-expenses'), '£105.88');
    assert.equal(await card('report-avg-net'), '£1,167.62');
    await shot('cashflow');
});

app.feature('category by month, sub-categories inside their parent', ['reports.category-monthly'], async ({ page, shot }) => {
    await report('category-monthly');
    await period();
    const t = '#category-monthly-table table';
    const dash = '—';
    const expected = {
        Food: [dash, '-£158.80', '-£33.33', '-£192.13'],
        Groceries: [dash, '-£158.80', '-£33.33', '-£192.13'],
        Treats: [dash, '-£8.80', dash, '-£8.80'],
        Fun: ['-£60.00', '-£30.00', dash, '-£90.00'],
        Salary: ['£1,800.00', '£2,000.00', dash, '£3,800.00'],
        Uncategorized: [dash, '-£15.00', dash, '-£15.00'],
        'Net total': ['£1,740.00', '£1,796.20', '-£33.33', '£3,502.87'],
    };
    const row = (n) => [n, ...expected[n]];
    assert.deepEqual(await body(page, t), ['Food', 'Groceries', 'Treats', 'Fun', 'Salary', 'Uncategorized', 'Net total'].map(row));
    await page.selectOption('#category-monthly-sort', 'total');
    await app.settle();
    assert.deepEqual((await body(page, t)).map((r) => r[0]), ['Salary', 'Food', 'Groceries', 'Treats', 'Fun', 'Uncategorized', 'Net total']);
    await shot('category-monthly');
    await page.selectOption('#category-monthly-sort', 'alpha');
    await app.settle();
});

app.feature('money flow draws every category with what it cost', ['reports.moneyflow'], async ({ page, shot }) => {
    const drawn = await chartText(page);
    await report('moneyflow');
    await period();
    const labels = await drawn('report-moneyflow-chart');
    await shot('moneyflow');
    // Refunds come off, so Groceries is 203.83 - 20.50 + the 8.80 of treats in it
    for (const label of ['Salary — £3,800.00', 'Fun — £90.00', 'Cash Flow', 'Food — £192.13']) {
        assert.ok(labels.includes(label), `${label} in ${labels.join(' | ')}`);
    }
    assert.ok(!labels.some((l) => l.includes('Internal')), 'a category left out of reports is not drawn');
    assert.ok(!await page.locator('#export-csv-btn').isVisible(), 'nothing to export here');
});

app.feature('money flow leaves over what the other reports do', ['reports.moneyflow'], async ({ page }) => {
    const drawn = await chartText(page);
    await report('moneyflow');
    await period();
    const labels = await drawn('report-moneyflow-chart');
    assert.ok(labels.includes('Surplus — £3,502.87'), `the net of the cash flow report in ${labels.join(' | ')}`);
    await period('2001-01-01', '2001-12-31');
    assert.match(await app.text('#report-moneyflow'), /No income or expenses in this period/);
});

const find = (table, name) => table.find((r) => r[0].trim() === name) ?? [];
const exported = async (type, format) => {
    const file = await app.download(`#export-${format}-btn`);
    // The message covers the buttons until it is gone
    await app.toast(new RegExp(`exported as ${format}`, 'i'));
    assert.ok(file.name.startsWith(`${type}_report_`) && file.name.endsWith(`.${format}`), file.name);
    return file;
};

for (const [type, check] of Object.entries({
    summary: (t) => {
        assert.equal(Number(find(t, 'Total Income')[1]), 3820.5);
        assert.equal(Number(find(t, 'Total Expenses')[1]), 317.63);
        assert.equal(Number(find(t, 'Net Income')[1]), 3502.87);
        assert.equal(Number(find(t, 'Current')[1]), 4152.87);
    },
    spending: (t) => {
        assert.deepEqual(find(t, 'Groceries'), ['Groceries', '203.83', '3', '64.2%']);
        assert.equal(Number(find(t, 'Uncategorized')[1]), 15);
        assert.equal(Number(find(t, 'Total')[1]), 317.63);
        assert.ok(!find(t, 'Internal').length);
    },
    'income-expense': (t) => {
        assert.equal(Number(find(t, 'Salary')[1]), 3800);
        assert.equal(Number(find(t, 'Net')[1]), 3502.87);
    },
    cashflow: (t) => {
        assert.deepEqual(find(t, M1).slice(1).map(Number), [2020.5, 224.3, 1796.2, 3536.2]);
        assert.deepEqual(find(t, M0).slice(1).map(Number), [0, 33.33, -33.33, 3502.87]);
    },
    'category-monthly': (t) => assert.deepEqual(find(t, 'Food').slice(1).map((v) => Number(v || 0)), [0, -158.8, -33.33, -192.13]),
})) {
    app.feature(`the ${type} files hold the figures on screen`, ['reports.export', `reports.${type}`], async () => {
        await report(type);
        await period();
        check(csv(await exported(type, 'csv')));
        const pdf = (await exported(type, 'pdf')).body;
        assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
        assert.ok(pdf.length > 5000, `a real document: ${pdf.length} bytes`);
        assert.match(pdf.subarray(-20).toString('latin1'), /%%EOF/);
    });
}

app.feature('the dashboard tile agrees with the report', ['reports.summary', 'dashboard.tiles'], async ({ api }) => {
    // The same month asked for by the report page and by the dashboard
    const q = `startDate=${M1}-01&endDate=${M1}-28`;
    const summary = await api.get(`/api/reports/summary?${q}`);
    const spending = await api.get(`/api/reports/spending?${q}`);
    const income = await api.get(`/api/reports/income?${q}&groupBy=category`);
    assert.equal(summary.totals.totalExpenses, 224.3);
    assert.equal(spending.totals.amount, 224.3);
    assert.equal(income.totals.amount, 2020.5);
    for (const groupBy of ['category', 'month', 'account']) {
        assert.equal((await api.get(`/api/reports/spending?${q}&groupBy=${groupBy}`)).totals.amount, 224.3, `grouped by ${groupBy}`);
    }
});
