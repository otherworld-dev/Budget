import { assert, browserTests, dates } from '../lib/app.mjs';
import { php, runJob } from '../lib/server.mjs';

const app = browserTests('transfers', {
    seed: async (api) => {
        const bank = await api.post('/api/accounts', { name: 'Everyday', type: 'checking', currency: 'GBP', balance: 1000 });
        const savings = await api.post('/api/accounts', { name: 'Rainy day', type: 'savings', currency: 'GBP', balance: 50 });
        // Owes 300 before anything below
        const card = await api.post('/api/accounts', { name: 'Card', type: 'credit_card', currency: 'GBP', balance: 300, liabilityInCredit: false, creditLimit: 2000, minimumPayment: 25 });
        return { bank, savings, card };
    },
});

const row = (name) => app.page.locator('#transfers-list .bill-card').filter({ has: app.page.locator(`.bill-name:text-is("${name}")`) });
const part = async (name, what) => (await row(name).locator(`.bill-${what}`).first().innerText()).replace(/\s+/g, ' ').trim();
const press = (name, button) => row(name).locator(`.transfer-${button}-btn`).click();
const balances = async (...names) => Promise.all(names.map(async (n) => Number((await app.api.get(`/api/accounts/${app.data[n].id}`)).balance)));
const saidPaid = () => app.page.locator('.budget-toast, .undo-notification', { hasText: 'Transfer marked as paid' }).last().waitFor();
const undoBar = () => app.page.locator('.undo-notification').last();
const saved = async (name) => (await app.api.get('/api/bills?isTransfer=true')).find((b) => b.name === name);
const save = () => app.click('#transfer-form button[type="submit"]');
const make = (name, amount, extra = {}) => app.api.post('/api/bills', {
    name, amount, frequency: 'weekly', isTransfer: true, accountId: app.data.bank.id, destinationAccountId: app.data.savings.id, ...extra });
const owedSince = (transfer, date) => php(`\\OC::$server->get(\\OCP\\IDBConnection::class)->executeStatement(
    'UPDATE *PREFIX*budget_bills SET next_due_date = ?, start_date = ? WHERE id = ?', ['${date}', '${date}', ${transfer.id}]);`);
/** No transfers and nothing moved, whatever the test before this one left */
const tidy = async () => {
    for (const t of await app.api.get('/api/bills?isTransfer=true&revertibleToo=true')) await app.api.del(`/api/bills/${t.id}`);
    for (const t of (await app.api.get('/api/transactions?limit=100')).transactions) await app.api.del(`/api/transactions/${t.id}`).catch(() => {});
};
const fill = async (name, amount, frequency, to = 'savings') => {
    await app.click('#add-transfer-btn');
    await app.page.fill('#transfer-name', name);
    await app.page.fill('#transfer-amount', String(amount));
    await app.page.selectOption('#transfer-frequency', frequency);
    await app.page.selectOption('#recurring-transfer-from-account', String(app.data.bank.id));
    await app.page.selectOption('#recurring-transfer-to-account', String(app.data[to].id));
};

app.feature('add, edit and delete transfers', ['transfers.create'], async ({ page, $, click, text, confirm, toast, shot }) => {
    await app.view('transfers');
    assert.ok(await $('#empty-transfers').isVisible());
    await fill('Savings', 26, 'weekly');
    await app.setDate('#transfer-start-date', dates.day(3));
    assert.ok(!await $('#transfer-amount-type-group').isVisible(), 'only a card has a statement to pay');
    await page.selectOption('#recurring-transfer-to-account', String(app.data.bank.id));
    await save();
    await toast('Cannot transfer to the same account');
    await page.selectOption('#recurring-transfer-to-account', String(app.data.savings.id));
    await $('#transfer-form button[type="submit"]').dblclick();
    await toast('Transfer added');
    await app.settle();
    assert.equal(await row('Savings').count(), 1);
    assert.deepEqual([await part('Savings', 'due-date'), await part('Savings', 'frequency'), await part('Savings', 'amount')], [dates.day(3), 'Weekly', '£26.00']);

    await fill('Boiler fund', 90, 'quarterly');
    await page.fill('#transfer-due-day', '31');
    await page.selectOption('#transfer-due-month', '2');
    await save();
    await toast('Transfer added');
    const due = await part('Boiler fund', 'due-date');
    const [y, m, d] = due.split('-').map(Number);
    assert.ok([2, 5, 8, 11].includes(m) && d === new Date(y, m, 0).getDate() && due >= dates.today() && due <= dates.inMonth(4), `the last day of a month in its quarter: ${due}`);

    await fill('House move', 400, 'one-time');
    assert.ok(!await $('#transfer-due-day-group').isVisible());
    await app.setDate('#transfer-start-date', dates.day(-2));
    await save();
    await toast('Transfer added');
    assert.equal(await part('House move', 'due-date'), dates.day(-2), 'a date in the past stays');
    assert.equal((await part('House move', 'status')).toLowerCase(), 'overdue');
    // 26 × 52 ÷ 12 is 112.67 and 90 ÷ 3 is 30; a one-off is not monthly
    assert.deepEqual([await text('#transfers-active-count'), await text('#transfers-monthly-total'), await text('#transfers-completed-count')], ['3', '£142.67', '0']);
    assert.deepEqual(await balances('bank', 'savings'), [1000, 50], 'nothing has moved');
    await shot('list');
    await click('#transfers-view [data-filter="overdue"]');
    assert.ok(await row('House move').isVisible() && !await row('Savings').isVisible());
    await click('#transfers-view [data-filter="due"]');
    assert.ok(await row('Savings').isVisible() && !await row('House move').isVisible());

    await press('Savings', 'edit');
    assert.deepEqual([await $('#transfer-name').inputValue(), await $('#recurring-transfer-to-account').inputValue()], ['Savings', String(app.data.savings.id)]);
    await page.fill('#transfer-name', 'Holiday money');
    await page.fill('#transfer-amount', '30.50');
    await page.selectOption('#transfer-frequency', 'biweekly');
    await save();
    await toast('Transfer updated');
    await app.open('transfers');
    assert.deepEqual([await part('Holiday money', 'amount'), await part('Holiday money', 'frequency'), await part('Holiday money', 'due-date')], ['£30.50', 'Bi-Weekly', dates.day(3)]);
    await press('Holiday money', 'delete');
    await confirm(false);
    assert.equal(await row('Holiday money').count(), 1);
    await press('Holiday money', 'delete');
    await confirm();
    await toast('Transfer deleted');
    assert.equal(await row('Holiday money').count(), 0);
});

app.feature('mark a transfer paid and take it back', ['transfers.pay'], async ({ text, confirm, toast, api, $, shot }) => {
    await tidy();
    const pot = await make('Pot', 40, { startDate: dates.day(2) });
    await app.open('transfers');
    await row('Pot').locator('.transfer-paid-btn').dblclick();
    await saidPaid();
    await app.settle();
    assert.deepEqual(await balances('bank', 'savings'), [960, 90]);
    assert.equal(await part('Pot', 'due-date'), `Paid ${dates.today()}, next due ${dates.day(9)}`);
    assert.equal(await text('#transfers-completed-count'), '1');
    const moved = (await api.get('/api/transactions?limit=100')).transactions.filter((t) => t.date === dates.today());
    assert.deepEqual(moved.map((t) => [t.accountId, t.type, Number(t.amount)]).sort(),
        [[app.data.bank.id, 'debit', 40], [app.data.savings.id, 'credit', 40]].sort());
    assert.equal(moved[0].linkedTransactionId, moved[1].id, 'two sides of one transfer');
    await shot('paid');
    await app.open('transfers');
    await press('Pot', 'unpaid');
    await confirm();
    await toast('Payment reverted');
    assert.deepEqual(await balances('bank', 'savings'), [1000, 50]);
    assert.equal(await part('Pot', 'due-date'), dates.day(2));
    assert.equal((await api.get('/api/transactions?limit=100')).transactions.filter((t) => t.date === dates.today()).length, 0);

    // Skipped: the date moves and no money does
    await press('Pot', 'skip');
    await confirm();
    await undoBar().waitFor();
    assert.equal(await part('Pot', 'due-date'), dates.day(9));
    assert.deepEqual(await balances('bank', 'savings'), [1000, 50]);
    await undoBar().locator('.undo-btn').click();
    await toast('Action undone');
    await app.settle();
    assert.equal(await part('Pot', 'due-date'), dates.day(2));
    await api.del(`/api/bills/${pot.id}`);

    const once = await make('Deposit', 100, { frequency: 'one-time', startDate: dates.day(-1) });
    await app.open('transfers');
    assert.equal(await row('Deposit').locator('.transfer-skip-btn').count(), 0);
    await press('Deposit', 'paid');
    await saidPaid();
    assert.deepEqual(await balances('bank', 'savings'), [900, 150]);
    assert.equal((await api.get(`/api/bills/${once.id}`)).isActive, false);
    await press('Deposit', 'unpaid');
    await confirm();
    await toast('Payment reverted');
    assert.deepEqual(await balances('bank', 'savings'), [1000, 50]);
    await api.del(`/api/bills/${once.id}`);
    assert.equal(await $('.budget-dialog').count(), 0);
});

app.feature('the message for a paid transfer has an Undo', ['transfers.pay'], async ({ api, toast }) => {
    await tidy();
    const pot = await make('Oops', 40, { startDate: dates.day(2) });
    await app.open('transfers');
    await press('Oops', 'paid');
    await saidPaid();
    const undo = await undoBar().count();
    if (undo) { await undoBar().locator('.undo-btn').click(); await toast('Action undone'); } else await api.post(`/api/bills/${pot.id}/unpaid`);
    await api.del(`/api/bills/${pot.id}`);
    assert.ok(undo, 'the docs promise an Undo in the message after a payment');
});

app.feature('auto-pay moves the money on its date', ['transfers.pay'], async () => {
    await tidy();
    const auto = await make('Standing order', 10, { startDate: dates.day(2), autoPayEnabled: true });
    await owedSince(auto, dates.day(-7));
    await runJob('BillReminderJob');
    assert.deepEqual(await balances('bank', 'savings'), [980, 70], 'a week ago and today');
    await app.open('transfers');
    assert.match(await part('Standing order', 'due-date'), new RegExp(`next due ${dates.day(7)}$`));
});

app.feature('pay a card its statement, balance or minimum', ['transfers.card'], async ({ page, $, click, confirm, toast, api, shot }) => {
    await tidy();
    const { card } = app.data;
    assert.deepEqual(await balances('card'), [-300]);
    // The card's own page starts the transfer
    await app.view('accounts');
    await $(`.account-card[data-account-id="${card.id}"]`).click();
    await app.settle();
    await page.getByRole('button', { name: 'Set up payment' }).click();
    await $('#transfer-form').waitFor();
    assert.equal(await $('#recurring-transfer-to-account').inputValue(), String(card.id));
    await page.fill('#transfer-name', 'Pay the card');
    await page.selectOption('#recurring-transfer-from-account', String(app.data.bank.id));
    await page.selectOption('#transfer-amount-type', 'statement');
    assert.ok(await $('#transfer-amount').isDisabled());
    await page.fill('#transfer-due-day', '1');
    await save();
    await toast('Transfer added');
    const made = await saved('Pay the card');
    assert.equal(made.amountType, 'statement');

    // Due five days ago: 60 spent before that, 40 since
    const spend = (n, amount) => api.post('/api/transactions', { accountId: card.id, date: dates.day(n), amount, type: 'debit', description: 'Shop' });
    await spend(-10, 60);
    await spend(-2, 40);
    await owedSince(made, dates.day(-5));
    const pay = async (kind) => {
        await app.open('transfers');
        if (kind !== 'statement') {
            await press('Pay the card', 'edit');
            await page.selectOption('#transfer-amount-type', kind);
            await save();
            await toast('Transfer updated');
            await owedSince(made, dates.day(-5));
            await app.open('transfers');
        }
        await press('Pay the card', 'paid');
        await saidPaid();
        await app.settle();
        return balances('bank', 'card');
    };
    const undo = async () => { await press('Pay the card', 'unpaid'); await confirm(); await toast('Payment reverted'); };
    assert.deepEqual(await pay('statement'), [640, -40], 'what was owed on the due date');
    assert.match(await part('Pay the card', 'amount'), /£360\.00.*Statement/i);
    await shot('statement');
    await undo();
    assert.deepEqual(await balances('bank', 'card'), [1000, -400]);
    assert.deepEqual(await pay('current_balance'), [600, 0], 'all of it');
    await undo();
    assert.deepEqual(await pay('minimum_payment'), [975, -375], 'the minimum set on the card');
    await undo();
    // Never more than is owed
    const refund = await api.post('/api/transactions', { accountId: card.id, date: dates.day(-1), amount: 390, type: 'credit', description: 'Refund' });
    assert.deepEqual(await pay('minimum_payment'), [990, 0]);
    await undo();
    await api.del(`/api/transactions/${refund.id}`);
    await click('#transfers-view [data-filter="all"]');
    // A card has to have a minimum for that
    await api.put(`/api/accounts/${card.id}`, { minimumPayment: 0 });
    await app.open('transfers');
    await fill('No minimum', 1, 'monthly', 'card');
    await page.selectOption('#transfer-amount-type', 'minimum_payment');
    app.expectHttp(400, '/api/bills');
    await save();
    await toast(/minimum/i);
});

app.feature('find transfers in what has been moved before', ['transfers.create'], async ({ page, $, click, toast, api, shot }) => {
    await tidy();
    for (const n of [-4, -3, -2, -1]) {
        await api.post('/api/transactions', { accountId: app.data.bank.id, date: dates.inMonth(n, 12), amount: 75, type: 'debit', description: 'TO RAINY DAY' });
    }
    await app.open('transfers');
    await click('#detect-transfers-btn');
    const item = $('#detected-transfers-list .detected-bill-item', { hasText: 'RAINY DAY' });
    await item.waitFor();
    await shot('found');
    await item.locator('input[type="checkbox"]').check();
    await click('#add-detected-transfers-btn');
    await toast('Please select a destination account');
    await item.locator('.detected-dest-account').selectOption(String(app.data.savings.id));
    await click('#add-detected-transfers-btn');
    await toast('1 transfer added successfully');
    const [made] = await api.get('/api/bills?isTransfer=true');
    assert.deepEqual([made.frequency, made.dueDay, Number(made.amount), made.accountId, made.destinationAccountId], ['monthly', 12, 75, app.data.bank.id, app.data.savings.id]);
    await click('#detect-transfers-btn');
    await toast(/No recurring/);
    assert.ok(page);
});
