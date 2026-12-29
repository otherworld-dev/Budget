import { assert, browserTests, dates } from '../lib/app.mjs';

const app = browserTests('transactions-split', {
    seed: async (api) => {
        const { id: account } = await api.post('/api/accounts', { name: 'Day', type: 'checking', balance: 1000, currency: 'GBP' });
        const { id: wallet } = await api.post('/api/accounts', { name: 'Wallet', type: 'cryptocurrency', balance: 1, currency: 'BTC' });
        const cats = {};
        for (const name of ['Food', 'Home', 'Fun']) cats[name] = (await api.post('/api/categories', { name, type: 'expense', color: '#118833' })).id;
        const { id: tag } = await api.post('/api/tags/global', { name: 'Party', color: '#0044aa' });
        return { account, wallet, cats, tag };
    },
});

const add = async (description, amount, accountId = app.data.account) =>
    (await app.api.post('/api/transactions', { accountId, date: dates.today(), amount, type: 'debit', description })).id;
const parts = async (id) => (await app.api.get(`/api/transactions/${id}/splits`)).map((s) => [s.categoryId, s.amount]);
const line = (id) => app.page.locator(`#transactions-table tr[data-transaction-id="${id}"]`);
const row = (i) => app.page.locator('#inline-splits-container .split-row').nth(i);
const openForm = async (id) => { await app.open('transactions'); await line(id).locator('.transaction-edit-btn').click(); await app.settle(); };
const choose = (i, category) => row(i).locator('.inline-split-category').selectOption(String(app.data.cats[category]), { force: true });
const save = () => app.click('#transaction-form [type="submit"]');
const balance = async () => (await app.api.get(`/api/accounts/${app.data.account}`)).balance;
/** What the month's spending says was spent in each category. */
const spent = async () => {
    const all = await app.api.get(`/api/categories/spending?startDate=${dates.inMonth(0, 1)}&endDate=${dates.inMonth(1, 0)}`);
    const of = (id) => Number(all.find((c) => (c.categoryId ?? c.id) === id)?.spent ?? 0);
    return Object.fromEntries(Object.entries(app.data.cats).map(([name, id]) => [name, of(id)]));
};

app.feature('split a transaction, change its parts and put it together again', ['transactions.split'], async ({ page, $, toast, confirm, text, shot, data }) => {
    const id = await add('Supermarket', 50);
    const before = { balance: await balance(), spent: await spent() };
    await openForm(id);
    await $('#transaction-split-toggle').check({ force: true });
    await app.settle();
    await row(0).locator('.inline-split-amount').fill('30.25');
    await choose(0, 'Food');
    await choose(1, 'Home');
    assert.equal(Number(await row(1).locator('.inline-split-amount').inputValue()), 19.75, 'the last part is what is left');
    assert.match(await text('#inline-split-remaining'), /Fully allocated/);
    await shot('form');
    await save();
    await toast('Transaction updated');
    await app.settle();
    assert.deepEqual(await parts(id), [[data.cats.Food, 30.25], [data.cats.Home, 19.75]]);
    assert.ok(await line(id).locator('.split-indicator').first().isVisible());
    assert.equal(await balance(), before.balance, 'a split moves no money');
    let now = await spent();
    assert.equal(now.Food - before.spent.Food, 30.25);
    assert.equal(now.Home - before.spent.Home, 19.75);

    // Three parts now
    await openForm(id);
    await row(0).locator('.inline-split-amount').fill('20');
    await app.click('#inline-add-split-btn');
    await row(1).locator('.inline-split-amount').fill('10');
    await choose(2, 'Fun');
    assert.equal(Number(await row(2).locator('.inline-split-amount').inputValue()), 20);
    await save();
    await toast('Transaction updated');
    await app.settle();
    assert.equal((await parts(id)).reduce((s, p) => s + p[1], 0), 50);
    now = await spent();
    assert.equal(now.Food - before.spent.Food, 20);

    // One again
    await openForm(id);
    await $('#transaction-split-toggle').uncheck({ force: true });
    await app.settle();
    if (await page.locator('.budget-dialog').count()) await confirm();
    await page.locator('#transaction-category').selectOption(String(data.cats.Food), { force: true });
    await save();
    if (await page.locator('.budget-dialog').count()) await confirm();
    await toast('Transaction updated');
    await app.settle();
    const tx = await app.api.get(`/api/transactions/${id}`);
    assert.deepEqual([!!tx.isSplit, tx.categoryId, tx.amount], [false, data.cats.Food, 50]);
    assert.deepEqual(await parts(id), []);
    assert.equal(await balance(), before.balance);
    assert.equal((await spent()).Food - before.spent.Food, 50);
});

app.feature('parts that come to more than the transaction are not saved', ['transactions.split'], async ({ $, page }) => {
    const id = await add('Too much', 10);
    await openForm(id);
    await $('#transaction-split-toggle').check({ force: true });
    await app.settle();
    await row(0).locator('.inline-split-amount').fill('10');
    await save();
    assert.ok(await $('#transaction-modal').isVisible(), 'a part of nothing');
    assert.ok(await page.locator('.budget-toast').count() > 0 || await row(1).isVisible());
    assert.deepEqual(await parts(id), []);
    const bad = await app.api.post(`/api/transactions/${id}/splits`, { splits: [{ amount: 9 }, { amount: 9 }] }, { raw: true });
    assert.equal(bad.status, 400);
});

app.feature('split while adding, and delete it whole', ['transactions.split', 'transactions.delete'], async ({ page, $, toast, confirm, data }) => {
    const start = await balance();
    await app.open('transactions');
    await app.click('#add-transaction-btn');
    await app.click('#transaction-type-toggle [data-value="debit"]');
    await page.fill('#transaction-amount', '9');
    await page.locator('#transaction-account').selectOption(String(data.account), { force: true });
    await page.fill('#transaction-description', 'New split');
    await $('#transaction-split-toggle').check({ force: true });
    await app.settle();
    await row(0).locator('.inline-split-amount').fill('4');
    await choose(0, 'Food');
    await choose(1, 'Fun');
    await save();
    await toast('Transaction created');
    await app.settle();
    const { id } = (await app.api.get('/api/transactions?search=New%20split')).transactions[0];
    assert.deepEqual(await parts(id), [[data.cats.Food, 4], [data.cats.Fun, 5]]);
    assert.equal(await balance(), start - 9);
    await line(id).locator('.more-actions-btn').click();
    await $('.action-menu-fixed .transaction-delete-btn').click();
    await confirm();
    await toast('Transaction deleted');
    assert.equal(await balance(), start);
});

app.feature('a part of a split can be changed and tagged by itself', ['transactions.split'], async ({ api, data, page, text }) => {
    const id = await add('Tagged parts', 30);
    const [first] = await api.post(`/api/transactions/${id}/splits`, { splits: [{ amount: 10, categoryId: data.cats.Food, tagIds: [data.tag] }, { amount: 20, categoryId: data.cats.Home }] });
    await api.put(`/api/transactions/${id}/splits/${first.id}`, { categoryId: data.cats.Fun });
    assert.deepEqual((await parts(id))[0], [data.cats.Fun, 10]);
    await openForm(id);
    assert.match(await text('#inline-splits-container'), /Party/);
    assert.ok(await page.locator('#inline-splits-container .split-row').first().getByText('Party').first().isVisible());
    await app.click('#transaction-modal .cancel-btn');
    await api.del(`/api/transactions/${id}/splits`);
    assert.deepEqual(await parts(id), []);
});

app.feature('split a payment of a coin with eight decimals', ['transactions.split'], async ({ $, toast, data }) => {
    const id = await add('Coin', 0.00305, data.wallet);
    await openForm(id);
    await $('#transaction-split-toggle').check({ force: true });
    await app.settle();
    await row(0).locator('.inline-split-amount').fill('0.001');
    await choose(0, 'Food');
    await choose(1, 'Home');
    assert.equal(Number(await row(1).locator('.inline-split-amount').inputValue()), 0.00205);
    await save();
    await toast('Transaction updated');
    assert.deepEqual(await parts(id), [[data.cats.Food, 0.001], [data.cats.Home, 0.00205]]);
});
