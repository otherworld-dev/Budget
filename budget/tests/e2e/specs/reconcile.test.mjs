import { assert, browserTests, dates } from '../lib/app.mjs';

const app = browserTests('reconcile', {});

let made = 0;
/** An account of its own, opened with £100, with these rows: [description, days ago, signed amount]. */
const account = async (rows, extra = {}) => {
    const acc = await app.api.post('/api/accounts', { name: `Bank ${++made}`, type: 'checking', balance: 100, currency: 'GBP', ...extra });
    acc.rows = {};
    for (const [description, ago, amount] of rows) {
        const tx = await app.api.post('/api/transactions', {
            accountId: acc.id, date: dates.day(-ago), description, amount: Math.abs(amount), type: amount < 0 ? 'debit' : 'credit',
        });
        acc.rows[description] = tx.id;
    }
    return acc;
};
const JUNE = [['Pay', 20, 500], ['Rent', 18, -300], ['Shop', 15, -45.5], ['Cheque', 12, -20], ['After it', 3, -10]];
/** From the menu of the Transactions page. */
const start = async (acc, balance, date = dates.day(-10)) => {
    await app.open('transactions');
    await app.click('#transactions-view .header-menu-toggle');
    await app.click('#reconcile-mode-btn');
    await app.page.selectOption('#reconcile-account', String(acc.id));
    await app.page.fill('#reconcile-statement-balance', String(balance));
    await app.setDate('#reconcile-statement-date', date);
    await app.click('#start-reconcile-btn');
};
const box = (acc, name) => app.page.locator(`#transactions-table .transaction-checkbox[data-transaction-id="${acc.rows[name]}"]`);
const tick = async (acc, ...names) => { for (const n of names) await box(acc, n).click(); await app.page.waitForTimeout(450); await app.settle(); };
const difference = () => app.text('.reconcile-difference');
const listed = async () => (await app.page.locator('#transactions-table tr.transaction-row .description-column').allInnerTexts()).map((s) => s.trim().split('\n')[0]);
const row = async (acc, name) => app.api.get(`/api/transactions/${acc.rows[name]}`);

app.feature('tick a statement off to a zero difference and finish', ['accounts.reconcile'], async ({ $, api, toast, text, shot, open, click, page }) => {
    const acc = await account(JUNE);
    // The form is asked for in full
    await open('transactions');
    await click('#transactions-view .header-menu-toggle');
    await click('#reconcile-mode-btn');
    await click('#start-reconcile-btn');
    await toast('Please fill in all reconciliation fields');

    // Statement: 100 + 500 - 300 - 45.50, the cheque not taken yet
    await start(acc, '254.50');
    await toast('Reconciliation started');
    assert.deepEqual((await listed()).sort(), ['Cheque', 'Pay', 'Rent', 'Shop'], 'nothing dated after the statement');
    assert.equal(await difference(), '£154.50');
    assert.ok(await $('#finish-reconcile-btn').isDisabled());
    await tick(acc, 'Pay', 'Rent');
    assert.equal(await difference(), '-£45.50');
    assert.match(await text('#reconcile-session-bar'), /Ticked \(2\) £200\.00/i);
    await tick(acc, 'Cheque', 'Shop');
    assert.equal(await difference(), '£20.00');
    await tick(acc, 'Cheque');
    assert.equal(await difference(), '£0.00');
    await shot('balanced');
    await click('#finish-reconcile-btn');
    await toast('1 older uncleared transaction was not ticked');
    assert.equal(await $('#reconcile-session-bar').count(), 0);
    assert.deepEqual([(await row(acc, 'Pay')).reconciled, (await row(acc, 'Shop')).reconciled, (await row(acc, 'Cheque')).reconciled, (await row(acc, 'After it')).reconciled],
        [true, true, false, false]);
    assert.equal((await api.get(`/api/accounts/${acc.id}`)).balance, 224.5, 'reconciling moves no money');

    // The next statement starts where this one ended
    await start(acc, '224.50', dates.day(-1));
    await toast('Reconciliation started');
    assert.deepEqual((await listed()).sort(), ['After it', 'Cheque'], 'what is reconciled is not offered again');
    assert.match(await text('#reconcile-session-bar'), /Starting balance £254\.50/i);
    await click('#tick-all-reconcile-btn');
    assert.equal(await difference(), '£0.00');
    await click('#finish-reconcile-btn');
    await toast('Reconciliation completed');

    // Both are in the account's history
    await open('accounts');
    await page.locator('.account-card').filter({ hasText: acc.name }).locator('.account-name').click();
    await app.settle();
    const history = await $('#recon-history-body tr').allInnerTexts();
    assert.equal(history.length, 2);
    assert.match(history.join('\n'), /£254\.50[\s\S]*3|£224\.50[\s\S]*2/);
    assert.notEqual(await text('#last-reconciled'), 'Never');
    await shot('history');
});

app.feature('tick a page at once, and untick what the bank has not taken', ['accounts.reconcile'], async ({ click, $, toast }) => {
    const acc = await account(JUNE);
    await start(acc, '254.50');
    await toast('Reconciliation started');
    await $('#select-all-transactions').click();
    await app.page.waitForTimeout(450);
    await app.settle();
    assert.equal(await difference(), '£20.00');
    await tick(acc, 'Cheque');
    assert.equal(await difference(), '£0.00');
    await click('#finish-reconcile-btn');
    await toast('Reconciliation completed — 3');
});

app.feature('leave a reconciliation and carry on later', ['accounts.reconcile'], async ({ click, $, page, open, toast, confirm }) => {
    const acc = await account(JUNE);
    await start(acc, '254.50');
    await toast('Reconciliation started');
    await tick(acc, 'Pay');
    await click('#leave-reconcile-btn');
    assert.equal(await $('#filter-date-to').inputValue(), '', 'the filters are handed back');

    await open('transactions');
    await click('#toggle-filters-btn');
    await page.selectOption('#filter-account', String(acc.id));
    await click('#apply-filters-btn');
    await click('#resume-reconcile-btn');
    assert.ok(await box(acc, 'Pay').isChecked());
    assert.equal(await difference(), '-£345.50');

    // Starting again finds the one in progress
    app.expectHttp(409, `/api/accounts/${acc.id}/reconciliation/session`);
    await start(acc, '1');
    assert.match(await confirm(), /already in progress/);
    assert.equal(await difference(), '-£345.50');

    // Cancelling lets everything go
    await click('#cancel-reconcile-session-btn');
    await confirm();
    await toast('Reconciliation cancelled');
    assert.equal((await row(acc, 'Pay')).reconciled, false);
    assert.equal(!!(await app.api.get(`/api/accounts/${acc.id}/reconciliation/session`))?.session, false);
    assert.equal((await app.api.get(`/api/accounts/${acc.id}`)).lastReconciled ?? null, null);
});

app.feature('leaving straight after a tick keeps the tick', ['accounts.reconcile'], async ({ toast, api }) => {
    const acc = await account(JUNE);
    await start(acc, '254.50');
    await toast('Reconciliation started');
    await box(acc, 'Rent').click();
    await app.page.locator('#leave-reconcile-btn').click();
    await app.page.waitForTimeout(600);
    await app.settle();
    assert.deepEqual((await api.get(`/api/accounts/${acc.id}/reconciliation/session`)).tickedIds, [acc.rows.Rent]);
});

app.feature('make up a small difference with an adjustment', ['accounts.reconcile'], async ({ click, $, toast, api }) => {
    const acc = await account(JUNE);
    await start(acc, '233');
    await toast('Reconciliation started');
    assert.equal(await $('#adjust-reconcile-btn').count(), 0, 'not before anything is ticked');
    await click('#tick-all-reconcile-btn');
    assert.equal(await difference(), '-£1.50');
    await click('#adjust-reconcile-btn');
    await toast('Adjustment transaction created');
    assert.equal(await difference(), '£0.00');
    await click('#finish-reconcile-btn');
    await toast('Reconciliation completed — 5');
    assert.equal((await api.get(`/api/accounts/${acc.id}`)).balance, 223);
});

app.feature('a statement of a card, where the balance is owed', ['accounts.reconcile', 'accounts.debt-sign'], async ({ click, toast, api, page }) => {
    const acc = await account([['Fuel', 20, -50], ['Paid off', 15, 120]], { type: 'credit_card', balance: 100 });
    assert.equal((await api.get(`/api/accounts/${acc.id}`)).balance, -30);
    await app.open('accounts');
    await page.locator('.account-card').filter({ hasText: acc.name }).locator('.account-name').click();
    await app.settle();
    await click('#reconcile-account-btn');
    assert.equal(await app.$('#reconcile-account').inputValue(), String(acc.id));
    await page.fill('#reconcile-statement-balance', '-30');
    await app.setDate('#reconcile-statement-date', dates.day(-1));
    await click('#start-reconcile-btn');
    await toast('Reconciliation started');
    await click('#tick-all-reconcile-btn');
    assert.equal(await difference(), '£0.00');
    await click('#finish-reconcile-btn');
    await toast('Reconciliation completed — 2');
});

app.feature('changing or deleting a reconciled transaction asks first', ['accounts.reconcile', 'transactions.edit'], async ({ click, page, confirm, api, $ }) => {
    const acc = await account([['Checked', 5, -10]]);
    await api.post('/api/transactions/bulk-reconcile', { ids: [acc.rows.Checked], reconciled: true });
    await app.open('transactions');
    const line = page.locator(`#transactions-table tr[data-transaction-id="${acc.rows.Checked}"]`);
    await line.locator('.transaction-edit-btn').click();
    await app.settle();
    await page.fill('#transaction-amount', '11');
    await click('#transaction-form [type="submit"]');
    assert.match(await confirm(false), /reconciled against a bank statement/);
    assert.equal((await row(acc, 'Checked')).amount, 10);
    await click('#transaction-modal .cancel-btn');
    await line.locator('.more-actions-btn').click();
    await $('.action-menu-fixed .transaction-delete-btn').click();
    assert.match(await confirm(false), /reconciled against a bank statement/);
    assert.ok(await row(acc, 'Checked'));
});

app.feature('the same warning comes on the account page', ['accounts.reconcile', 'accounts.details'], async ({ click, page, confirm, api }) => {
    const acc = await account([['Old checked', 400, -10]]);
    await api.post('/api/transactions/bulk-reconcile', { ids: [acc.rows['Old checked']], reconciled: true });
    // Newer rows push it off the first page of the main list
    const other = await account([]);
    for (let i = 0; i < 26; i++) await api.post('/api/transactions', { accountId: other.id, date: dates.day(-1), description: `Newer ${i}`, amount: 1, type: 'debit' });
    await app.open('transactions');
    await app.view('accounts');
    await page.locator('.account-card').filter({ hasText: acc.name }).locator('.account-name').click();
    await app.settle();
    await click('#account-transactions-body .delete-transaction-btn');
    assert.match(await confirm(false), /reconciled against a bank statement/);
});

app.feature('the calls behind reconciling refuse what does not add up', ['accounts.reconcile'], async ({ api }) => {
    const acc = await account(JUNE);
    const path = `/api/accounts/${acc.id}/reconciliation`;
    assert.equal((await api.post(`${path}/session`, { statementBalance: 1, statementDate: 'yesterday' }, { raw: true })).status, 400);
    await api.post(`${path}/session`, { statementBalance: 1, statementDate: dates.day(-10) });
    const changed = await api.put(`${path}/session`, { statementBalance: 254.5 });
    assert.equal(changed.session.statementBalance, 254.5);
    assert.equal((await api.post(`${path}/complete`, {}, { raw: true })).status, 400, 'not with a difference left');
    assert.equal((await row(acc, 'Pay')).reconciled, false);
    await api.del(`${path}/session`);
    assert.deepEqual((await api.get(`${path}/history`)).items ?? (await api.get(`${path}/history`)).sessions ?? await api.get(`${path}/history`), []);
    const check = await api.post(`/api/accounts/${acc.id}/reconcile`, { statementBalance: 224.5 });
    assert.equal(check.difference, 0);
    assert.equal(check.isBalanced, true);
});
