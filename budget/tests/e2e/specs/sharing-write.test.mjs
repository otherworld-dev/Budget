import { assert, browserTests, dates } from '../lib/app.mjs';
import { arrive, seedShared, shareAll } from './sharing-help.mjs';

const app = browserTests('sharewrite', {
    others: ['partner'],
    seed: async (api, { others }) => {
        const data = await seedShared(api);
        await shareAll(api, others.partner, data, 'write');
        return data;
    },
});
const refused = async (tries) => {
    const letIn = [];
    for (const [method, path, body] of tries) {
        const { status } = await app.as('partner')[method](`/api/${path}`, body, { raw: true });
        if (status < 400 || status >= 500) letIn.push(`${method} ${path}: ${status}`);
    }
    assert.deepEqual(letIn, []);
};
const joint = async (api) => Number((await api.get('/api/accounts')).find((a) => a.name === 'Joint').balance);

app.feature('with write access they work in the shared account', ['sharing.write'], async ({ api, data, inBrowserAs }) => {
    await inBrowserAs('partner', async (their) => {
        const { page } = their;
        await arrive(their, 'transactions');
        await their.$('#transactions-view tr', { hasText: 'Shop' }).locator('.transaction-edit-btn').click();
        await their.settle();
        await page.fill('#transaction-amount', '45.50');
        await page.fill('#transaction-description', 'Shop & bakery');
        await page.locator('#transaction-form [type="submit"]').first().click();
        await their.settle();
        await their.click('#add-transaction-btn');
        await page.selectOption('#transaction-account', String(data.joint.id));
        await page.selectOption('#transaction-type', 'debit');
        await page.fill('#transaction-amount', '10');
        await page.fill('#transaction-description', 'Papers');
        const offered = await page.locator('#transaction-category option').allInnerTexts();
        assert.ok(offered.some((o) => o.includes('Food')) && !offered.some((o) => o.includes('Hidden')), 'only the categories they were given');
        await page.selectOption('#transaction-category', String(data.food.id));
        await page.locator('#transaction-form [type="submit"]').first().click();
        await their.settle();
        await their.shot('added');
    });
    const mine = (await api.get(`/api/transactions?accountId=${data.joint.id}&limit=20`)).transactions;
    assert.deepEqual(mine.map((t) => [t.description, Number(t.amount), t.categoryId]).sort(), [['Papers', 10, data.food.id], ['Shop & bakery', 45.5, data.food.id]]);
    assert.equal(await joint(api), 944.5, 'in the owner\'s ledger');
});

app.feature('with write access they pay the shared bill', ['sharing.write'], async ({ api, data, as, inBrowserAs }) => {
    const theirs = as('partner');
    await theirs.put(`/api/bills/${data.bill.id}`, { amount: 310 });
    await inBrowserAs('partner', async (their) => {
        await arrive(their, 'bills');
        const card = their.$('#bills-view .bill-card', { hasText: 'Rent' });
        await card.locator('.bill-paid-btn').click();
        await their.settle();
        const go = their.$('.modal:visible button.primary, .budget-dialog .budget-dialog-confirm').last();
        if (await go.isVisible()) { await go.click(); await their.settle(); }
        await their.shot('paid');
    });
    const { transactions } = await api.get(`/api/transactions?accountId=${data.joint.id}&limit=20`);
    assert.ok(transactions.some((t) => [t.vendor, t.description].includes('Rent') && Number(t.amount) === 310), `booked in the owner's account: ${JSON.stringify(transactions.map((t) => [t.date, t.description, t.amount]))}`);
    assert.notEqual((await api.get(`/api/bills/${data.bill.id}`)).nextDueDate, data.bill.nextDueDate, 'and it moves on for the owner');
});

app.feature('with write access everything can be edited, nothing deleted', ['sharing.write'], async ({ api, data, as }) => {
    const theirs = as('partner');
    await theirs.put(`/api/categories/${data.food.id}`, { name: 'Groceries' });
    await theirs.put(`/api/recurring-income/${data.income.id}`, { amount: 950 });
    await theirs.put(`/api/savings-goals/${data.goal.id}`, { currentAmount: 300 });
    await theirs.put(`/api/projects/${data.project.id}`, { name: 'Feast', categoryId: data.food.id, totalAmount: 250, startDate: dates.day(-5) });
    await theirs.put(`/api/import-rules/${data.rule.id}`, { name: 'All shops' });
    assert.equal((await api.get('/api/categories')).find((c) => c.id === data.food.id).name, 'Groceries');
    assert.equal(Number((await api.get('/api/recurring-income'))[0].amount), 950);
    assert.equal(Number((await api.get('/api/savings-goals'))[0].currentAmount), 300);
    assert.equal(Number((await api.get('/api/projects'))[0].totalAmount), 250);
    assert.equal((await api.get('/api/import-rules'))[0].name, 'All shops');
    await refused([
        ['del', `accounts/${data.joint.id}`], ['del', `categories/${data.food.id}`], ['del', `bills/${data.bill.id}`], ['del', `recurring-income/${data.income.id}`],
        ['del', `savings-goals/${data.goal.id}`], ['del', `projects/${data.project.id}`], ['del', `import-rules/${data.rule.id}`],
        ['put', `categories/${data.food.id}`, { type: 'income' }], ['put', `categories/${data.food.id}`, { budgetAmount: 5 }],
        ['put', `categories/${data.food.id}`, { excludedFromReports: true }], ['post', 'categories', { name: 'Under', type: 'expense', parentId: data.food.id }],
        ['put', `accounts/${data.pot.id}`, { name: 'Taken' }], ['post', 'transactions', { accountId: data.pot.id, date: dates.today(), amount: 1, type: 'debit', description: 'x' }],
        ['put', `transactions/${data.shop.id}`, { categoryId: data.hidden.id }],
    ]);
});

app.feature('with full control they can delete, but never an account, category or rule', ['sharing.write'], async ({ api, data, as }) => {
    const theirs = as('partner');
    await shareAll(api, theirs, data, 'full');
    await theirs.put(`/api/categories/${data.food.id}`, { budgetAmount: 80, budgetPeriod: 'monthly' });
    const under = await theirs.post('/api/categories', { name: 'Treats', type: 'expense', parentId: data.food.id });
    const mine = await api.get('/api/categories');
    assert.equal(Number(mine.find((c) => c.id === data.food.id).budgetAmount), 80);
    assert.equal(mine.find((c) => c.id === under.id)?.parentId, data.food.id, 'the new one is in the owner\'s tree');
    await refused([['del', `categories/${data.food.id}`], ['del', `accounts/${data.joint.id}`], ['del', `import-rules/${data.rule.id}`]]);
    for (const path of [`bills/${data.bill.id}`, `recurring-income/${data.income.id}`, `savings-goals/${data.goal.id}`, `projects/${data.project.id}`]) {
        await theirs.del(`/api/${path}`);
        assert.equal((await api.get(`/api/${path}`, { raw: true })).status, 404, path);
    }
});
