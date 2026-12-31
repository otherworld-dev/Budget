import { assert, browserTests, dates } from '../lib/app.mjs';
import { body, csv, maker, rows } from './reports-help.mjs';

const today = dates.today();
const Y = Number(today.slice(0, 4));
const next = String(Y + 1);
const thisMonth = Number(today.slice(5, 7));
const JUNE = 6;
const DECEMBER = 12;

/*
 * Next year's calendar is the one looked at, so what it holds does not depend
 * on the day this runs. Out of House, which holds 2000:
 *   Rent 100 a month, Insurance 240 in June, 50 a month moved to Savings.
 * Food's budget of 300 a month is put in the calendar. Out of Wallet, Phone
 * (20) and Cinema (10) were paid today, and Cinema was then switched off.
 */
const app = browserTests('reports-calendar', {
    seed: async (api) => {
        const make = maker(api);
        await api.put('/api/settings', { default_currency: 'GBP' });
        const house = await make.account('House', { openingBalance: 2000 });
        const savings = await make.account('Savings', { type: 'savings', openingBalance: 100 });
        const wallet = await make.account('Wallet', { openingBalance: 500 });
        const food = await make.category('Food');
        await api.put(`/api/categories/${food.id}`, { budgetAmount: 300, budgetPeriod: 'monthly', showInCalendar: true });
        const bill = (name, amount, account, more = {}) => api.post('/api/bills', {
            name, amount, accountId: account.id, frequency: 'monthly', dueDay: 1, startDate: `${next}-01-01`, createTransaction: false, ...more,
        });
        await bill('Rent', 100, house);
        await bill('Insurance', 240, house, { frequency: 'yearly', dueDay: 15, dueMonth: JUNE });
        await bill('Put by', 50, house, { isTransfer: true, destinationAccountId: savings.id });
        const fromToday = { dueDay: Number(today.slice(8)), startDate: today };
        const phone = await bill('Phone', 20, wallet, fromToday);
        const cinema = await bill('Cinema', 10, wallet, fromToday);
        for (const paid of [phone, cinema]) await api.post(`/api/bills/${paid.id}/paid`, { paidDate: today, recordPayment: true });
        await api.put(`/api/bills/${cinema.id}`, { active: false });
        return { house, savings, wallet };
    },
});

const TABLE = '#bills-calendar-table';
const calendar = async ({ year = next, status = 'active', account = '', transfers = true, budgets = false, view = 'table' } = {}) => {
    const { page } = app;
    if (await page.locator('#report-bills-calendar').isHidden()) {
        await app.view('reports');
        await page.selectOption('#report-type', 'bills-calendar');
        await app.settle();
    }
    await page.selectOption('#bills-calendar-year', year);
    await page.selectOption('#bills-calendar-status', status);
    await page.selectOption('#bills-calendar-account', account);
    await page.selectOption('#bills-calendar-view', view);
    await page.setChecked('#bills-calendar-include-transfers', transfers);
    await page.setChecked('#bills-calendar-include-budgets', budgets);
    await page.locator('#generate-bills-calendar-btn').click();
    await app.settle();
};
const named = async (name) => (await rows(app.page, TABLE)).find((r) => r[0].startsWith(name));
const names = async () => (await body(app.page, TABLE)).map((r) => r[0]);

app.feature('a year of bills, month by month', ['reports.bills-calendar'], async ({ shot }) => {
    await calendar();
    assert.deepEqual((await names()).sort(), ['Insurance', 'Phone', 'Put by Transfer', 'Rent']);
    assert.deepEqual((await named('Rent')).slice(1), Array(12).fill('£100.00'));
    const insurance = await named('Insurance');
    assert.equal(insurance[JUNE], '£240.00');
    assert.equal(insurance.slice(1).filter(Boolean).length, 1, 'once a year');
    const totals = await named('Monthly Totals');
    assert.equal(totals[1], '£170.00', 'rent, the transfer and the phone');
    assert.equal(totals[JUNE], '£410.00');
    await shot('bills-calendar');
});

app.feature('a month that was paid is crossed out', ['reports.bills-calendar'], async ({ page }) => {
    await calendar({ year: String(Y) });
    const paid = page.locator(`${TABLE} tbody tr`, { hasText: 'Phone' }).locator('td').nth(thisMonth);
    assert.equal(await paid.innerText(), '£20.00');
    assert.match(await paid.getAttribute('title'), /paid/i);
    assert.match(await paid.evaluate((td) => getComputedStyle(td).textDecorationLine), /line-through/);
});

app.feature('choose which bills are in the calendar', ['reports.bills-calendar'], async ({ page, text }) => {
    await calendar({ transfers: false });
    assert.deepEqual((await names()).sort(), ['Insurance', 'Phone', 'Rent']);
    assert.equal((await named('Monthly Totals'))[1], '£120.00');

    await calendar({ status: 'inactive', year: String(Y), budgets: true });
    assert.deepEqual(await names(), ['Cinema'], 'what was paid before it stopped');
    assert.match(await text('#bills-calendar-budget-hint'), /never an inactive bill/);

    await calendar({ status: 'all', year: String(Y) });
    for (const name of ['Cinema', 'Phone']) assert.ok((await names()).includes(name), name);
    await calendar({ status: 'all' });
    assert.ok(!(await names()).includes('Cinema'), 'it asks for nothing next year');

    await calendar({ budgets: true });
    assert.equal((await named('Food'))[1], '£300.00');
    assert.equal((await named('Monthly Totals'))[1], '£470.00');
    assert.equal(await page.locator('#bills-calendar-budget-hint').isVisible(), false);
});

app.feature('the balance of one account, carried through the year', ['reports.bills-calendar'], async ({ page, data, shot }) => {
    await calendar();
    assert.match((await rows(page, TABLE)).at(-1)[0], /Pick an account above/);

    await calendar({ account: String(data.house.id) });
    assert.deepEqual((await names()).sort(), ['Insurance', 'Put by Transfer', 'Rent']);
    let balance = await named('Projected balance');
    assert.equal(balance[1], '£1,850.00', '2000 less 100 and 50');
    assert.equal(balance[5], '£1,250.00');
    assert.equal(balance[JUNE], '£860.00');
    assert.equal(balance[DECEMBER], '-£40.00');
    assert.equal(await page.locator('.balance-cell.negative').count(), 1);
    assert.match(await page.locator('.balance-after-row').getAttribute('title'), /£2,000\.00.*Lowest: -£40\.00 in December/);
    await shot('bills-calendar-balance');

    await calendar({ account: String(data.house.id), transfers: false });
    balance = await named('Projected balance');
    assert.equal(balance[DECEMBER], '-£40.00', 'the money moves whether or not transfers are listed');

    await calendar({ account: String(data.savings.id) });
    assert.equal((await named('Projected balance'))[DECEMBER], '£700.00', '100 and twelve times 50 in');

    await calendar({ account: String(data.house.id), year: String(Y - 1) });
    assert.match((await rows(page, TABLE)).at(-1)[0], /only shown for this year and later/);
});

app.feature('the calendar as a heatmap', ['reports.bills-calendar'], async ({ page, shot }) => {
    await calendar({ view: 'heatmap', budgets: true });
    const months = page.locator('#bills-calendar-heatmap .heatmap-month');
    assert.equal(await months.count(), 12);
    const heat = (n) => months.nth(n - 1).evaluate((m) => Number(m.style.getPropertyValue('--heat')));
    assert.match(await months.nth(0).innerText(), /January\s+3 bills\s+£470\.00\s+£300\.00 budgeted/i);
    assert.match(await months.nth(JUNE - 1).innerText(), /June\s+4 bills\s+£710\.00/i);
    assert.equal(await heat(JUNE), 1, 'the dearest month is the darkest');
    assert.equal(await heat(1), 0.662, '470 of 710');
    assert.equal(await page.locator('#bills-calendar-table-container').isVisible(), false);
    await shot('bills-calendar-heatmap');
});

app.feature('the files hold what the calendar shows', ['reports.bills-calendar', 'reports.export'], async ({ data, download, toast }) => {
    await calendar({ account: String(data.house.id) });
    const table = csv(await download('#export-csv-btn'));
    await toast(/exported as csv/i);
    const line = (name) => table.find((r) => r[0].startsWith(name));
    assert.deepEqual(line('Rent'), ['Rent', '100.00', 'monthly', ...Array(12).fill('100.00'), '1,200.00']);
    assert.equal(line('Insurance').at(-1), '240.00');
    assert.equal(line('Total').at(-1), '2,040.00', '1200, 240 and 600');
    assert.equal(line('Projected balance').at(2 + DECEMBER), '-40.00');
    const pdf = await download('#export-pdf-btn');
    assert.equal(pdf.body.subarray(0, 5).toString(), '%PDF-');
    assert.ok(pdf.body.length > 5000);
});
