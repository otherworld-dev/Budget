import { assert, browserTests, dates } from '../lib/app.mjs';
import { everything, seedShared, shareAll } from './sharing-help.mjs';

const app = browserTests('sharing', { others: ['partner', 'third'], seed: seedShared });
const row = (user) => app.page.locator('.sharing-item', { hasText: user });
const invite = async (user) => {
    await app.page.fill('#share-username-input', user);
    await app.page.locator('#share-add-btn').click();
    await app.settle();
};
const section = (type) => app.page.locator(`.share-config-section[data-type="${type}"]`);
const tick = (type, item) => section(type).locator(`input[data-entity-id="${item.id}"]`).check();
const idOf = async (name) => (await app.api.get('/api/shares/outgoing')).find((s) => s.sharedWithUserId === app.as(name).user)?.id;

app.feature('invite someone; they decline, then accept', ['sharing.invite'], async ({ page, api, as, view, toast, inBrowserAs, shot }) => {
    const partner = as('partner');
    await view('sharing');
    assert.match(await page.locator('#sharing-content').innerText(), /You have not shared your budget with anyone yet/);
    await invite(partner.user);
    assert.match(await row(partner.user).innerText(), /Pending/i);
    assert.equal((await partner.get('/api/shares/pending')).length, 1);
    assert.deepEqual(await partner.get('/api/accounts'), [], 'nothing is shared yet');

    await inBrowserAs('partner', async (their) => {
        await their.open('sharing');
        await their.click('.btn-decline-share');
        assert.equal(await their.$('.btn-accept-share').count(), 0);
    });
    assert.deepEqual(await partner.get('/api/shares/pending'), []);

    const old = await idOf('partner');
    if (old) await api.del(`/api/shares/${old}`);
    await view('sharing');
    await invite(partner.user);
    await inBrowserAs('partner', async (their) => {
        await their.open('sharing');
        await their.click('.btn-accept-share');
        assert.match(await row(api.user).innerText(), /Active/i);
        await their.shot('partner');
    });
    await view('dashboard');
    await view('sharing');
    assert.match(await row(partner.user).innerText(), /Active/i);
    await shot('owner');
});

app.feature('nobody that cannot be invited is', ['sharing.invite'], async ({ page, api, as, view }) => {
    await view('sharing');
    const before = (await api.get('/api/shares/outgoing')).length;
    for (const user of ['nobody-by-this-name', api.user, as('partner').user]) {
        assert.ok((await api.post('/api/shares', { sharedWithUserId: user }, { raw: true })).status >= 400, user);
    }
    app.expectHttp(400, '/api/shares');
    await invite('nobody-by-this-name');
    assert.ok(await page.locator('.budget-toast').count() > 0, 'it says why');
    assert.equal((await api.get('/api/shares/outgoing')).length, before);
    const id = await idOf('partner');
    for (const [method, path] of [['post', 'accept'], ['post', 'decline'], ['post', 'leave'], ['get', 'items'], ['get', 'auto-config']]) {
        assert.ok((await (method === 'get' ? as('third').get(`/api/shares/${id}/${path}`, { raw: true }) : as('third').post(`/api/shares/${id}/${path}`, {}, { raw: true }))).status >= 400, `a stranger's ${path}`);
    }
    assert.ok((await as('third').del(`/api/shares/${id}`, undefined, { raw: true })).status >= 400);
    assert.ok((await as('partner').put(`/api/shares/${id}/items/account`, { entityIds: [1], permission: 'write' }, { raw: true })).status >= 400, 'they cannot choose what they get');
});

app.feature('choose what they see, and share what comes later', ['sharing.items'], async ({ page, api, data, as, view, click, toast, shot }) => {
    const partner = as('partner');
    const id = await idOf('partner');
    await view('sharing');
    await click('.btn-configure-share');
    await page.locator('.share-config-content').waitFor();
    await tick('account', data.joint);
    await section('category').locator('.btn-select-all').click();
    await section('category').locator('.share-config-permission').selectOption('write');
    await section('savings_goal').locator('.share-config-autoshare').check();
    await tick('savings_goal', data.goal);
    assert.deepEqual(await section('account').locator('.share-config-permission option').evaluateAll((all) => all.map((o) => o.value)), ['read', 'write']);
    await shot('configure');
    await click('.btn-save-config');
    await toast(/Share configuration saved/);

    assert.deepEqual((await partner.get('/api/accounts')).map((a) => a.name), ['Joint']);
    assert.deepEqual((await partner.get('/api/categories')).map((c) => c.name).sort(), ['Food', 'Hidden', 'Pay']);
    assert.deepEqual(await partner.get('/api/bills'), []);
    const later = await api.post('/api/savings-goals', { name: 'Later', targetAmount: 5 });
    assert.deepEqual((await partner.get('/api/savings-goals')).map((g) => g.name).sort(), ['Later', 'Trip']);
    await api.del(`/api/savings-goals/${later.id}`);

    await view('dashboard');
    await view('sharing');
    // The panel that was open opens again by itself
    await page.locator('.share-config-content').waitFor();
    assert.equal(await section('category').locator('.share-config-permission').inputValue(), 'write', 'kept');
    assert.equal(await section('savings_goal').locator('.share-config-autoshare').isChecked(), true);
    await section('account').locator(`input[data-entity-id="${data.joint.id}"]`).uncheck();
    await click('.btn-save-config');
    await toast(/Share configuration saved/);
    assert.deepEqual(await partner.get('/api/accounts'), [], 'taken away again');
    await api.put(`/api/shares/${id}/auto-config/savings_goal`, { enabled: false, permission: 'read' });
});

app.feature('they see what is shared and nothing else', ['sharing.read-only', 'sharing.items'], async ({ api, data, as }) => {
    await shareAll(api, as('partner'), data, 'read');
    const theirs = as('partner');
    assert.deepEqual((await theirs.get('/api/accounts')).map((a) => [a.name, Number(a.balance)]), [['Joint', 960]]);
    assert.deepEqual((await theirs.get('/api/transactions?limit=50')).transactions.map((t) => t.description), ['Shop']);
    assert.equal((await theirs.get('/api/reports/summary')).totals.currentBalance, 960);
    for (const path of [`accounts/${data.secret.id}`, `transactions/${data.gift.id}`, `categories/${data.hidden.id}`, `accounts/${data.pot.id}/reconciliation/history`]) {
        const answer = await theirs.get(`/api/${path}`, { raw: true });
        assert.ok(answer.status >= 400, `${path} answered ${answer.status}`);
    }
    for (const path of ['accounts', 'bills', 'savings-goals', 'transactions?limit=50', 'categories']) {
        assert.ok((await as('third').get(`/api/${path}`).then(JSON.stringify)).match(/"Joint"|"Rent"|"Trip"|"Shop"|"Food"/) === null, `a stranger's ${path}`);
    }
});

app.feature('with read access nothing can be changed through the API', ['sharing.read-only'], async ({ api, data, as }) => {
    const { joint, food, shop, bill, income, goal, project, rule } = data;
    const theirs = as('partner');
    const own = await theirs.post('/api/accounts', { name: 'Mine', type: 'checking', currency: 'GBP', openingBalance: 50, balance: 50 });
    const ownTx = await theirs.post('/api/transactions', { accountId: own.id, date: dates.today(), amount: 40, type: 'credit', description: 'Mine' });
    const before = await everything(api);
    const today = dates.today();
    const tries = [
        ['put', `accounts/${joint.id}`, { name: 'Taken' }], ['del', `accounts/${joint.id}`],
        ['post', `accounts/${joint.id}/reconcile`, { statementBalance: 1 }], ['post', `accounts/${joint.id}/reconciliation/session`, { statementBalance: 1, statementDate: today }],
        ['post', `accounts/${joint.id}/interest-rates`, { rate: 5, compoundingFrequency: 'daily', effectiveDate: today }],
        ['post', 'transactions', { accountId: joint.id, date: today, amount: 1, type: 'debit', description: 'Sneaky' }],
        ['put', `transactions/${shop.id}`, { amount: 1 }], ['del', `transactions/${shop.id}`],
        ['post', `transactions/${shop.id}/splits`, { splits: [{ categoryId: food.id, amount: 20 }, { categoryId: food.id, amount: 20 }] }],
        ['put', `transactions/${shop.id}/tags`, { tagIds: [] }], ['post', `transactions/${ownTx.id}/link/${shop.id}`],
        ['put', `transactions/${ownTx.id}`, { accountId: joint.id }],
        ['put', `categories/${food.id}`, { name: 'Taken' }], ['del', `categories/${food.id}`],
        ['post', 'categories', { name: 'Under', type: 'expense', parentId: food.id }],
        ['put', `categories/${food.id}/budget/${dates.month()}`, { amount: 5 }],
        ['put', `bills/${bill.id}`, { amount: 1 }], ['del', `bills/${bill.id}`], ['post', `bills/${bill.id}/paid`, { recordPayment: true }],
        ['post', `bills/${bill.id}/skip`], ['post', `bills/${bill.id}/unpaid`],
        ['put', `recurring-income/${income.id}`, { amount: 1 }], ['del', `recurring-income/${income.id}`], ['post', `recurring-income/${income.id}/received`], ['post', `recurring-income/${income.id}/skip`],
        ['put', `savings-goals/${goal.id}`, { currentAmount: 1 }], ['del', `savings-goals/${goal.id}`],
        ['put', `projects/${project.id}`, { totalAmount: 1 }], ['del', `projects/${project.id}`],
        ['put', `import-rules/${rule.id}`, { name: 'Taken' }], ['del', `import-rules/${rule.id}`],
    ];
    assert.equal((await theirs.get('/api/bills')).length, 1, 'they do see it');
    const letIn = [];
    for (const [method, path, body] of tries) {
        const { status } = await theirs[method](`/api/${path}`, body, { raw: true });
        if (status < 400 || status >= 500) letIn.push(`${method} ${path}: ${status}`);
    }
    // These answer 200 and say per row what failed
    await theirs.post('/api/transactions/bulk-delete', { ids: [shop.id] }, { raw: true });
    await theirs.post('/api/transactions/bulk-edit', { ids: [shop.id], updates: { vendor: 'Taken' } }, { raw: true });
    await theirs.post('/api/transactions/bulk-reconcile', { ids: [shop.id], reconciled: true }, { raw: true });
    await theirs.post('/api/transactions/bulk-categorize', { updates: [{ id: shop.id, categoryId: null }] }, { raw: true });
    await theirs.post('/api/categories/reorder', { categories: [{ id: food.id, sortOrder: 9 }] }, { raw: true });
    assert.deepEqual(await everything(api), before, 'the owner\'s data is as it was');
    assert.deepEqual(letIn, [], 'every try is refused');
    await theirs.del(`/api/transactions/${ownTx.id}`);
    await theirs.del(`/api/accounts/${own.id}`);
});

app.feature('with read access no page offers a change', ['sharing.read-only'], async ({ data, inBrowserAs }) => {
    await inBrowserAs('partner', async (their) => {
        await their.open('accounts');
        const buttons = async (scope) => scope.locator('button:visible, a.button:visible').evaluateAll((all) => all.map((b) => (b.title || b.getAttribute('aria-label') || b.innerText).trim()));
        const change = /^(edit|delete|duplicate|mark|skip|reconcile|import|add|match|split|pay)/i;
        const offered = {};
        for (const [view, name] of [['accounts', 'Joint'], ['transactions', 'Shop'], ['bills', 'Rent'], ['income', 'Wage'], ['savings-goals', 'Trip'], ['projects', 'Feast'], ['rules', 'Shops']]) {
            await their.view(view);
            const item = their.$(`#${view}-view`).locator('tr, [class*="card"], [class*="item"]').filter({ hasText: name }).last();
            await item.waitFor();
            await item.hover();
            offered[view] = (await buttons(item)).filter((b) => change.test(b));
            await their.shot(`read-only-${view}`);
        }
        assert.deepEqual(offered, Object.fromEntries(Object.keys(offered).map((v) => [v, []])));
        await their.view('accounts');
        await their.$('#accounts-view').getByText('Joint').first().click();
        await their.settle();
        assert.deepEqual((await buttons(their.$('.view.active, #account-details-view'))).filter((b) => /^(edit account|reconcile|add transaction|import)/i.test(b)), []);
        await their.shot('read-only-account');
    });
});

app.feature('leave a shared category out of my own reports', ['reports.mute'], async ({ api, data, as, inBrowserAs, shot }) => {
    const theirs = as('partner');
    const spent = async (who) => (await who.get('/api/reports/summary')).totals.totalExpenses;
    assert.equal(await spent(theirs), 40);
    await inBrowserAs('partner', async (their) => {
        await their.open('categories');
        const item = their.$('.category-item', { hasText: 'Food' }).first();
        await item.hover();
        await item.locator('.category-mute-btn').click();
        await their.settle();
        await their.shot('muted');
    });
    assert.deepEqual((await theirs.get('/api/categories/report-mutes')).map(Number), [data.food.id]);
    assert.equal(await spent(theirs), 0);
    assert.equal(await spent(api), 47, 'the owner\'s reports stay whole');
    await theirs.put(`/api/categories/${data.food.id}/report-mute`, { muted: false });
    assert.equal(await spent(theirs), 40);
});

app.feature('reports can leave out accounts somebody shared', ['reports.filters', 'dashboard.tile-settings'], async ({ as, inBrowserAs }) => {
    const theirs = as('partner');
    await theirs.put('/api/settings', { default_currency: 'GBP' });
    const own = await theirs.post('/api/accounts', { name: 'Mine', type: 'checking', currency: 'GBP', openingBalance: 50, balance: 50 });
    await theirs.post('/api/transactions', { accountId: own.id, date: dates.today(), amount: 3, type: 'debit', description: 'Bus' });
    await inBrowserAs('partner', async (their) => {
        await their.open('reports');
        const generate = async () => { await their.click('#generate-report-btn'); return their.$('#reports-view').innerText(); };
        assert.match(await generate(), /£43\.00/);
        await their.$('#report-exclude-shared').check();
        const alone = await generate();
        assert.match(alone, /£3\.00/);
        assert.doesNotMatch(alone, /£43\.00|Joint/);
    });
});

app.feature('leave, invite again and take it all back', ['sharing.invite'], async ({ api, data, as, view, click, confirm, inBrowserAs }) => {
    const theirs = as('partner');
    await inBrowserAs('partner', async (their) => {
        await their.open('sharing');
        await their.click('.btn-leave-share');
        await their.confirm(false);
        assert.equal(await their.$('.btn-leave-share').count(), 1, 'not yet');
        await their.click('.btn-leave-share');
        await their.confirm();
        assert.equal(await their.$('.btn-leave-share').count(), 0);
    });
    assert.ok(!(await theirs.get('/api/accounts')).some((a) => a.name === 'Joint'));
    const old = await idOf('partner');
    if (old) await api.del(`/api/shares/${old}`);

    await shareAll(api, theirs, data, 'read');
    assert.ok((await theirs.get('/api/accounts')).some((a) => a.name === 'Joint'));
    await view('dashboard');
    await view('sharing');
    await click('.btn-revoke-share');
    await confirm();
    assert.equal(await idOf('partner'), undefined);
    for (const [path, name] of [['accounts', 'Joint'], ['bills', 'Rent'], ['savings-goals', 'Trip'], ['projects', 'Feast'], ['recurring-income', 'Wage']]) {
        assert.ok(!JSON.stringify(await theirs.get(`/api/${path}`)).includes(name), path);
    }
});
