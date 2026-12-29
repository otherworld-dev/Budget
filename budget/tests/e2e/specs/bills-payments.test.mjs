import { assert, browserTests, dates } from '../lib/app.mjs';
import { php, runJob } from '../lib/server.mjs';

const app = browserTests('bills-payments', {
    others: ['bank'],
    seed: async (api) => {
        const account = await api.post('/api/accounts', { name: 'Everyday', type: 'checking', currency: 'GBP', balance: 1000 });
        const home = await api.post('/api/categories', { name: 'Home', type: 'expense' });
        return { account, home };
    },
});

const card = (name) => app.page.locator('#bills-list .bill-card').filter({ has: app.page.locator(`.bill-name:text-is("${name}")`) });
const part = async (name, what) => (await card(name).locator(`.bill-${what}`).first().innerText()).replace(/\s+/g, ' ').trim();
const press = async (name, button) => { await card(name).locator(`.bill-${button}-btn`).click(); };
/** Pick an option of the dialog, which ignores clicks in the moment it opens */
const choose = async (value) => {
    const option = app.page.locator(`#matching-tx-modal input[value="${value}"]`);
    await option.waitFor();
    for (const end = Date.now() + 10000; !await option.isChecked() && Date.now() < end;) await option.click();
    assert.ok(await option.isChecked());
};
const undoBar = () => app.page.locator('.undo-notification').last();
const balance = async (api = app.api, account = app.data.account) => Number((await api.get(`/api/accounts/${account.id}`)).balance);
const rowsOf = async (bill, api = app.api) => (await api.get('/api/transactions?limit=200')).transactions.filter((t) => t.billId === bill.id)
    .map((t) => [t.date, Number(t.amount), t.status]).sort();
const bill = (name, amount, extra = {}, api = app.api) => api.post('/api/bills', { name, amount, frequency: 'weekly', accountId: app.data.account.id, categoryId: app.data.home.id, ...extra });
const sql = (statement, ...values) => php(`\\OC::$server->get(\\OCP\\IDBConnection::class)->executeStatement('${statement}', ${JSON.stringify(values)});`);
/** As if the bill had been there for longer: its next date is in the past */
const owedSince = (made, date) => sql('UPDATE *PREFIX*budget_bills SET next_due_date = ?, start_date = ? WHERE id = ?', date, date, made.id);
const start = async () => app.open('bills');
/** No bills and nothing spent, whatever the test before this one left */
const tidy = async () => {
    for (const b of await app.api.get('/api/bills?revertibleToo=true')) await app.api.del(`/api/bills/${b.id}`);
    for (const t of (await app.api.get('/api/transactions?limit=200')).transactions) await app.api.del(`/api/transactions/${t.id}`);
};

app.feature('pay a bill, undo it, and mark it unpaid', ['bills.pay'], async ({ $, confirm, toast, text, api, shot }) => {
    const milk = await bill('Milk', 12.5, { startDate: dates.day(3) });
    await start();
    assert.equal(await part('Milk', 'due-date'), dates.day(3));
    await card('Milk').locator('.bill-paid-btn').dblclick();
    await undoBar().waitFor();
    await app.settle();
    assert.match(await undoBar().innerText(), /Bill marked as paid\. Future transaction created\./);
    assert.equal(await part('Milk', 'due-date'), `Paid ${dates.today()}, next due ${dates.day(10)}`, 'one payment, one week on');
    assert.equal(await text('#bills-paid-count'), '1');
    assert.equal(await balance(), 987.5, 'and only this payment has left the account');
    assert.deepEqual(await rowsOf(milk), [[dates.today(), 12.5, 'cleared'], [dates.day(10), 12.5, 'scheduled']]);
    await shot('paid');

    await undoBar().locator('.undo-btn').click();
    await toast('Action undone');
    await app.settle();
    assert.equal(await part('Milk', 'due-date'), dates.day(3));
    assert.equal(await balance(), 1000);
    assert.deepEqual(await rowsOf(milk), [[dates.day(3), 12.5, 'scheduled']]);

    // Later, when the undo is gone
    await press('Milk', 'paid');
    await undoBar().waitFor();
    await start();
    assert.equal(await balance(), 987.5);
    await press('Milk', 'unpaid');
    await confirm(false);
    assert.equal(await balance(), 987.5);
    await press('Milk', 'unpaid');
    await confirm();
    await toast('Payment reverted');
    assert.equal(await part('Milk', 'due-date'), dates.day(3));
    assert.equal(await card('Milk').locator('.bill-unpaid-btn').count(), 0, 'only the last payment can go back');
    assert.equal(await balance(), 1000);
    assert.equal((await api.get(`/api/bills/${milk.id}`)).lastPaidDate, null);
    await api.del(`/api/bills/${milk.id}`);
    assert.deepEqual(await rowsOf(milk), []);
});

app.feature('two payments behind takes two clicks', ['bills.pay'], async ({ $, click, api }) => {
    await tidy();
    const rent = await bill('Old rent', 20, { startDate: dates.day(5) });
    await owedSince(rent, dates.day(-10));
    await start();
    assert.equal((await part('Old rent', 'status')).toLowerCase(), 'overdue');
    await press('Old rent', 'paid');
    await undoBar().waitFor();
    await app.settle();
    assert.equal(await part('Old rent', 'due-date'), `Paid ${dates.today()}, next due ${dates.day(-3)}`);
    await press('Old rent', 'paid');
    await app.settle();
    // The first payment is close enough to be asked about
    if (await $('#payment-recorded-modal').count()) await click('#payment-recorded-modal .another-btn');
    if (await $('#matching-tx-modal').count()) {
        await choose('create');
        await click('#matching-tx-modal .confirm-btn');
    }
    await app.settle();
    assert.equal((await api.get(`/api/bills/${rent.id}`)).nextDueDate, dates.day(4));
    assert.equal(await balance(), 960);
});

app.feature('a one-off bill is done once paid', ['bills.pay', 'bills.create'], async ({ confirm, toast, api }) => {
    await tidy();
    const plumber = await bill('Plumber', 75, { frequency: 'one-time', startDate: dates.day(-3) });
    await start();
    assert.equal(await card('Plumber').locator('.bill-skip-btn').count(), 0, 'there is nothing to skip to');
    await press('Plumber', 'paid');
    await undoBar().waitFor();
    await start();
    assert.equal(await part('Plumber', 'due-date'), `Paid ${dates.today()}`);
    assert.equal(await card('Plumber').locator('.bill-paid-btn').count(), 0);
    assert.deepEqual(await rowsOf(plumber), [[dates.today(), 75, 'cleared']]);
    await press('Plumber', 'unpaid');
    await confirm();
    await toast('Payment reverted');
    assert.equal(await part('Plumber', 'due-date'), dates.day(-3));
    assert.equal(await balance(), 1000);
    await api.del(`/api/bills/${plumber.id}`);
});

app.feature('a payment that is there already is linked, not made twice', ['bills.pay'], async ({ page, $, click, confirm, toast, api, shot }) => {
    await tidy();
    const gym = await bill('Gym', 30, { startDate: dates.day(2) });
    const there = await api.post('/api/transactions', { accountId: app.data.account.id, date: dates.today(), amount: 30, type: 'debit', description: 'GYM 0042' });
    await start();
    await press('Gym', 'paid');
    await $('#matching-tx-modal').waitFor();
    assert.match(await $('#matching-tx-modal').innerText(), /GYM 0042/);
    await shot('already-there');
    await choose(there.id);
    await click('#matching-tx-modal .confirm-btn');
    await undoBar().waitFor();
    assert.match(await undoBar().innerText(), /Linked to existing transaction/);
    assert.equal(await balance(), 970);
    assert.deepEqual(await rowsOf(gym), [[dates.today(), 30, 'cleared'], [dates.day(9), 30, 'scheduled']]);
    await press('Gym', 'unpaid');
    await confirm();
    await toast('Payment reverted');
    assert.equal((await api.get(`/api/transactions/${there.id}`)).billId, null, 'money that left the bank stays');
    assert.equal(await balance(), 970);
    // Paid without any transaction
    await press('Gym', 'paid');
    await $('#matching-tx-modal').waitFor();
    await choose('skip');
    await click('#matching-tx-modal .confirm-btn');
    await toast('No transaction was recorded for this payment');
    assert.equal(await balance(), 970);
    assert.equal(await part('Gym', 'due-date'), `Paid ${dates.today()}, next due ${dates.day(9)}`);
    await api.del(`/api/bills/${gym.id}`);
    await api.del(`/api/transactions/${there.id}`);
});

app.feature('skip a payment and undo it', ['bills.skip'], async ({ confirm, toast, api, text }) => {
    await tidy();
    const paper = await bill('Paper', 4, { startDate: dates.today() });
    await start();
    await press('Paper', 'skip');
    assert.match(await confirm(false), /Skip this payment/);
    assert.equal(await part('Paper', 'due-date'), dates.today());
    await press('Paper', 'skip');
    await confirm();
    await undoBar().waitFor();
    assert.match(await undoBar().innerText(), /Payment skipped/);
    assert.equal(await part('Paper', 'due-date'), dates.day(7));
    assert.equal(await text('#bills-paid-count'), '0', 'skipped is not paid');
    assert.deepEqual(await rowsOf(paper), [[dates.day(7), 4, 'scheduled']]);
    assert.equal(await balance(), 1000);
    await undoBar().locator('.undo-btn').click();
    await toast('Action undone');
    await app.settle();
    assert.equal(await part('Paper', 'due-date'), dates.today());
    assert.deepEqual(await rowsOf(paper), [[dates.today(), 4, 'scheduled']]);
    // Paid, then the next one skipped: the undo brings the payment back too
    await press('Paper', 'paid');
    await undoBar().waitFor();
    await press('Paper', 'skip');
    await confirm();
    await undoBar().waitFor();
    assert.equal((await api.get(`/api/bills/${paper.id}`)).nextDueDate, dates.day(14));
    await undoBar().locator('.undo-btn').click();
    await toast('Action undone');
    await app.settle();
    assert.equal(await part('Paper', 'due-date'), `Paid ${dates.today()}, next due ${dates.day(7)}`);
    assert.equal(await card('Paper').locator('.bill-unpaid-btn').count(), 1);
    await api.post(`/api/bills/${paper.id}/unpaid`);
    await api.del(`/api/bills/${paper.id}`);
});

app.feature('auto-pay pays every date that has come', ['bills.autopay'], async ({ page, $, api, toast, click }) => {
    await tidy();
    const { account } = app.data;
    await start();
    await click('#add-bill-btn');
    await page.fill('#bill-name', 'Box');
    await page.fill('#bill-amount', '7');
    await page.selectOption('#bill-frequency', 'weekly');
    await app.setDate('#bill-start-date', dates.day(4));
    assert.ok(await $('#bill-auto-pay').isDisabled(), 'there is no account to pay it from yet');
    await page.selectOption('#bill-account', String(account.id));
    await page.check('#bill-auto-pay');
    await click('#bill-form button[type="submit"]');
    await toast('Bill created successfully');
    const box = (await api.get('/api/bills')).find((b) => b.name === 'Box');
    await runJob('BillReminderJob');
    assert.equal((await api.get(`/api/bills/${box.id}`)).nextDueDate, dates.day(4), 'not before its date');
    assert.equal(await balance(), 1000);
    await owedSince(box, dates.day(-14));
    await runJob('BillReminderJob');
    await start();
    assert.match(await part('Box', 'due-date'), new RegExp(`next due ${dates.day(7)}$`));
    assert.match((await part('Box', 'status')).toLowerCase(), /auto/);
    // Each on its own day: 14 and 7 days ago, and today
    assert.deepEqual((await rowsOf(box)).filter((r) => r[2] === 'cleared'), [[dates.day(-14), 7, 'cleared'], [dates.day(-7), 7, 'cleared'], [dates.today(), 7, 'cleared']]);
    assert.equal(await balance(), 979);
    await runJob('BillReminderJob');
    assert.equal(await balance(), 979, 'and not again');
});

app.feature('a bill ends after its last payment or its end date', ['bills.end'], async ({ page, api, toast, click, $, confirm }) => {
    await tidy();
    const { account } = app.data;
    const make = async (name, fill) => {
        await click('#add-bill-btn');
        await page.fill('#bill-name', name);
        await page.fill('#bill-amount', '10');
        await page.selectOption('#bill-frequency', 'weekly');
        await page.selectOption('#bill-account', String(account.id));
        await app.setDate('#bill-start-date', dates.today());
        await fill();
        await click('#bill-form button[type="submit"]');
        await toast('Bill created successfully');
        return (await api.get('/api/bills')).find((b) => b.name === name);
    };
    const pay = async (name) => {
        await press(name, 'paid');
        await app.settle();
        if (await $('#payment-recorded-modal').count()) await click('#payment-recorded-modal .another-btn');
        if (await $('#matching-tx-modal').count()) {
            await choose('create');
            await click('#matching-tx-modal .confirm-btn');
        }
        await undoBar().waitFor();
        await app.settle();
    };
    await start();
    const sofa = await make('Sofa', () => page.fill('#bill-remaining-payments', '2'));
    await pay('Sofa');
    assert.deepEqual([(await api.get(`/api/bills/${sofa.id}`)).remainingPayments, await part('Sofa', 'due-date')], [1, `Paid ${dates.today()}, next due ${dates.day(7)}`]);
    await pay('Sofa');
    const done = await api.get(`/api/bills/${sofa.id}`);
    assert.deepEqual([done.isActive, done.nextDueDate], [false, null], 'that was the last one');
    assert.equal(await part('Sofa', 'due-date'), `Paid ${dates.today()}`);
    assert.equal((await rowsOf(sofa)).filter((r) => r[2] === 'scheduled').length, 0);
    await press('Sofa', 'unpaid');
    await confirm();
    await toast('Payment reverted');
    const back = await api.get(`/api/bills/${sofa.id}`);
    assert.deepEqual([back.isActive, back.nextDueDate, back.remainingPayments], [true, dates.day(7), 1]);
    await api.del(`/api/bills/${sofa.id}`);

    // Today and in a week, and then it ends
    await start();
    const course = await make('Course', () => app.setDate('#bill-end-date', dates.day(12)));
    await pay('Course');
    assert.equal((await api.get(`/api/bills/${course.id}`)).nextDueDate, dates.day(7));
    await press('Course', 'skip');
    await confirm();
    await app.settle();
    assert.equal((await api.get(`/api/bills/${course.id}`)).isActive, false, 'the next would be after the end');
    await api.del(`/api/bills/${course.id}`);
});

app.feature('payments without a transaction', ['bills.unrecorded'], async ({ $, click, text, api, confirm, toast, shot }) => {
    await tidy();
    const { account } = app.data;
    const before = await balance();
    const make = async (name, extra) => {
        const made = await bill(name, 15, { startDate: dates.day(3), createTransaction: false, ...extra });
        await api.post(`/api/bills/${made.id}/paid`, { recordPayment: false, dueDate: dates.day(3) });
        return made;
    };
    const one = await make('Forgotten');
    const two = await make('Never went');
    const three = await make('In cash');
    const line = (name) => $('#unrecorded-payments-list .unrecorded-payment-row', { hasText: name });
    await start();
    assert.equal(await text('#unrecorded-payments-count'), '3');
    assert.equal(await balance(), before);
    await shot('unrecorded');
    await line('Forgotten').locator('.unrecorded-payment-record').click();
    await toast('Transaction recorded');
    await app.settle();
    assert.deepEqual(await rowsOf(one), [[dates.today(), 15, 'cleared']]);
    assert.equal(await balance(), before - 15);
    await line('Never went').locator('.unrecorded-payment-unpaid').click();
    await confirm();
    await toast('Payment reverted');
    assert.equal(await part('Never went', 'due-date'), dates.day(3));
    await line('In cash').locator('.unrecorded-payment-dismiss').click();
    await app.settle();
    assert.ok(!await $('#unrecorded-payments-card').isVisible());
    await start();
    assert.ok(!await $('#unrecorded-payments-card').isVisible(), 'and it stays away');
    assert.match(await part('In cash', 'due-date'), /^Paid/);
    assert.equal(await balance(), before - 15);
    for (const b of [one, two, three]) await api.del(`/api/bills/${b.id}`);
    assert.ok(account.id);
});

app.feature('payments the bank has not shown, and joining the two', ['bills.unrecorded', 'bills.autopay'], async () => {
    const api = app.as('bank');
    const account = await api.post('/api/accounts', { name: 'Bank', type: 'checking', currency: 'GBP', balance: 500 });
    const imported = async (date, amount, description) => {
        const tx = await api.post('/api/transactions', { accountId: account.id, date, amount, type: 'debit', description });
        await sql('UPDATE *PREFIX*budget_transactions SET import_id = ? WHERE id = ?', `bank-${tx.id}`, tx.id);
        return tx;
    };
    await imported(dates.day(-30), 1, 'From a statement');
    const make = (name, amount, extra = {}) => bill(name, amount, { frequency: 'monthly', dueDay: 1, categoryId: null, accountId: account.id, ...extra }, api);
    const gone = await make('Lapsed club', 9);
    const auto = await make('Streaming', 8, { autoPayEnabled: true });
    const water = await make('Water works', 21, { autoPayEnabled: true });
    await sql('UPDATE *PREFIX*budget_bills SET next_due_date = ?, start_date = NULL WHERE id = ?', dates.day(-10), gone.id);
    await sql('UPDATE *PREFIX*budget_bills SET next_due_date = ? WHERE id = ?', dates.day(-9), auto.id);
    await sql('UPDATE *PREFIX*budget_bills SET next_due_date = ? WHERE id = ?', dates.day(-9), water.id);
    await runJob('BillReminderJob');
    const paid = (await rowsOf(auto, api)).filter((r) => r[2] !== 'scheduled');
    assert.ok(paid.length >= 1 && paid.every((r) => r[2] === 'pending'), `it waits for the bank: ${JSON.stringify(paid)}`);
    await app.inBrowserAs('bank', async ({ $, settle, toast, text, shot, click }) => {
        await app.open('bills');
        const news = $('.budget-dialog .budget-dialog-confirm');
        if (await news.isVisible()) { await news.click(); await settle(); }
        const line = (name) => $('#unconfirmed-payments-list .unrecorded-payment-row', { hasText: name });
        assert.equal(await text('#unconfirmed-payments-count'), '3');
        assert.match(await line('Lapsed club').innerText(), new RegExp(`Due ${dates.day(-10)}, no payment found`));
        assert.match(await line('Streaming').innerText(), new RegExp(`Auto-paid ${dates.day(-9)}, not yet`));
        await shot('not-shown');
        await line('Streaming').locator('.unconfirmed-confirm').click();
        await toast('Payment marked cleared');
        await settle();
        assert.equal(await line('Streaming').count(), 0);
        await line('Lapsed club').locator('.unconfirmed-edit').click();
        await settle();
        assert.equal(await $('#bill-name').inputValue(), 'Lapsed club');
        await click('#bill-modal .cancel-btn');
        await line('Lapsed club').locator('.unconfirmed-pay').click();
        await settle();
        if (await $('#matching-tx-modal').count()) {
            await choose('create');
            await click('#matching-tx-modal .confirm-btn');
        }
        await settle();
        assert.equal(await line('Lapsed club').count(), 0);

        // The bank's own row of the water payment turns up two days on
        const row = await imported(dates.day(-7), 21, 'WATER WORKS PLC');
        const twice = await balance(api, account);
        await app.view('transactions');
        await click('#transactions-view .header-menu-toggle');
        await click('#find-duplicates-btn');
        await settle();
        const pair = $('.bill-pair', { hasText: 'Water works' });
        await pair.waitFor();
        await shot('pair');
        await pair.locator('.bill-pair-merge').click();
        await toast('Payment merged into the bank row');
        assert.equal(await balance(api, account), twice + 21, 'the money is only counted once');
        const left = (await rowsOf(water, api)).filter((r) => r[2] !== 'scheduled');
        assert.deepEqual(left, [[dates.day(-7), 21, 'cleared']]);
        assert.equal((await api.get(`/api/transactions/${row.id}`)).billId, water.id);
    });
});
