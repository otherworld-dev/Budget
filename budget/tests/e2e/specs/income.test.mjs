import { assert, browserTests, dates } from '../lib/app.mjs';
import { php, runJob } from '../lib/server.mjs';

const app = browserTests('income', {
    seed: async (api) => {
        const account = await api.post('/api/accounts', { name: 'Everyday', type: 'checking', currency: 'GBP', balance: 100 });
        const pay = await api.post('/api/categories', { name: 'Pay', type: 'income' });
        return { account, pay };
    },
});

const card = (name) => app.page.locator('#income-list .income-card').filter({ has: app.page.locator(`.income-name:text-is("${name}")`) });
const part = async (name, what) => (await card(name).locator(`.income-${what}`).first().innerText()).replace(/\s+/g, ' ').trim();
const press = (name, button) => card(name).locator(`.income-${button}-btn`).click();
const balance = async () => Number((await app.api.get(`/api/accounts/${app.data.account.id}`)).balance);
const undoBar = () => app.page.locator('.undo-notification').last();
const save = () => app.click('#income-form button[type="submit"]');
const make = (name, amount, extra = {}) => app.api.post('/api/recurring-income', { name, amount, frequency: 'weekly', accountId: app.data.account.id, categoryId: app.data.pay.id, ...extra });
const get = (income) => app.api.get(`/api/recurring-income/${income.id}`);
const booked = async () => (await app.api.get('/api/transactions?limit=100')).transactions.filter((t) => t.type === 'credit').map((t) => [t.date, Number(t.amount), t.categoryId]);
const owedSince = (income, date) => php(`\\OC::$server->get(\\OCP\\IDBConnection::class)->executeStatement(
    'UPDATE *PREFIX*budget_recurring_income SET next_expected_date = ?, start_date = ? WHERE id = ?', ['${date}', '${date}', ${income.id}]);`);
const clear = async () => {
    for (const i of await app.api.get('/api/recurring-income')) await app.api.del(`/api/recurring-income/${i.id}`);
    for (const t of (await app.api.get('/api/transactions?limit=100')).transactions) await app.api.del(`/api/transactions/${t.id}`).catch(() => {});
};
const visible = async () => {
    const out = [];
    for (const c of await app.page.locator('#income-list .income-card').all()) if (await c.isVisible()) out.push(await c.locator('.income-name').innerText());
    return out.sort();
};

app.feature('add, edit and delete recurring income', ['income.create'], async ({ page, $, click, text, confirm, toast, shot }) => {
    await app.view('income');
    assert.ok(await $('#empty-income').isVisible());
    const add = async (name, amount, frequency) => {
        await click('#add-income-btn');
        await page.fill('#income-name', name);
        await page.fill('#income-amount', String(amount));
        await page.selectOption('#income-frequency', frequency);
    };
    await add('Salary', 2500, 'monthly');
    await page.fill('#income-expected-day', '31');
    await page.fill('#income-source', 'Acme & Co');
    assert.ok(await $('#income-auto-create').isDisabled(), 'needs an account to go to');
    await page.selectOption('#income-account', String(app.data.account.id));
    await page.selectOption('#income-category', String(app.data.pay.id));
    // A bonus in December
    if (!await $('#income-month-grid').isVisible()) await click('#income-month-amounts summary');
    await page.fill('#income-month-grid label[data-month="12"] input', '3700');
    await $('#income-form button[type="submit"]').dblclick();
    await toast('Income source created successfully');
    await app.settle();
    assert.equal(await card('Salary').count(), 1);
    const now = new Date();
    const last = dates.inMonth(1, 0);
    assert.equal(await part('Salary', 'next-date'), last, 'the 31st is the last day of a shorter month');
    assert.equal(await part('Salary', 'amount'), now.getMonth() === 11 ? '£3,700.00' : '£2,500.00', 'what the next one will be');
    assert.match(await card('Salary').innerText(), /Acme & Co/);

    await add('Tutoring', 30, 'weekly');
    await app.setDate('#income-start-date', dates.day(3));
    assert.ok(await $('#income-expected-day').isDisabled());
    await save();
    await toast('Income source created successfully');
    assert.equal(await part('Tutoring', 'next-date'), dates.day(3));
    await add('Interest', 60, 'quarterly');
    await page.fill('#income-expected-day', '10');
    await page.selectOption('#income-expected-month', '2');
    const months = await $('#income-month-grid label:not([hidden])').evaluateAll((all) => all.map((l) => Number(l.dataset.month)));
    assert.deepEqual(months, [2, 5, 8, 11], 'only the months it comes in');
    await save();
    await toast('Income source created successfully');
    assert.ok([2, 5, 8, 11].includes(Number((await part('Interest', 'next-date')).slice(5, 7))));
    await add('Tax refund', 90, 'one-time');
    await app.setDate('#income-start-date', dates.day(-1));
    await save();
    await toast('Income source created successfully');
    assert.equal(await part('Tax refund', 'next-date'), dates.day(-1));
    // (11 × 2,500 + 3,700) ÷ 12 = 2,600, 30 × 52 ÷ 12 = 130, 60 ÷ 3 = 20; a one-off is not monthly
    assert.equal(await text('#income-monthly-total'), '£2,750.00');
    assert.equal(await text('#income-active-count'), '4');
    await shot('list');

    await press('Salary', 'edit');
    assert.deepEqual([await $('#income-amount').inputValue(), await $('#income-month-grid label[data-month="12"] input').inputValue(), await $('#income-source').inputValue()], ['2500', '3700', 'Acme & Co']);
    await page.fill('#income-amount', '2400.50');
    await page.fill('#income-month-grid label[data-month="12"] input', '');
    await page.fill('#income-name', 'Wages');
    await save();
    await toast('Income source updated successfully');
    await app.open('income');
    assert.equal(await part('Wages', 'amount'), '£2,400.50');
    assert.equal(await text('#income-monthly-total'), '£2,550.50');
    await press('Wages', 'delete');
    await confirm(false);
    assert.equal(await card('Wages').count(), 1);
    await press('Wages', 'delete');
    await confirm();
    await toast('Income source deleted successfully');
    assert.equal(await card('Wages').count(), 0);
    await clear();
});

app.feature('receive income, undo it and skip one', ['income.receive'], async ({ confirm, toast, text, shot }) => {
    const { pay } = app.data;
    const shifts = await make('Shifts', 45.5, { startDate: dates.day(2) });
    await app.open('income');
    await card('Shifts').locator('.income-received-btn').dblclick();
    await undoBar().waitFor();
    await app.settle();
    assert.match(await undoBar().innerText(), /Transaction created/);
    assert.equal(await balance(), 145.5);
    assert.deepEqual(await booked(), [[dates.today(), 45.5, pay.id]]);
    assert.equal((await get(shifts)).nextExpectedDate, dates.day(9), 'one receipt, one week on');
    assert.equal((await part('Shifts', 'status')).toLowerCase(), 'received');
    assert.equal(await text('#income-received-count'), '1');
    await shot('received');
    await undoBar().locator('.undo-btn').click();
    await toast('Action undone');
    await app.settle();
    assert.equal(await balance(), 100);
    assert.deepEqual([await part('Shifts', 'next-date'), (await get(shifts)).lastReceivedDate], [dates.day(2), null]);

    await press('Shifts', 'skip');
    await confirm(false);
    assert.equal(await part('Shifts', 'next-date'), dates.day(2));
    await press('Shifts', 'skip');
    await confirm();
    await undoBar().waitFor();
    assert.equal(await part('Shifts', 'next-date'), dates.day(9));
    assert.deepEqual([await balance(), await text('#income-received-count')], [100, '0']);
    await undoBar().locator('.undo-btn').click();
    await toast('Action undone');
    await app.settle();
    assert.equal(await part('Shifts', 'next-date'), dates.day(2));

    // One-off income is complete once it has come
    await make('Refund', 20, { frequency: 'one-time', startDate: dates.day(-1) });
    await app.open('income');
    assert.equal(await card('Refund').locator('.income-skip-btn').count(), 0);
    await press('Refund', 'received');
    await undoBar().waitFor();
    assert.equal((await part('Refund', 'status')).toLowerCase(), 'completed');
    assert.equal(await balance(), 120);
    await undoBar().locator('.undo-btn').click();
    await toast('Action undone');
    assert.equal(await balance(), 100);
    await clear();
});

app.feature('income that books itself, with the amount of its month', ['income.receive', 'income.create'], async () => {
    // The date it was due a week ago, and the other amount for that month
    const due = dates.day(-7);
    const auto = await make('Rent in', 200, { startDate: dates.day(2), autoCreateEnabled: true });
    await app.api.put(`/api/recurring-income/${auto.id}`, { monthAmounts: { [Number(due.slice(5, 7))]: 250 } });
    await owedSince(auto, due);
    await runJob('BillReminderJob');
    const rows = (await booked()).map((r) => r.slice(0, 2)).sort();
    const today = dates.today().slice(5, 7) === due.slice(5, 7) ? 250 : 200;
    assert.deepEqual(rows, [[due, 250], [dates.today(), today]]);
    assert.equal(await balance(), 100 + 250 + today);
    await app.open('income');
    assert.equal((await get(auto)).nextExpectedDate, dates.day(7));
    await clear();
});

app.feature('income tabs and cards', ['income.filters'], async ({ click, text }) => {
    await make('Soon', 10, { startDate: dates.day(4) });
    await make('Late', 20, { frequency: 'one-time', startDate: dates.day(-2) });
    const had = await make('Had', 30, { startDate: dates.day(1) });
    await app.api.post(`/api/recurring-income/${had.id}/received`, { receivedDate: dates.today(), createTransaction: true, expectedDate: dates.day(1) });
    await app.open('income');
    assert.deepEqual(await visible(), ['Had', 'Late', 'Soon']);
    const status = {};
    for (const n of await visible()) status[n] = (await part(n, 'status')).toLowerCase();
    assert.deepEqual(status, { Had: 'received', Late: 'overdue', Soon: 'expected soon' });
    const expected = [dates.day(4), dates.day(-2), dates.day(8)].filter((d) => d.startsWith(dates.month())).length;
    assert.deepEqual([await text('#income-expected-count'), await text('#income-received-count'), await text('#income-active-count'), await text('#income-monthly-total')],
        [String(expected), '1', '3', '£173.33']);
    await click('.income-tabs [data-filter="received"]');
    assert.deepEqual(await visible(), ['Had']);
    await click('.income-tabs [data-filter="expected"]');
    assert.ok((await visible()).includes('Soon') && !(await visible()).includes('Had'));
});

app.feature('the income tab holds after one of them has come', ['income.filters'], async ({ click, settle }) => {
    await clear();
    await make('First', 10, { startDate: dates.day(3) });
    await make('Second', 10, { startDate: dates.day(4) });
    await app.open('income');
    await click('.income-tabs [data-filter="expected"]');
    assert.deepEqual(await visible(), ['First', 'Second']);
    await press('First', 'received');
    await undoBar().waitFor();
    await settle();
    assert.deepEqual(await visible(), ['Second'], 'the tab is still Expected Soon');
});

app.feature('Expected Soon is the next seven days', ['income.filters'], async ({ click }) => {
    await clear();
    await make('In a week', 10, { startDate: dates.day(7) });
    await make('In a while', 10, { startDate: dates.day(20) });
    await app.open('income');
    await click('.income-tabs [data-filter="expected"]');
    assert.deepEqual(await visible(), ['In a week']);
});

app.feature('find income in what came in before', ['income.detect'], async ({ page, $, click, toast, api, shot }) => {
    await clear();
    const { account, pay } = app.data;
    for (const n of [-5, -4, -3, -2, -1]) {
        await api.post('/api/transactions', { accountId: account.id, date: dates.inMonth(n, 25), amount: 1850, type: 'credit', description: 'ACME PAYROLL', categoryId: pay.id });
        await api.post('/api/transactions', { accountId: account.id, date: dates.inMonth(n, 5), amount: 12, type: 'debit', description: 'NOT INCOME' });
    }
    await api.post('/api/transactions', { accountId: account.id, date: dates.inMonth(-1, 3), amount: 70, type: 'credit', description: 'Sold a bike' });
    await app.open('income');
    await click('#detect-income-btn');
    const items = $('#detected-income-list .detected-bill-item');
    await items.first().waitFor();
    assert.equal(await items.count(), 1, 'one that repeats, and nothing going out');
    assert.match((await items.first().innerText()).replace(/\s+/g, ' '), /£1,850\.00.*monthly.*5 occurrences/i);
    await shot('detected');
    await items.first().locator('input').uncheck();
    await click('#add-selected-income-btn');
    await toast('Please select at least one income source');
    await items.first().locator('input').check();
    await click('#add-selected-income-btn');
    await toast('1 income source added successfully');
    const [made] = await api.get('/api/recurring-income');
    assert.deepEqual([made.frequency, made.expectedDay, Number(made.amount), made.accountId, made.categoryId], ['monthly', 25, 1850, account.id, pay.id]);
    assert.equal(await $('#income-list .income-card').count(), 1);
    await click('#detect-income-btn');
    await toast('No recurring income patterns found');
    assert.ok(page);
});
