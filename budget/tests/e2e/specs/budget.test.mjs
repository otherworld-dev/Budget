import { assert, browserTests, dates } from '../lib/app.mjs';

const app = browserTests('budget', {
    others: ['auto', 'plain'],
    seed: async (api, ctx) => {
        const account = await api.post('/api/accounts', { name: 'Everyday', type: 'checking', currency: 'GBP', balance: 1000 });
        const ids = {};
        const add = async (name, extra = {}) => { ids[name] = (await api.post('/api/categories', { name, type: 'expense', ...extra })).id; };
        await add('Food');
        await add('Groceries', { parentId: ids.Food });
        await add('Travel');
        await add('Gifts');
        await add('Wages', { type: 'income' });
        await add('Side jobs', { type: 'income' });
        const tx = (date, amount, type, description, category) =>
            api.post('/api/transactions', { accountId: account.id, date, amount, type, description, categoryId: category ? ids[category] : null });
        await tx(dates.today(), 45, 'debit', 'Big shop', 'Groceries');
        await tx(dates.today(), 5, 'credit', 'Returned milk', 'Groceries');
        await tx(dates.today(), 10, 'debit', 'Lunch', 'Food');
        await tx(dates.today(), 30, 'debit', 'Train', 'Travel');
        await tx(dates.today(), 2000, 'credit', 'Pay', 'Wages');
        await tx(dates.inMonth(-1, 10), 20, 'debit', 'Bus', 'Travel');
        await tx(dates.inMonth(-1, 10), 1500, 'credit', 'Pay', 'Wages');

        // Another user whose budgets come from bills and income
        const auto = ctx.as('auto');
        const bank = await auto.post('/api/accounts', { name: 'Bank', type: 'checking', currency: 'GBP', balance: 0 });
        const home = await auto.post('/api/categories', { name: 'Home', type: 'expense' });
        const food = await auto.post('/api/categories', { name: 'Food', type: 'expense' });
        const pay = await auto.post('/api/categories', { name: 'Pay', type: 'income' });
        const bill = (name, amount, frequency, extra) =>
            auto.post('/api/bills', { name, amount, frequency, accountId: bank.id, createTransaction: false, ...extra });
        await bill('Rent', 90, 'monthly', { dueDay: 1, categoryId: home.id });
        await bill('Insurance', 120, 'yearly', { dueDay: 1, dueMonth: 6, categoryId: home.id });
        await bill('Water', 30, 'quarterly', { dueDay: 1, dueMonth: 1, categoryId: home.id });
        await bill('Veg box', 12, 'weekly', { dueDay: 1, categoryId: food.id });
        await bill('Club', 20, 'monthly', { dueDay: 1, splitTemplate: [{ categoryId: home.id, amount: 5 }, { categoryId: food.id, amount: 15 }] });
        await auto.post('/api/recurring-income', { name: 'Salary', amount: 1800, frequency: 'monthly', expectedDay: 1, categoryId: pay.id, accountId: bank.id });
        return { account, ids, home };
    },
});

const row = (name) => app.page.locator('#budget-tree .budget-category-row').filter({ has: app.page.locator(`.category-label:text-is("${name}")`) });
const cell = async (name, part) => (await row(name).locator(`.budget-${part}`).innerText()).replace(/\s+/g, ' ').trim().replace('−', '-');
const cards = async () => Object.fromEntries(await Promise.all(['ready-to-assign', 'total-budgeted', 'total-spent', 'total-remaining', 'categories-count']
    .map(async (id) => [id.replace('total-', '').replace('categories-', ''), (await app.text(`#budget-${id}`)).replace('−', '-')])));
/** Type an amount and wait for it to be saved */
const set = async (name, amount) => {
    await row(name).locator('.budget-input').fill(String(amount));
    await row(name).locator('.budget-input').press('Tab');
    await app.toast(/Budget (updated|set for this month only)/);
    await app.settle();
};
const period = async (name, value) => { await row(name).locator('.budget-period-select').selectOption(value); await app.toast(/udget/); await app.settle(); };
const goTo = async (n) => { await app.page.selectOption('#budget-month', dates.month(n)); await app.settle(); };
const budgetOf = async (name) => (await app.api.get('/api/categories')).find((c) => c.name === name);
/** Every category back to no budget */
const clear = async () => {
    for (const month of await app.api.get('/api/budget-snapshots')) await app.api.del(`/api/budget-snapshots/${month}`);
    for (const id of Object.values(app.data.ids)) await app.api.put(`/api/categories/${id}`, { budgetAmount: 0, budgetPeriod: 'monthly' });
};
const thisMonth = new Date().getMonth();

/** Another user's browser, past the notes for a new version */
const asUser = (name, fn) => app.inBrowserAs(name, async (a) => {
    await a.open('dashboard');
    const news = a.$('.budget-dialog .budget-dialog-confirm');
    if (await news.isVisible()) { await news.click(); await a.settle(); }
    await fn(a);
});

app.feature('set amounts and see what is left', ['budget.set'], async ({ text, shot }) => {
    await app.view('budget');
    assert.deepEqual(await cards(), { 'ready-to-assign': '£2,000.00', budgeted: '£0.00', spent: '£80.00', remaining: '-£80.00', count: '0' });
    await set('Food', 300);
    await set('Groceries', 200);
    await set('Travel', 100);
    // Refunds come off what was spent, and a parent holds its children
    assert.deepEqual([await cell('Groceries', 'spent'), await cell('Groceries', 'remaining'), await cell('Groceries', 'progress-text')], ['£40.00', '£160.00', '20%']);
    assert.deepEqual([await cell('Food', 'spent'), await cell('Food', 'remaining'), await cell('Food', 'progress-text')], ['£50.00', '£450.00', '10%']);
    assert.equal(await cell('Food', 'aggregate-hint'), 'Total: £500.00');
    assert.deepEqual([await cell('Travel', 'spent'), await cell('Travel', 'remaining'), await cell('Travel', 'progress-text')], ['£30.00', '£70.00', '30%']);
    assert.match(await row('Gifts').innerText(), /No budget set/);
    const expected = { 'ready-to-assign': '£1,400.00', budgeted: '£600.00', spent: '£80.00', remaining: '£520.00', count: '3' };
    assert.deepEqual(await cards(), expected);
    assert.equal(await text('#budget-ready-to-assign-hint'), '£2,000.00 in, £600.00 budgeted');
    await app.open('budget');
    assert.deepEqual(await cards(), expected, 'the same after a reload');
    await shot('expenses');

    // Spent exactly, then over
    await set('Travel', 30);
    assert.deepEqual([await cell('Travel', 'remaining'), await cell('Travel', 'progress-text')], ['£0.00', '100%']);
    assert.doesNotMatch(await row('Travel').innerText(), /over/i);
    await set('Travel', 25.5);
    assert.equal(await cell('Travel', 'remaining'), '-£4.50');
    assert.match(await row('Travel').innerText(), /over budget/i);
    await set('Gifts', 2000);
    assert.equal((await cards())['ready-to-assign'], '-£525.50');
    assert.equal(await text('#budget-ready-to-assign-hint'), 'Over-assigned: £2,000.00 in, £2,525.50 budgeted');
    // An empty box takes the budget away
    await set('Gifts', '');
    assert.match(await row('Gifts').innerText(), /No budget set/);
    assert.equal(Number((await budgetOf('Gifts')).budgetAmount), 0);
    await clear();
});

app.feature('budgets by the week, quarter and year', ['budget.periods'], async () => {
    await clear();
    await app.open('budget');
    await set('Travel', 100);
    await period('Travel', 'yearly');
    assert.equal(await row('Travel').locator('.budget-input').inputValue(), '1200', 'the amount follows the period');
    assert.equal(await cell('Travel', 'aggregate-hint'), '£100.00 a month');
    assert.equal(await cell('Travel', 'remaining'), '£70.00');
    assert.equal(await cell('Travel', 'period-to-date'), `£${thisMonth > 0 ? 50 : 30}.00 of £1,200.00 this year`);
    await period('Travel', 'quarterly');
    assert.equal(await row('Travel').locator('.budget-input').inputValue(), '300');
    assert.equal(await cell('Travel', 'aggregate-hint'), '£100.00 a month');
    assert.equal(await cell('Travel', 'period-to-date'), `£${thisMonth % 3 ? 50 : 30}.00 of £300.00 this quarter`);
    await period('Travel', 'weekly');
    await set('Travel', 20);
    // 20 × 52 ÷ 12
    assert.equal(await cell('Travel', 'aggregate-hint'), '£86.67 a month');
    assert.deepEqual([await cell('Travel', 'remaining'), await cell('Travel', 'progress-text')], ['£56.67', '35%']);
    assert.equal((await cards()).budgeted, '£86.67');
    assert.equal((await budgetOf('Travel')).budgetPeriod, 'weekly');
    // A parent adds up each one's share of the month
    await set('Food', 100);
    await period('Groceries', 'yearly');
    await set('Groceries', 1200);
    assert.equal(await cell('Food', 'aggregate-hint'), 'Total: £200.00');
    assert.deepEqual(await cards(), { 'ready-to-assign': '£1,713.33', budgeted: '£286.67', spent: '£80.00', remaining: '£206.67', count: '3' });
    await period('Travel', 'monthly');
    assert.equal(await row('Travel').locator('.budget-input').inputValue(), '86.67');
    await clear();
});

app.feature('the income tab', ['budget.income'], async ({ click, shot }) => {
    await clear();
    await app.open('budget');
    await click('[data-budget-type="income"]');
    assert.deepEqual(await app.page.locator('#budget-tree .category-label').allInnerTexts(), ['Side jobs', 'Wages']);
    await set('Wages', 2500);
    assert.deepEqual([await cell('Wages', 'spent'), await cell('Wages', 'remaining'), await cell('Wages', 'progress-text')], ['£2,000.00', '£500.00', '80%']);
    assert.deepEqual(await cards(), { 'ready-to-assign': '£2,000.00', budgeted: '£2,500.00', spent: '£2,000.00', remaining: '£500.00', count: '1' });
    // More than the target is good
    await set('Wages', 1600);
    assert.deepEqual([await cell('Wages', 'remaining'), await cell('Wages', 'progress-text')], ['-£400.00', '100%']);
    assert.match(await row('Wages').locator('.budget-remaining').getAttribute('class'), /positive/);
    assert.match(await row('Wages').locator('.budget-progress-fill').getAttribute('class'), /good/);
    assert.doesNotMatch(await row('Wages').innerText(), /over budget/i);
    assert.equal(await row('Wages').locator('.budget-rollover-toggle').count(), 0, 'income has no envelopes');
    await shot('income');
    await click('[data-budget-type="expense"]');
    assert.equal(await row('Wages').count(), 0);
    await clear();
});

app.feature('change budgets from a month on', ['budget.months'], async ({ $, click, text, confirm, toast, api }) => {
    await clear();
    await api.put(`/api/categories/${app.data.ids.Travel}`, { budgetAmount: 100 });
    await app.open('budget');
    assert.equal(await $('#budget-month').inputValue(), dates.month());
    await click('#budget-month-prev');
    assert.equal(await $('#budget-month').inputValue(), dates.month(-1));
    assert.deepEqual([await cell('Travel', 'spent'), await cell('Travel', 'remaining')], ['£20.00', '£80.00'], 'last month has its own spending');
    assert.equal(await text('#budget-ready-to-assign-hint'), '£1,500.00 in, £100.00 budgeted');
    await click('#budget-month-next');
    assert.equal(await cell('Travel', 'spent'), '£30.00');

    await $('#budget-snapshot-create-btn').click();
    await confirm(false);
    assert.deepEqual(await api.get('/api/budget-snapshots'), []);
    await $('#budget-snapshot-create-btn').click();
    await confirm();
    await $('.budget-snapshot-notice').waitFor();
    await set('Travel', 150);
    const amounts = [];
    for (const n of [-1, 0, 1]) { await goTo(n); amounts.push(await row('Travel').locator('.budget-input').inputValue()); }
    assert.deepEqual(amounts, ['100', '150', '150'], 'this month and after, not before');
    await goTo(0);
    await click('.budget-snapshot-remove');
    if (await $('.budget-dialog').count()) await confirm();
    await toast('Budget adjustment removed');
    assert.equal(await row('Travel').locator('.budget-input').inputValue(), '100');
    // Made, and undone at once
    await $('#budget-snapshot-create-btn').click();
    await confirm();
    await click('.budget-snapshot-undo-toast .undo-btn');
    await $('#budget-snapshot-create-btn').waitFor();
    assert.deepEqual(await api.get('/api/budget-snapshots'), []);
    await clear();
});

app.feature('a budget for one month only', ['budget.one-month'], async ({ click, toast, api }) => {
    await clear();
    await api.put(`/api/categories/${app.data.ids.Travel}`, { budgetAmount: 100 });
    await app.open('budget');
    await period('Travel', 'one-month');
    assert.equal(await row('Travel').locator('.budget-input').inputValue(), '100', 'starts from what it was');
    await set('Travel', 400);
    assert.match(await cell('Travel', 'one-month-hint'), /^Normally £100\.00/);
    assert.equal(await cell('Travel', 'remaining'), '£370.00');
    assert.equal((await cards()).budgeted, '£400.00');
    await goTo(1);
    assert.equal(await row('Travel').locator('.budget-input').inputValue(), '100', 'the normal one is back the month after');
    assert.equal(await row('Travel').locator('.budget-one-month-hint').count(), 0);
    await goTo(-1);
    assert.equal(await row('Travel').locator('.budget-input').inputValue(), '100');
    await app.open('budget');
    assert.equal(await row('Travel').locator('.budget-period-select').inputValue(), 'one-month');
    await row('Travel').locator('.budget-one-month-clear').click();
    await toast('Back to the normal budget');
    assert.equal(await row('Travel').locator('.budget-input').inputValue(), '100');
    // Another period does the same
    await period('Travel', 'one-month');
    await set('Travel', 5);
    await period('Travel', 'monthly');
    assert.equal(await row('Travel').locator('.budget-input').inputValue(), '100');
    assert.equal(Number((await budgetOf('Travel')).budgetAmount), 100);
    await clear();
});

app.feature('amounts from bills and income', ['budget.recurring'], async () => {
    await asUser('auto', async ({ page, click, toast, settle, shot }) => {
        const api = app.as('auto');
        await app.open('budget');
        // 90 + 120 ÷ 12 + 30 ÷ 3 + 5 of the split bill
        assert.equal(await row('Home').locator('.budget-input').getAttribute('placeholder'), '115');
        assert.equal((await cell('Home', 'auto-hint')).toLowerCase(), 'auto');
        assert.equal(await cell('Home', 'remaining'), '£115.00');
        // 12 × 52 ÷ 12 + 15
        assert.equal(await row('Food').locator('.budget-input').getAttribute('placeholder'), '67');
        assert.equal((await cards()).budgeted, '£182.00');
        await shot('from-bills');
        await click('[data-budget-type="income"]');
        assert.equal(await row('Pay').locator('.budget-input').getAttribute('placeholder'), '1800');
        await click('[data-budget-type="expense"]');
        await set('Home', 200);
        assert.equal(await row('Home').locator('.budget-auto-hint').count(), 0, 'a typed amount wins');
        assert.equal((await cards()).budgeted, '£267.00');
        await set('Home', '');
        assert.equal(await cell('Home', 'remaining'), '£115.00', 'and an empty box goes back');
        // By the year it is the year's bills
        await period('Home', 'yearly');
        assert.equal(await row('Home').locator('.budget-input').getAttribute('placeholder'), '1380');
        assert.equal((await cards()).budgeted, '£182.00');
        await api.put(`/api/categories/${app.data.home.id}`, { budgetPeriod: 'monthly', budgetAmount: 0 });

        await app.view('settings');
        await page.uncheck('#setting-budget-from-bills');
        await settle();
        await app.open('budget');
        assert.deepEqual([(await cards()).budgeted, (await cards()).count], ['£0.00', '0'], 'switched off');
        assert.match(await row('Home').innerText(), /No budget set/);
    });
});

app.feature('bills in their own column', ['budget.bills-column'], async () => {
    const api = app.as('plain');
    const bank = await api.post('/api/accounts', { name: 'Bank', type: 'checking', currency: 'GBP', balance: 0 });
    const home = await api.post('/api/categories', { name: 'Home', type: 'expense', budgetAmount: 20 });
    const pay = await api.post('/api/categories', { name: 'Pay', type: 'income' });
    const bill = (name, amount, frequency, extra) =>
        api.post('/api/bills', { name, amount, frequency, accountId: bank.id, categoryId: home.id, createTransaction: false, ...extra });
    // Both due after this month, so nothing here is overdue on any day
    await bill('Power', 80, 'monthly', { dueDay: 1 });
    const next = dates.inMonth(1, 10);
    await bill('Insurance', 120, 'yearly', { dueDay: 10, dueMonth: Number(next.slice(5, 7)) });
    await api.post('/api/recurring-income', { name: 'Salary', amount: 1000, frequency: 'monthly', expectedDay: 1, categoryId: pay.id, accountId: bank.id });
    await asUser('plain', async ({ page, $, click, text, settle, shot }) => {
        await app.open('budget');
        assert.equal(await row('Home').locator('.budget-bills').count(), 0);
        await app.view('settings');
        await page.check('#setting-budget-bills-on-top');
        await settle();
        assert.ok(!await $('#setting-budget-from-bills').isVisible() || await $('#setting-budget-from-bills').isDisabled(), 'it takes the place of the other choice');
        await page.selectOption('#setting-budget-bills-counting', { label: await $('#setting-budget-bills-counting option', { hasText: /averaged/i }).innerText() });
        await settle();
        await app.open('budget');
        assert.equal((await $('#budget-col-bills').textContent()).trim(), 'Bills');
        assert.deepEqual([await cell('Home', 'bills'), await cell('Home', 'aggregate-hint'), await cell('Home', 'remaining')], ['£90.00', 'Total: £110.00', '£110.00']);
        assert.equal(await row('Home').locator('.budget-input').inputValue(), '20');
        await set('Home', 30);
        assert.equal((await cards()).budgeted, '£120.00');
        await shot('bills-column');

        await app.view('settings');
        await page.selectOption('#setting-budget-bills-counting', { label: await $('#setting-budget-bills-counting option', { hasText: /in full/i }).innerText() });
        await settle();
        await app.open('budget');
        await goTo(1);
        assert.deepEqual([await cell('Home', 'bills'), (await cards()).budgeted], ['£200.00', '£230.00'], 'in full in the month it is due');
        await goTo(2);
        assert.deepEqual([await cell('Home', 'bills'), (await cards()).budgeted], ['£80.00', '£110.00']);
        await click('[data-budget-type="income"]');
        assert.equal((await $('#budget-col-bills').textContent()).trim(), 'Recurring');
        assert.equal(await cell('Pay', 'bills'), '£1,000.00');
        assert.ok(await text('#budget-total-budgeted'));
    });
});
