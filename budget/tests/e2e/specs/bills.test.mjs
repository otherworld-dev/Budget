import { assert, browserTests, dates } from '../lib/app.mjs';
import { php } from '../lib/server.mjs';

const app = browserTests('bills', {
    others: ['tabs'],
    seed: async (api) => {
        const account = await api.post('/api/accounts', { name: 'Everyday', type: 'checking', currency: 'GBP', balance: 1000 });
        const home = await api.post('/api/categories', { name: 'Home', type: 'expense' });
        const fun = await api.post('/api/categories', { name: 'Fun', type: 'expense' });
        const tag = await api.post('/api/tags/global', { name: 'Shared', color: '#336699' });
        return { account, home, fun, tag };
    },
});

/** The first day-of-the-month from a date on, in the months given; past a month's end it is its last day */
const nextOn = (day, months = null, from = dates.today()) => {
    for (let n = 0; ; n++) {
        const month = dates.month(n);
        const last = new Date(Number(month.slice(0, 4)), Number(month.slice(5)), 0).getDate();
        const date = `${month}-${String(Math.min(day, last)).padStart(2, '0')}`;
        if (date >= from && (!months || months.includes(Number(month.slice(5))))) return date;
    }
};
const card = (name) => app.page.locator('#bills-list .bill-card').filter({ has: app.page.locator(`.bill-name:text-is("${name}")`) });
const part = async (name, what) => (await card(name).locator(`.bill-${what}`).first().innerText()).replace(/\s+/g, ' ').trim();
const saved = async (name) => (await app.api.get('/api/bills')).find((b) => b.name === name);
const save = () => app.click('#bill-form button[type="submit"]');
const add = async (name, amount, frequency) => {
    await app.click('#add-bill-btn');
    await app.page.fill('#bill-name', name);
    await app.page.fill('#bill-amount', String(amount));
    await app.page.selectOption('#bill-frequency', frequency);
};
const visible = async () => {
    const out = [];
    for (const c of await app.page.locator('#bills-list .bill-card').all()) if (await c.isVisible()) out.push(await c.locator('.bill-name').innerText());
    return out.sort();
};
const cards = async () => Promise.all(['due-count', 'overdue-count', 'monthly-total', 'paid-count'].map((id) => app.text(`#bills-${id}`)));

app.feature('add a bill of each frequency', ['bills.create', 'bills.filters'], async ({ page, $, click, toast, shot }) => {
    await app.view('bills');
    assert.ok(await $('#empty-bills').isVisible());
    const bills = [
        ['Milk', 6, 'weekly', { start: dates.day(3) }, dates.day(3), 'Weekly', 26],
        ['Window cleaner', 12, 'biweekly', { start: dates.day(9) }, dates.day(9), 'Bi-Weekly', 26],
        ['Help', 50, 'semi-monthly', { day: 10 }, [nextOn(10), nextOn(25)].sort()[0], 'Semi-Monthly', 100],
        ['Rent', 500, 'monthly', { day: 31 }, nextOn(31), 'Monthly', 500],
        ['Water', 90, 'quarterly', { day: 31, month: 2 }, nextOn(31, [2, 5, 8, 11]), 'Quarterly', 30],
        ['Boiler', 60, 'semi-annually', { day: 15, month: 3 }, nextOn(15, [3, 9]), 'Semi-Annually', 10],
        ['Insurance', 240, 'yearly', { day: 5, month: 4 }, nextOn(5, [4]), 'Yearly', 20],
        ['Council', 36, 'custom', { day: 20, months: [1, 7] }, nextOn(20, [1, 7]), 'Custom', 6],
        ['Plumber', 75, 'one-time', { start: dates.day(-3) }, dates.day(-3), 'One-Time', 0],
    ];
    for (const [name, amount, frequency, when, due, label] of bills) {
        await add(name, amount, frequency);
        if (when.day) await page.fill('#bill-due-day', String(when.day));
        if (when.month) await page.selectOption('#bill-due-month', String(when.month));
        if (when.start) await app.setDate('#bill-start-date', when.start);
        for (const m of when.months || []) await $('#bill-custom-months label').filter({ has: page.locator(`input[value="${m}"]`) }).click();
        if (when.months) await shot('custom-months');
        await page.selectOption('#bill-account', String(app.data.account.id));
        await page.uncheck('#bill-create-transaction');
        await save();
        await toast('Bill created successfully');
        assert.deepEqual([await part(name, 'due-date'), await part(name, 'frequency'), await part(name, 'amount')], [due, label, `£${amount}.00`], name);
    }
    assert.equal(await part('Plumber', 'status'), 'OVERDUE');
    const thisMonth = bills.filter((b) => b[4].startsWith(dates.month())).length;
    // By the month: 26 + 26 + 100 + 500 + 30 + 10 + 20 + 6; a one-off is not part of it
    assert.deepEqual(await cards(), [String(thisMonth), '1', '£718.00', '0']);
    await shot('list');
    await app.open('bills');
    assert.equal(await $('#bills-list .bill-card').count(), 9);
});

app.feature('what the bill form refuses', ['bills.create'], async ({ page, $, click, toast }) => {
    await app.open('bills');
    const count = (await app.api.get('/api/bills')).length;
    await add('No date', 5, 'one-time');
    await $('#bill-form').evaluate((f) => { f.noValidate = true; });
    await save();
    await toast('Choose the date this bill is due');
    await page.selectOption('#bill-frequency', 'custom');
    await save();
    await toast('Please select at least one month');
    await click('#bill-modal .cancel-btn');
    assert.equal((await app.api.get('/api/bills')).length, count);
    // Twice on Save adds one
    await add('Once', 5, 'monthly');
    await $('#bill-form button[type="submit"]').dblclick();
    await toast('Bill created successfully');
    await app.settle();
    assert.equal(await card('Once').count(), 1);
    await app.api.del(`/api/bills/${(await saved('Once')).id}`);
});

app.feature('a bill books its next payment without spending it', ['bills.create'], async ({ page, toast, api, $ }) => {
    await app.open('bills');
    const due = dates.day(12);
    await add('Phone', 25, 'weekly');
    await app.setDate('#bill-start-date', due);
    await page.selectOption('#bill-account', String(app.data.account.id));
    await page.selectOption('#bill-category', String(app.data.home.id));
    await app.settle();
    await $('#bill-tags-container .tag-option', { hasText: 'Shared' }).click();
    await page.fill('#bill-notes', 'On the family plan');
    await save();
    await toast('Bill created successfully');
    const bill = await saved('Phone');
    assert.deepEqual(bill.tagIds, [app.data.tag.id]);
    await app.view('transactions');
    const line = $('#transactions-table tbody tr', { hasText: 'Phone' });
    assert.match((await line.innerText()).toLowerCase(), /scheduled/);
    assert.equal(Number((await api.get(`/api/accounts/${app.data.account.id}`)).balance), 1000);
    await api.del(`/api/bills/${bill.id}`);
});

app.feature('edit and delete a bill', ['bills.edit'], async ({ page, $, confirm, toast, api }) => {
    const made = await api.post('/api/bills', { name: 'Broadband', amount: 30, frequency: 'monthly', dueDay: 31, accountId: app.data.account.id, categoryId: app.data.home.id, notes: 'Old notes' });
    await app.open('bills');
    await card('Broadband').locator('.bill-edit-btn').click();
    await app.settle();
    assert.deepEqual([await $('#bill-name').inputValue(), await $('#bill-amount').inputValue(), await $('#bill-due-day').inputValue(), await $('#bill-notes').inputValue()],
        ['Broadband', '30', '31', 'Old notes']);
    await page.fill('#bill-name', 'Fibre & <b>phone</b>');
    await page.fill('#bill-amount', '32.50');
    await page.selectOption('#bill-frequency', 'quarterly');
    await page.selectOption('#bill-due-month', '1');
    await page.fill('#bill-due-day', '15');
    await save();
    await toast('Bill updated successfully');
    await app.open('bills');
    assert.equal(await part('Fibre & <b>phone</b>', 'amount'), '£32.50');
    // Its payment this month was still owed, so the first one from this month on
    const due = nextOn(15, [1, 4, 7, 10], `${dates.month()}-01`);
    assert.equal(await part('Fibre & <b>phone</b>', 'due-date'), due);
    const waiting = (await api.get('/api/transactions?limit=100')).transactions.filter((t) => t.billId === made.id);
    assert.deepEqual(waiting.map((t) => [t.date, Number(t.amount), t.status]), [[due, 32.5, 'scheduled']], 'its booked payment moved along');

    await card('Fibre & <b>phone</b>').locator('.bill-delete-btn').click();
    await confirm(false);
    assert.equal(await card('Fibre & <b>phone</b>').count(), 1);
    await card('Fibre & <b>phone</b>').locator('.bill-delete-btn').click();
    await confirm();
    await toast('Bill deleted successfully');
    assert.equal(await card('Fibre & <b>phone</b>').count(), 0);
    assert.equal((await api.get('/api/transactions?limit=100')).transactions.filter((t) => /Fibre|Broadband/.test(t.description)).length, 0);
});

app.feature('tabs and summary cards', ['bills.filters'], async ({ shot }) => {
    const api = app.as('tabs');
    const account = await api.post('/api/accounts', { name: 'Bank', type: 'checking', currency: 'GBP', balance: 500 });
    const make = (name, start, extra = {}) => api.post('/api/bills', { name, amount: 10, frequency: 'monthly', startDate: start, dueDay: Number(start.slice(8)), accountId: account.id, createTransaction: false, ...extra });
    await make('Soon', dates.day(5));
    await make('Later', dates.day(20));
    const paid = await make('Settled', dates.day(2));
    await api.post(`/api/bills/${paid.id}/paid`, { recordPayment: true });
    await api.post('/api/bills', { name: 'Late', amount: 10, frequency: 'one-time', startDate: dates.day(-2), accountId: account.id, createTransaction: false });
    const late = await make('Late too', dates.day(-40), {});
    await php(`\\OC::$server->get(\\OCP\\IDBConnection::class)->executeStatement('UPDATE *PREFIX*budget_bills SET next_due_date = ? WHERE id = ?', ['${dates.day(-8)}', ${late.id}]);`);
    await app.inBrowserAs('tabs', async ({ page, $, click, settle }) => {
        await app.open('bills');
        const news = $('.budget-dialog .budget-dialog-confirm');
        if (await news.isVisible()) { await news.click(); await settle(); }
        const tab = (name) => click(`.bills-tabs [data-filter="${name}"]`);
        assert.deepEqual(await visible(), ['Late', 'Late too', 'Later', 'Settled', 'Soon']);
        const status = {};
        for (const name of await visible()) status[name] = (await part(name, 'status')).toLowerCase();
        assert.deepEqual(status, { Late: 'overdue', 'Late too': 'overdue', Later: 'upcoming', Settled: 'paid', Soon: 'due soon' });
        const due = [dates.day(5), dates.day(20), dates.day(-2), dates.day(-8)].filter((d) => d.startsWith(dates.month())).length;
        assert.deepEqual(await cards(), [String(due), '2', '£40.00', '1']);
        await tab('due');
        const soon = await visible();
        assert.ok(soon.includes('Soon') && !soon.some((n) => /Late$|Late too|Settled/.test(n)), String(soon));
        await tab('paid');
        assert.deepEqual(await visible(), ['Settled']);
        await tab('overdue');
        assert.deepEqual(await visible(), ['Late', 'Late too']);
        await shot('overdue');
    });
});

app.feature('a tab keeps to what it says after a payment', ['bills.filters'], async () => {
    await app.inBrowserAs('tabs', async ({ page, $, click, settle }) => {
        await app.open('bills');
        await click('.bills-tabs [data-filter="overdue"]');
        await card('Late').locator('.bill-paid-btn').click();
        await $('.undo-notification').waitFor();
        await settle();
        assert.match(await page.locator('.bills-tabs [data-filter="overdue"]').getAttribute('class'), /active/);
        assert.deepEqual(await visible(), ['Late too']);
    });
});

app.feature('a bill split over categories', ['bills.split-template'], async ({ page, $, click, toast, api, text }) => {
    const { home, fun, account } = app.data;
    await app.open('bills');
    await add('Bundle', 50, 'monthly');
    await page.selectOption('#bill-account', String(account.id));
    await app.setDate('#bill-start-date', dates.day(4));
    await page.fill('#bill-due-day', String(Number(dates.day(4).slice(8))));
    await page.check('#bill-split-enabled');
    await app.settle();
    const rows = $('#bill-split-rows .bill-split-row');
    while (await rows.count() < 2) await click('#bill-add-split-btn');
    const fill = async (i, amount, category, description) => {
        await rows.nth(i).locator('.bill-split-amount').fill(String(amount));
        await rows.nth(i).locator('.bill-split-category').selectOption(String(category.id));
        await rows.nth(i).locator('.bill-split-description').fill(description);
    };
    await fill(0, 35, home, 'Internet');
    await fill(1, 20, fun, 'Films');
    assert.equal(await text('#bill-split-remaining'), '£5.00 over');
    app.expectHttp(400, '/api/bills');
    await save();
    assert.ok(await $('#bill-modal').isVisible(), 'the parts have to add up');
    await fill(1, 15, fun, 'Films');
    assert.equal(await text('#bill-split-remaining'), 'Balanced');
    await app.page.evaluate(() => document.querySelectorAll('.budget-toast').forEach((e) => e.remove()));
    await save();
    await toast('Bill created successfully');

    await card('Bundle').locator('.bill-edit-btn').click();
    await app.settle();
    assert.equal(await rows.count(), 2, 'there again when edited');
    await click('#bill-modal .cancel-btn');
    await card('Bundle').locator('.bill-paid-btn').click();
    await $('.undo-notification').waitFor();
    const bill = await saved('Bundle');
    const all = (await api.get('/api/transactions?limit=100')).transactions.filter((t) => t.billId === bill.id);
    for (const tx of [all.find((t) => t.status === 'cleared'), all.find((t) => t.status === 'scheduled')]) {
        const answer = await api.get(`/api/transactions/${tx.id}/splits`);
        assert.deepEqual((answer.splits || answer).map((s) => [s.categoryId, Number(s.amount), s.description]).sort((a, b) => b[1] - a[1]),
            [[home.id, 35, 'Internet'], [fun.id, 15, 'Films']], tx.status);
    }
    await app.view('budget');
    const spent = $('#budget-tree .budget-category-row', { hasText: 'Fun' }).locator('.budget-spent');
    assert.equal((await spent.innerText()).trim(), '£15.00');
    await api.post(`/api/bills/${bill.id}/unpaid`);
    await api.del(`/api/bills/${bill.id}`);
});

app.feature('a split with one part is not thrown away without a word', ['bills.split-template'], async ({ page, $, click }) => {
    await app.open('bills');
    await add('Half split', 50, 'monthly');
    await page.check('#bill-split-enabled');
    await app.settle();
    const rows = $('#bill-split-rows .bill-split-row');
    if (!await rows.count()) await click('#bill-add-split-btn');
    await rows.first().locator('.bill-split-amount').fill('30');
    await rows.first().locator('.bill-split-category').selectOption(String(app.data.home.id));
    await save();
    const made = await saved('Half split');
    if (made) await app.api.del(`/api/bills/${made.id}`);
    assert.ok(!made || (made.splitTemplate || []).length > 0 || await $('.budget-toast', { hasText: /split/i }).count(), 'the bill was saved and its split was dropped');
});
