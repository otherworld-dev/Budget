import { assert, browserTests, dates } from '../lib/app.mjs';

const app = browserTests('shared-expenses', {
    others: ['friend'],
    seed: async (api) => {
        const main = await api.post('/api/accounts', { name: 'Everyday', type: 'checking', balance: 1000, currency: 'GBP' });
        return { main: main.id };
    },
});

let made = 0;
const contact = async (name = `Pal ${++made}`) => app.api.post('/api/shared/contacts', { name });
const add = async (amount, description, type = 'debit') => (await app.api.post('/api/transactions', { accountId: app.data.main, date: dates.day(-2), amount, type, description })).id;
const owe = (id, contactId, amount) => app.api.put(`/api/shared/transactions/${id}/shares`, { splits: [{ contactId, amount: String(amount) }] });
const card = (id) => app.page.locator(`.contact-card[data-contact-id="${id}"]`);
const balance = async (id) => {
    const found = (await app.api.get('/api/shared/balances')).contacts.find((c) => c.contact.id === id);
    return Object.fromEntries(found.balances.map((b) => [b.currency, b.amount]));
};
const openShared = () => app.open('shared-expenses');
const details = async (id) => { await openShared(); await card(id).click(); await app.settle(); };
const line = (id) => app.page.locator(`#transactions-table tr[data-transaction-id="${id}"]`);
const share = async (id) => {
    await app.open('transactions');
    await line(id).locator('.more-actions-btn').click();
    await app.page.locator('.action-menu-fixed .transaction-share-btn').click();
    await app.page.locator('#share-people .share-person-row').first().waitFor();
};
const person = (id) => app.page.locator(`#share-people .share-person-row[data-person="${id}"]`);
const tick = (id, on = true) => person(id).locator('.share-person-check').setChecked(on);
const part = (id) => person(id).locator('.share-person-amount').innerText();
const save = () => app.click('#share-expense-form [type="submit"]');

app.feature('add, change and delete a contact', ['expenses.contacts'], async ({ page, $, click, toast, confirm, api }) => {
    await openShared();
    await click('#add-contact-btn');
    await page.fill('#contact-name', 'Priya');
    await page.fill('#contact-email', 'priya@example.org');
    await click('#contact-form [type="submit"]');
    await toast('Contact added');
    await app.settle();
    const { id } = (await api.get('/api/shared/contacts')).find((c) => c.name === 'Priya');
    assert.match(await card(id).innerText(), /Priya[\s\S]*priya@example\.org[\s\S]*Settled/);
    await card(id).hover();
    await card(id).locator('.edit-contact-btn').click();
    assert.equal(await $('#contact-email').inputValue(), 'priya@example.org');
    await page.fill('#contact-name', 'Priya N');
    await page.fill('#contact-email', '');
    await click('#contact-form [type="submit"]');
    await toast('Contact updated');
    await app.settle();
    const changed = (await api.get('/api/shared/contacts')).find((c) => c.id === id);
    assert.deepEqual([changed.name, changed.email], ['Priya N', null], 'the email can be emptied');
    await card(id).hover();
    await card(id).locator('.delete-contact-btn').click();
    await confirm(false);
    assert.ok(await card(id).isVisible());
    await card(id).hover();
    await card(id).locator('.delete-contact-btn').click();
    await confirm();
    await toast('Contact deleted');
    await app.settle();
    assert.equal(await card(id).count(), 0);
});

app.feature('split a payment equally and the odd penny stays with you', ['expenses.split'], async ({ $, toast, shot }) => {
    const [a, b] = [await contact(), await contact()];
    const id = await add(10, 'Pizza');
    await share(id);
    await tick(a.id);
    await tick(b.id);
    await shot('split');
    assert.deepEqual([await part('me'), await part(a.id), await part(b.id)], ['£3.34', '£3.33', '£3.33']);
    assert.equal(await $('#share-summary').innerText(), 'The others owe you £6.66. Your share is £3.34.');
    await save();
    await toast('Split saved');
    await app.settle();
    assert.deepEqual([await balance(a.id), await balance(b.id)], [{ GBP: 3.33 }, { GBP: 3.33 }]);
    assert.ok(await line(id).locator('.shared-indicator').isVisible());
    assert.equal((await app.api.get(`/api/accounts/${app.data.main}`)).balance, 990, 'sharing does not move the account');
});

app.feature('split by percentage and by amount, then take the split away', ['expenses.split'], async ({ page, $, toast }) => {
    const a = await contact();
    const id = await add(80, 'Theatre');
    await share(id);
    await tick(a.id);
    await page.selectOption('#share-split-type', 'percent');
    await person('me').locator('.share-person-value').fill('75');
    await person(a.id).locator('.share-person-value').fill('30');
    await save();
    assert.ok(await $('#share-expense-modal').isVisible(), '105% is refused');
    await person(a.id).locator('.share-person-value').fill('25');
    assert.equal(await part(a.id), '£20.00');
    await save();
    await toast('Split saved');
    await app.settle();
    assert.deepEqual(await balance(a.id), { GBP: 20 });

    await share(id);
    await page.selectOption('#share-split-type', 'amount');
    await person(a.id).locator('.share-person-value').fill('80.01');
    await save();
    assert.ok(await $('#share-expense-modal').isVisible(), 'more than the payment is refused');
    await person(a.id).locator('.share-person-value').fill('32.5');
    assert.equal(await part('me'), '£47.50');
    await save();
    await toast('Split saved');
    await app.settle();
    assert.deepEqual(await balance(a.id), { GBP: 32.5 });

    await share(id);
    await app.click('#share-remove-btn');
    await app.confirm();
    await toast('Split removed');
    await app.settle();
    assert.deepEqual(await balance(a.id), {});
    assert.equal(await line(id).locator('.shared-indicator').count(), 0);
});

app.feature('money in is owed the other way round', ['expenses.split'], async ({ $, toast }) => {
    const a = await contact();
    const id = await add(60, 'Refund for the trip', 'credit');
    await share(id);
    await tick(a.id);
    await save();
    await toast('Split saved');
    assert.deepEqual(await balance(a.id), { GBP: -30 });
    await openShared();
    assert.ok(await card(a.id).locator('.contact-balance.owing').isVisible());
    assert.match(await $('#split-total-owing').innerText(), /£30\.00/);
});

app.feature('an expense someone else paid', ['expenses.paid-by'], async ({ page, $, click, toast, confirm, shot }) => {
    const a = await contact();
    await openShared();
    await click('#add-paid-expense-btn');
    await page.fill('#share-expense-description', 'Taxi');
    await app.setDate('#share-expense-date', dates.day(-1));
    await page.fill('#share-expense-amount', '25');
    await page.selectOption('#share-expense-currency', 'GBP');
    await page.selectOption('#share-paid-by', String(a.id));
    await tick('me');
    await tick(a.id);
    await shot('paid-by');
    assert.equal(await $('#share-summary').innerText(), `You owe ${a.name} £12.50. Your share is £12.50.`);
    await save();
    await toast('Expense saved');
    await app.settle();
    assert.deepEqual(await balance(a.id), { GBP: -12.5 });
    assert.equal((await app.api.get('/api/transactions?search=Taxi')).transactions.length, 0, 'nothing is added to your accounts');

    await details(a.id);
    await page.locator('.edit-paid-expense-btn').click();
    await app.settle();
    await page.fill('#share-expense-amount', '30');
    assert.equal(await $('#share-summary').innerText(), `You owe ${a.name} £17.50. Your share is £17.50.`, 'reopened by amount: the rest is yours');
    await page.selectOption('#share-split-type', 'equal');
    await save();
    await toast('Expense saved');
    await app.settle();
    assert.deepEqual(await balance(a.id), { GBP: -15 });

    await details(a.id);
    await page.locator('.edit-paid-expense-btn').click();
    await app.settle();
    await click('#share-remove-btn');
    await confirm();
    await toast('Expense deleted');
    await app.settle();
    assert.deepEqual(await balance(a.id), {});
});

app.feature('settle one of three, then the rest', ['expenses.settle'], async ({ page, $, click, toast, confirm, shot }) => {
    const a = await contact();
    const [one, two, three] = [await add(20, 'Beer'), await add(15, 'Chips'), await add(8, 'Winnings', 'credit')];
    await owe(one, a.id, 10);
    await owe(two, a.id, 7.5);
    await owe(three, a.id, -4);
    await details(a.id);
    assert.equal(await page.locator('.share-item').count(), 3);
    assert.match(await $('#contact-details-balance').innerText(), /13\.50/);
    await click('#record-settlement-btn');
    await page.locator('.settlement-share-checkbox').first().waitFor();
    const total = () => $('#settlement-total-amount').innerText();
    assert.equal(await total(), `${a.name} pays you £13.50`);
    await page.selectOption('#settlement-direction', 'out');
    assert.equal(await total(), `You pay ${a.name} £4.00`);
    await page.selectOption('#settlement-direction', 'in');
    assert.equal(await total(), `${a.name} pays you £17.50`);
    await page.selectOption('#settlement-direction', 'net');
    await page.uncheck('#settlement-select-all');
    await click('#settlement-form [type="submit"]');
    await toast('Please select at least one expense to settle');
    await page.locator('.settlement-share-item', { hasText: 'Beer' }).locator('input').check();
    assert.equal(await total(), `${a.name} pays you £10.00`);
    await page.fill('#settlement-notes', 'cash');
    await shot('settle');
    await click('#settlement-form [type="submit"]');
    await toast('Expenses settled');
    await app.settle();
    assert.deepEqual(await balance(a.id), { GBP: 3.5 });

    await details(a.id);
    await page.click('#contact-details-modal [data-tab="settlements"]');
    assert.match(await page.locator('.settlement-item').innerText(), /Received £10\.00[\s\S]*cash/);
    await click('#settle-all-btn');
    await confirm();
    await toast('All expenses settled');
    await app.settle();
    assert.deepEqual(await balance(a.id), {});
    assert.match(await card(a.id).innerText(), /Settled/);
    await app.open('transactions');
    assert.ok(await line(one).locator('.shared-settled-indicator').isVisible());
});

app.feature('undo a settlement', ['expenses.settle'], async ({ page, click, toast, confirm, api, shot }) => {
    const a = await contact();
    const [one, two] = [await add(20, 'Pizza'), await add(30, 'Taxi')];
    await owe(one, a.id, 10);
    await owe(two, a.id, 12);
    await api.post(`/api/shared/contacts/${a.id}/settle`, { date: dates.today() });
    assert.deepEqual(await balance(a.id), {});
    // One from before Budget noted which expenses a settlement settled
    await api.post('/api/shared/settlements', { contactId: a.id, amount: 3, date: dates.day(-400), currency: 'GBP' });

    const settlements = async () => { await details(a.id); await page.click('#contact-details-modal [data-tab="settlements"]'); };
    const undo = (sum) => page.locator('.settlement-item', { hasText: sum }).locator('.undo-settlement-btn').click();
    await settlements();
    await shot('settlements');
    await undo('£22.00');
    await confirm(false);
    assert.deepEqual(await balance(a.id), {});
    await undo('£22.00');
    assert.match(await confirm(), /2 expenses it settled will be open again/);
    await toast('Settlement undone');
    await app.settle();
    assert.deepEqual(await balance(a.id), { GBP: 22 });
    assert.match(await page.locator('#contact-details-balance').innerText(), /22\.00/);
    assert.equal(await page.locator('.share-item .share-status', { hasText: 'Open' }).count(), 2);

    await page.click('#contact-details-modal [data-tab="settlements"]');
    await undo('£3.00');
    assert.match(await confirm(), /no record of which expenses/);
    await toast('Settlement removed');
    await app.settle();
    assert.deepEqual(await balance(a.id), { GBP: 22 });
    assert.equal(await page.locator('.settlement-item').count(), 0);
    await app.open('transactions');
    assert.equal(await line(one).locator('.shared-settled-indicator').count(), 0);
});

app.feature('what a friend splits with you, from both sides', ['expenses.with-me', 'expenses.contacts'], async (all) => {
    const { page, $, click, toast, api, others } = all;
    const friend = others.friend;
    await openShared();
    await click('#add-contact-btn');
    await page.locator('#contact-user-search').fill(friend.user);
    await page.locator('.user-picker-option', { hasText: 'friend shared-expenses' }).click();
    assert.equal(await $('#contact-name').inputValue(), 'friend shared-expenses');
    await click('#contact-form [type="submit"]');
    await toast('Contact added');
    await app.settle();
    const linked = (await api.get('/api/shared/contacts')).find((c) => c.name === 'friend shared-expenses');
    assert.equal(linked.nextcloudUserId, friend.user);
    const id = await add(50, 'Concert');
    await owe(id, linked.id, 20);
    assert.deepEqual(await balance(linked.id), { GBP: 20 });

    await app.inBrowserAs('friend', async (theirs) => {
        await theirs.open('shared-expenses');
        const row = theirs.page.locator('.shared-with-me-item', { hasText: 'Concert' });
        await row.waitFor();
        await theirs.shot('with-me');
        assert.match(await row.innerText(), /from main shared-expenses[\s\S]*£20\.00[\s\S]*Outstanding/i);
        assert.equal((await friend.get('/api/transactions')).transactions.length, 0, 'their own books are untouched');
        assert.equal((await friend.get('/api/shared/shared-with-me')).length, 1, 'only what is shared with them');
    });
    await details(linked.id);
    await click('#settle-all-btn');
    await app.confirm();
    await toast('All expenses settled');
    await app.inBrowserAs('friend', async (theirs) => {
        await theirs.open('shared-expenses');
        const row = theirs.page.locator('.shared-with-me-item', { hasText: 'Concert' });
        await row.waitFor();
        assert.match(await row.innerText(), /Settled/i);
    });
});
