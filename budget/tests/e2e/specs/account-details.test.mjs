import { assert, browserTests, dates } from '../lib/app.mjs';
import { runJob } from '../lib/server.mjs';

const app = browserTests('account-details', {
    seed: async (api) => {
        const add = (name, type, balance, extra = {}) => api.post('/api/accounts', { name, type, balance, currency: 'GBP', ...extra });
        const food = await api.post('/api/categories', { name: 'Food', type: 'expense', color: '#118833' });
        const main = await add('Main', 'checking', 1000, { openingDate: dates.inMonth(-3, 4) });
        const busy = await add('Busy', 'checking', 0);
        const loan = await add('Van loan', 'loan', 1000, { openingDate: dates.day(-30), interestRate: 36.6, minimumPayment: 45 });
        const second = await add('Boat loan', 'loan', 500, { openingDate: dates.day(-10), interestRate: 36.5 });
        const tx = (accountId, date, amount, type, description, extra = {}) => api.post('/api/transactions', { accountId, date, amount, type, description, ...extra });
        await tx(main.id, dates.inMonth(-1, 10), 500, 'credit', 'Salary');
        await tx(main.id, dates.inMonth(-1, 12), 120.5, 'debit', 'Groceries run', { categoryId: food.id, vendor: 'Grocer' });
        await tx(main.id, dates.today(), 30, 'debit', 'Lunch', { categoryId: food.id });
        await tx(main.id, dates.today(), 5.25, 'credit', 'Cashback');
        for (let i = 1; i <= 53; i++) await tx(busy.id, dates.day(-i), i, 'credit', `Row ${i}`);
        return { food, main, busy, loan, second };
    },
});

const details = async (name) => {
    await app.open('accounts');
    await app.page.locator('.account-card, .account-row').filter({ hasText: name }).locator('.account-name, .account-row-name').first().click();
    await app.page.waitForFunction((n) => document.getElementById('account-display-name').textContent === n, name);
    await app.settle();
};
const rows = async () => (await app.page.locator('#account-transactions-body tr.transaction-row').allInnerTexts()).map((s) => s.replace(/\s+/g, ' ').trim());
const has = (list, words) => assert.deepEqual(words.map((w) => list.some((r) => r.includes(w))), words.map(() => true), `${words} in ${JSON.stringify(list)}`);

app.feature('the figures of an account', ['accounts.details'], async ({ text, shot, click, data, api }) => {
    await details('Main');
    // 1000 + 500 - 120.50 - 30 + 5.25
    assert.equal(await text('#account-current-balance'), '£1,354.75');
    assert.equal(await text('#account-available-balance'), '£1,354.75');
    assert.equal(await text('#total-transactions'), '4');
    assert.equal(await text('#total-income'), '£5.25');
    assert.equal(await text('#total-expenses'), '£30.00');
    assert.equal(await text('#avg-transaction'), '£163.94');
    await shot('main');
    const list = await rows();
    assert.equal(list.length, 4);
    // Newest first, each with the balance after it
    const by = (word) => list.find((r) => r.includes(word));
    assert.match(by('Salary'), /£1,500\.00/);
    assert.match(by('Groceries run'), /120\.50.*£1,379\.50/);
    assert.ok(list.indexOf(by('Salary')) > list.indexOf(by('Groceries run')));
    assert.match(list[0], /£1,354\.75/);

    // The same days of balances as the chart on the card
    const history = await api.get(`/api/accounts/${data.main.id}/balance-history?days=30`);
    const last = Array.isArray(history) ? history.at(-1) : Object.values(history).flat().at(-1);
    assert.match(JSON.stringify(last), /1354\.75/);
    await click('#back-to-accounts-btn');
    assert.ok(await app.$('#accounts-view').isVisible());
});

app.feature('a chart of the balance, over 30 days, 90 days and a year', ['accounts.details'], async ({ page, shot }) => {
    await details('Main');
    const drawn = (count) => page.waitForFunction((n) => window.budgetApp.charts.accountBalance?.data.labels.length === n, count);
    const values = () => page.evaluate(() => [...window.budgetApp.charts.accountBalance.data.datasets[0].data]);
    await drawn(30);
    const month = await values();
    assert.deepEqual([month.at(-1), month.at(-2)], [1354.75, 1379.5], 'today last, and the evening before');
    await page.waitForTimeout(1200); // it draws itself in
    await shot('chart');
    await page.locator('#account-balance-periods [data-days="365"]').click();
    await drawn(365);
    const year = await values();
    assert.deepEqual([year[0], year.at(-1)], [1000, 1354.75]);
    assert.ok(year.includes(1500) && year.includes(1379.5), 'the salary, then the groceries');
    assert.equal(await page.locator('#account-balance-periods [aria-pressed="true"]').innerText(), '1 year');

    // Another account gets its own line, over the same period
    await app.click('#back-to-accounts-btn');
    await app.page.locator('.account-card, .account-row').filter({ hasText: 'Busy' }).locator('.account-name, .account-row-name').first().click();
    await page.waitForFunction(() => window.budgetApp.charts.accountBalance?.data.datasets[0].data.at(-1) === 1431);
    await drawn(365);
    await page.locator('#account-balance-periods [data-days="30"]').click();
    await drawn(30);
});

app.feature('the account page says when the account was opened', ['accounts.details'], async ({ text }) => {
    await details('Main');
    assert.notEqual(await text('#account-opened'), 'Not provided');
});

app.feature('filter the transactions of an account', ['accounts.details'], async ({ page, $, click, text, shot }) => {
    await details('Main');
    await click('#account-toggle-filters-btn');
    const apply = async () => { await click('#account-apply-filters-btn'); return rows(); };
    const only = async (words) => { const r = await apply(); assert.equal(r.length, words.length, JSON.stringify(r)); has(r, words); await click('#account-clear-filters-btn'); };
    await page.selectOption('#account-filter-type', 'credit');
    await only(['Salary', 'Cashback']);
    await page.selectOption('#account-filter-category', { label: await $('#account-filter-category option', { hasText: 'Food' }).innerText() });
    await only(['Groceries run', 'Lunch']);
    await page.fill('#account-filter-search', 'grocer');
    await only(['Groceries run']);
    await page.fill('#account-filter-amount-min', '30');
    await page.fill('#account-filter-amount-max', '120.50');
    await only(['Lunch', 'Groceries run']);
    await app.setDate('#account-filter-date-from', dates.inMonth(-1, 11));
    await app.setDate('#account-filter-date-to', dates.inMonth(-1, 12));
    await only(['Groceries run']);
    await page.fill('#account-filter-search', 'nothing like this');
    assert.equal((await apply()).length, 0);
    assert.match(await text('#account-transactions-body'), /No transactions found/);
    await shot('no-match');
    await click('#account-clear-filters-btn');
    assert.equal((await rows()).length, 4);
});

app.feature('page through a long account', ['accounts.details'], async ({ click, text }) => {
    await details('Busy');
    assert.equal(await text('#total-transactions'), '53');
    assert.equal(await text('#account-current-balance'), '£1,431.00');
    const first = await rows();
    assert.equal(first.length, 50);
    assert.match(first[0], /Row 1 .*£1,431\.00/);
    assert.match(await text('#account-page-info'), /1 of 2/);
    await click('#account-next-page');
    const second = await rows();
    assert.equal(second.length, 3);
    has(second, ['Row 51', 'Row 52', 'Row 53']);
    // The oldest three: 53, then 53 + 52, then 53 + 52 + 51
    assert.match(second[2], /£53\.00.*£53\.00/);
    assert.match(second[0], /£156\.00/);
    await click('#account-prev-page');
    assert.equal((await rows()).length, 50);
});

app.feature('add, change and delete a transaction on the account page', ['accounts.details'], async ({ page, $, click, text, toast, confirm, api }) => {
    const { id } = await api.post('/api/accounts', { name: 'Purse', type: 'cash', balance: 100, currency: 'GBP' });
    await details('Purse');
    await click('#account-add-transaction-btn');
    assert.equal(await $('#transaction-account').inputValue(), String(id), 'this account is chosen already');
    await click('#transaction-type-toggle [data-value="debit"]');
    await page.fill('#transaction-amount', '12.40');
    await page.fill('#transaction-description', 'Ice cream');
    await click('#transaction-form [type="submit"]');
    await toast('Transaction created');
    await app.settle();
    assert.equal(await text('#account-current-balance'), '£87.60');
    has(await rows(), ['Ice cream']);

    await click('#account-transactions-body .edit-transaction-btn');
    await page.fill('#transaction-amount', '20');
    await click('#transaction-form [type="submit"]');
    await toast('Transaction updated');
    await app.settle();
    assert.equal(await text('#account-current-balance'), '£80.00');
    assert.match((await rows())[0], /£20\.00.*£80\.00/);

    await click('#account-transactions-body .delete-transaction-btn');
    await confirm();
    await toast('Transaction deleted');
    await app.settle();
    assert.equal(await text('#account-current-balance'), '£100.00');
    assert.equal((await rows()).length, 0);
});

app.feature('the figures follow a transaction added on the account page', ['accounts.details'], async ({ page, click, text, toast, api }) => {
    await api.post('/api/accounts', { name: 'Jar', type: 'cash', balance: 100, currency: 'GBP' });
    await details('Jar');
    assert.equal(await text('#total-transactions'), '0');
    await click('#account-add-transaction-btn');
    await click('#transaction-type-toggle [data-value="debit"]');
    await page.fill('#transaction-amount', '15');
    await page.fill('#transaction-description', 'Marbles');
    await click('#transaction-form [type="submit"]');
    await toast('Transaction created');
    await app.settle();
    assert.deepEqual([await text('#account-current-balance'), await text('#total-transactions'), await text('#total-expenses')], ['£85.00', '1', '£15.00']);
});

app.feature('a card shows its limit, payment and what is left to spend', ['accounts.details'], async ({ api, text, shot }) => {
    await api.post('/api/accounts', { name: 'Red card', type: 'credit_card', balance: 200, currency: 'GBP', creditLimit: 1000, minimumPayment: 25, statementDay: 14 });
    await details('Red card');
    assert.equal(await text('#account-current-balance'), '£200.00');
    assert.equal(await text('#account-available-balance'), '£800.00');
    assert.equal(await text('#account-credit-limit-display'), '£1,000.00');
    assert.equal(await text('#account-minimum-payment-display'), '£25.00');
    assert.match(await text('#account-statement-day-display'), /14/);
    await shot('card');
});

app.feature('a card in credit has more than its limit to spend', ['accounts.details', 'accounts.debt-sign'], async ({ api, text }) => {
    await api.post('/api/accounts', { name: 'Paid card', type: 'credit_card', balance: 950, liabilityInCredit: true, currency: 'GBP', creditLimit: 1000 });
    await details('Paid card');
    assert.equal(await text('#account-available-balance'), '£1,950.00');
    assert.notEqual(await app.$('#account-health-indicator').getAttribute('title'), 'Credit utilization very high');
});

app.feature('an account past its overdraft limit says so', ['accounts.details'], async ({ api, $ }) => {
    await api.post('/api/accounts', { name: 'Overdrawn', type: 'checking', balance: -300, currency: 'GBP', overdraftLimit: 100 });
    await details('Overdrawn');
    assert.equal(await $('#account-health-indicator').getAttribute('title'), 'Exceeds overdraft limit');
});

const trackInterest = async (name) => {
    await details(name);
    await app.click('#edit-account-btn');
    await app.page.waitForFunction((n) => document.getElementById('account-name').value === n && !document.querySelector('#account-form .modal-scroll')?.hasAttribute('inert'), name);
    await app.settle();
    await app.$('#account-interest-enabled').check();
    await app.page.selectOption('#account-compounding-frequency', 'simple');
    await app.click('#account-form [type="submit"]');
    await app.toast('Account saved successfully');
    await details(name);
};
const addRate = async (rate, date, compounding) => {
    await app.click('#add-rate-change-btn');
    for (const answer of [rate, date, compounding]) {
        await app.page.locator('.budget-dialog .budget-dialog-input').fill(answer);
        await app.confirm();
    }
};

app.feature('interest adds up on a loan, and follows a new rate', ['accounts.interest'], async ({ text, toast, $, click, api, data, shot }) => {
    await trackInterest('Van loan');
    // 1000 x 36.6% x 30/365 = 30.08
    assert.equal(await text('#account-accrued-interest'), '£30.08');
    assert.match(await text('#account-total-owing'), /£1,030\.08/);
    assert.equal(await text('#account-minimum-payment-display'), '£45.00');
    assert.equal(await $('#rate-history-body tr').count(), 1);

    // Double the rate for the last 10 days, on the £1,000 and the £20.05 there already
    await addRate('73.2', dates.day(-10), 'simple');
    await toast('Rate change added');
    await app.settle();
    assert.equal(await text('#account-accrued-interest'), '£40.51');
    assert.equal(await $('#rate-history-body tr').count(), 2);
    await shot('interest');
    await runJob('InterestAccrualJob');
    assert.equal((await api.get(`/api/accounts/${data.loan.id}`)).accruedInterest, 40.51);
    assert.equal((await api.get(`/api/accounts/${data.loan.id}`)).balance, -1000, 'the balance itself is only what was borrowed');

    await click('#rate-history-body tr:has-text("73") .delete-rate-btn');
    await toast('Rate change deleted');
    await app.settle();
    assert.equal(await text('#account-accrued-interest'), '£30.08');
    assert.equal(await $('#rate-history-body .delete-rate-btn').count(), 0, 'the only rate stays');

    // A rate or an interval that makes no sense
    await click('#add-rate-change-btn');
    await $('.budget-dialog .budget-dialog-input').fill('1000');
    await app.confirm();
    await toast('Invalid rate');
    assert.equal((await api.get(`/api/accounts/${data.loan.id}/interest-rates`)).length, 1);
});

app.feature('interest that comes to whole pounds is not a penny short', ['accounts.interest'], async ({ text }) => {
    await trackInterest('Boat loan');
    // 36.5% a year on £500 is 50p a day, for 10 days
    assert.equal(await text('#account-accrued-interest'), '£5.00');
});

app.feature('a new rate goes to the account that is open', ['accounts.interest'], async ({ page, api, data, click, toast }) => {
    if (!(await api.get(`/api/accounts/${data.loan.id}`)).interestEnabled) await trackInterest('Van loan');
    if (!(await api.get(`/api/accounts/${data.second.id}`)).interestEnabled) await trackInterest('Boat loan');
    // Look at the first, go back, and open the second without loading the page again
    await details('Van loan');
    await click('#back-to-accounts-btn');
    await page.locator('.account-card').filter({ hasText: 'Boat loan' }).locator('.account-name').click();
    await app.settle();
    await addRate('10', dates.day(-1), 'simple');
    await toast('Rate change added');
    const rates = async (id) => (await api.get(`/api/accounts/${id}/interest-rates`)).map((r) => r.rate).sort((a, b) => a - b);
    assert.deepEqual([await rates(data.second.id), await rates(data.loan.id)], [[10, 36.5], [36.6]]);
});

app.feature('interest can be switched on while adding the account', ['accounts.interest', 'accounts.create'], async ({ page, $, click, toast, api }) => {
    await app.open('accounts');
    await click('#add-account-btn');
    await page.waitForTimeout(150);
    await page.fill('#account-name', 'Bonus saver');
    await page.selectOption('#account-type', 'savings');
    await app.settle();
    await page.fill('#account-balance', '100');
    await page.fill('#account-interest-rate', '5');
    await $('#account-interest-enabled').check();
    await page.selectOption('#account-compounding-frequency', 'monthly');
    await click('#account-form [type="submit"]');
    await toast('Account saved successfully');
    const saver = (await api.get('/api/accounts')).find((a) => a.name === 'Bonus saver');
    assert.deepEqual([saver.interestRate, saver.interestEnabled, saver.compoundingFrequency], [5, true, 'monthly']);
});

app.feature('an investment account shows what was paid in and what it is worth', ['accounts.details'], async ({ api, text }) => {
    const { id } = await api.post('/api/accounts', { name: 'Fund', type: 'investment', balance: 0, currency: 'GBP' });
    await api.post('/api/transactions', { accountId: id, date: dates.day(-3), description: 'Paid in', amount: 250, type: 'credit' });
    await details('Fund');
    assert.equal(await text('#account-current-value'), '£250.00');
    assert.equal(await text('#account-total-cost'), '£250.00');
});
