import { assert, browserTests, dates } from '../lib/app.mjs';
import { BASE } from '../lib/server.mjs';

// Calls the server answers that no page of the app makes. Scripts may, so
// they have to keep working all the same.
const app = browserTests('other-calls', {
    others: ['stranger'],
    seed: async (api) => {
        await api.put('/api/settings', { default_currency: 'GBP' });
        const account = await api.post('/api/accounts', { name: 'Current', type: 'checking', currency: 'GBP', balance: 1000 });
        const food = await api.post('/api/categories', { name: 'Odd jobs', type: 'expense' });
        const spend = (description, amount, type = 'debit') => api.post('/api/transactions', { accountId: account.id, date: dates.day(-1), description, amount, type });
        const lunch = await spend('Lunch at Mario', 30);
        const refund = await spend('Refund', 10, 'credit');
        const sam = await api.post('/api/shared/contacts', { name: 'Sam', email: 'sam@example.org' });
        const alex = await api.post('/api/shared/contacts', { name: 'Alex', email: 'alex@example.org' });
        return { account, food, lunch, refund, sam, alex };
    },
});

const status = async (method, path, body) => {
    const send = { GET: () => app.api.get(path, { raw: true }), DELETE: () => app.api.del(path, body, { raw: true }), POST: () => app.api.post(path, body, { raw: true }) };
    return (await send[method]()).status;
};

app.feature('the figures of all accounts, and a search', ['accounts.details', 'transactions.filters'], async ({ api, data }) => {
    const summary = await api.get('/api/accounts/summary');
    assert.equal(Number(summary.totalBalance), 980);
    assert.deepEqual(summary.accounts.map((a) => [a.name, a.balance]), [['Current', 980]]);
    const found = await api.get('/api/transactions/search?query=mario');
    assert.deepEqual(found.map((t) => t.id), [data.lunch.id]);
    assert.deepEqual(await app.as('stranger').get('/api/transactions/search?query=mario'), []);
});

app.feature('reconciling in one call', ['accounts.reconcile'], async ({ api, data }) => {
    const done = await api.post(`/api/accounts/${data.account.id}/reconcile/complete`, { transactionIds: [data.lunch.id] });
    assert.equal(done.reconciledCount, 1);
    assert.equal((await api.get(`/api/transactions/${data.lunch.id}`)).reconciled, true);
    assert.equal((await api.get(`/api/transactions/${data.refund.id}`)).reconciled, false);
    const theirs = await app.as('stranger').post(`/api/accounts/${data.account.id}/reconcile/complete`, { transactionIds: [data.refund.id] }, { raw: true });
    assert.equal(theirs.status, 404);
});

app.feature('rules: try one, preview, and bring old ones up to date', ['rules.run'], async ({ api, data }) => {
    const rule = await api.post('/api/import-rules', { name: 'Mario', pattern: 'mario', field: 'description', matchType: 'contains', categoryId: data.food.id, priority: 5 });
    const hit = await api.post('/api/import-rules/test', { transactionData: { description: 'LUNCH AT MARIO', amount: 5 } });
    assert.deepEqual(hit.map((r) => [r.ruleId, r.categoryId]), [[rule.id, data.food.id]]);
    assert.deepEqual(await api.post('/api/import-rules/test', { transactionData: { description: 'Bus', amount: 5 } }), []);
    const preview = JSON.stringify(await api.post('/api/import-rules/preview', { ruleIds: [rule.id] }));
    assert.ok(preview.includes('Lunch at Mario') && !preview.includes('Refund'), preview);
    assert.equal((await api.get(`/api/transactions/${data.lunch.id}`)).categoryId ?? null, null, 'a preview changes nothing');
    assert.equal((await api.post('/api/import-rules/validate-criteria', { criteria: { version: 2 } })).valid, true);
    const migrated = await api.post(`/api/import-rules/${rule.id}/migrate`);
    assert.equal(migrated.schemaVersion, 2);
    assert.equal((await api.post('/api/import-rules/migrate-all')).count, 0, 'none left');
    assert.equal((await api.post('/api/import-rules/test', { transactionData: { description: 'Mario', amount: 5 } })).length, 1, 'it still matches');
});

app.feature('bills and income of this month, by call', ['bills.filters', 'income.filters'], async ({ api, data }) => {
    const make = (name, due) => api.post('/api/bills', { name, amount: 20, frequency: 'monthly', dueDay: Number(due.slice(8)), startDate: due, accountId: data.account.id, createTransaction: false });
    await api.post('/api/bills', { name: 'Late', amount: 20, frequency: 'one-time', startDate: dates.day(-3), accountId: data.account.id, createTransaction: false });
    await make('Today', dates.day(0));
    const names = (rows) => rows.map((r) => (r.bill || r).name).sort();
    assert.deepEqual(names(await api.get('/api/bills/overdue')), ['Late']);
    assert.ok(names(await api.get('/api/bills/due-this-month')).includes('Today'));
    const month = await api.get(`/api/bills/status?month=${dates.day(0).slice(0, 7)}`);
    assert.deepEqual(month.filter((r) => r.bill.name === 'Today').map((r) => [r.isPaid, r.isOverdue]), [[false, false]]);
    assert.equal(await status('GET', '/api/bills/status?month=2026-13'), 400);

    await api.post('/api/recurring-income', { name: 'Pay', amount: 500, frequency: 'monthly', expectedDay: Number(dates.day(0).slice(8)), nextExpectedDate: dates.day(0), accountId: data.account.id });
    assert.deepEqual(names(await api.get('/api/recurring-income/upcoming?days=10')), ['Pay']);
    assert.deepEqual(names(await api.get('/api/recurring-income/this-month')), ['Pay']);
});

app.feature('the bills calendar answers to its address only', ['bills.calendar-feed'], async ({ api }) => {
    const info = await api.get('/api/calendar-feed');
    const token = JSON.stringify(info).match(/token=([A-Za-z0-9]+)/)[1];
    const good = await api.get(`/feed/bills.ics?token=${token}`, { raw: true });
    assert.equal(good.status, 200);
    assert.match(await good.text(), /BEGIN:VCALENDAR[\s\S]*Today/);
    const anonymous = await fetch(`${BASE}/index.php/apps/budget/feed/bills.ics?token=${token}`);
    assert.equal(anonymous.status, 200, 'a calendar app does not sign in');
});

app.feature('shares and settlements, by call', ['expenses.split', 'expenses.settle'], async ({ api, data }) => {
    const half = await api.post('/api/shared/shares/split', { transactionId: data.lunch.id, contactId: data.sam.id });
    assert.equal(Number(half.amount), 15);
    const share = await api.post('/api/shared/shares', { transactionId: data.lunch.id, contactId: data.alex.id, amount: 5 });
    assert.equal(await status('POST', '/api/shared/shares', { transactionId: data.lunch.id, contactId: data.alex.id, amount: 5 }), 400, 'not twice');
    assert.equal(Number((await api.put(`/api/shared/shares/${share.id}`, { amount: 7.5 })).amount), 7.5);
    assert.equal((await api.post(`/api/shared/shares/${half.id}/settle`)).isSettled, true);
    await api.del(`/api/shared/shares/${share.id}`);
    const paid = await api.post('/api/shared/settlements', { contactId: data.sam.id, amount: 4, date: dates.day(0), currency: 'GBP' });
    assert.deepEqual((await api.get('/api/shared/settlements')).map((s) => s.id), [paid.id]);
    assert.deepEqual(await app.as('stranger').get('/api/shared/settlements'), []);
    await api.del(`/api/shared/settlements/${paid.id}`);
    assert.deepEqual(await api.get('/api/shared/settlements'), []);
});

app.feature('attach a file that is already in Nextcloud', ['transactions.receipts'], async ({ api, data }) => {
    const put = await fetch(`${BASE}/remote.php/dav/files/${api.user}/bill.pdf`, {
        method: 'PUT', body: '%PDF-1.4\n%%EOF\n',
        headers: { Authorization: `Basic ${Buffer.from(`${api.user}:${api.password}`).toString('base64')}` },
    });
    assert.equal(put.status, 201);
    await api.post(`/api/transactions/${data.lunch.id}/attachments`, { path: '/bill.pdf' });
    const kept = await api.get(`/api/transactions/${data.lunch.id}/attachments`);
    assert.match(JSON.stringify(kept), /bill\.pdf/);
    assert.equal(await status('POST', `/api/transactions/${data.lunch.id}/attachments`, { path: '/none.pdf' }), 404);
});

app.feature('one tag set, goal, pension and setting at a time', ['tags.sets', 'goals.manage', 'pensions.manage', 'settings.general'], async ({ api, data }) => {
    const set = await api.post('/api/tag-sets', { categoryId: data.food.id, name: 'Where' });
    await api.post(`/api/tag-sets/${set.id}/tags`, { name: 'Out', color: '#336699' });
    assert.equal((await api.get(`/api/tag-sets/${set.id}`)).name, 'Where');
    assert.deepEqual((await api.get(`/api/tag-sets/${set.id}/tags`)).map((t) => t.name), ['Out']);

    const goal = await api.post('/api/savings-goals', { name: 'Trip', targetAmount: 100, currentAmount: 80, targetDate: dates.day(300) });
    assert.equal((await api.get(`/api/savings-goals/${goal.id}/forecast`)).goalId, goal.id);

    const pension = await api.post('/api/pensions', { name: 'Work', type: 'workplace', currency: 'GBP', currentBalance: 10 });
    assert.equal((await api.get(`/api/pensions/${pension.id}`)).name, 'Work');
    for (const path of [`/api/tag-sets/${set.id}`, `/api/pensions/${pension.id}`, `/api/savings-goals/${goal.id}/forecast`]) {
        assert.equal((await app.as('stranger').get(path, { raw: true })).status, 404, `${path} is private`);
    }

    assert.equal((await api.get('/api/settings/default_currency')).value, 'GBP');
    await api.del('/api/settings/default_currency');
    assert.notEqual((await api.get('/api/settings/default_currency')).value, undefined, 'back to the standard one');
    assert.equal(await status('GET', '/api/settings/no_such_setting'), 404);
});

app.feature('starting the categories over', ['settings.repair'], async ({ api }) => {
    const before = await api.get('/api/setup/status');
    assert.equal(before.initialized, true);
    await api.post('/api/setup/reset-categories');
    const reset = await api.get('/api/setup/status');
    assert.ok(reset.categoriesCount > before.categoriesCount);
    assert.ok(!(await api.get('/api/categories')).some((c) => c.name === 'Odd jobs'));
    assert.equal((await api.post('/api/setup/remove-duplicate-categories')).count, 0);
    assert.equal(typeof await api.get('/api/setup/diagnose'), 'object');
});

app.feature('the Quick Add page can be put on a phone', ['transactions.quick-add'], async ({ api }) => {
    const manifest = await api.get('/quick-add/manifest');
    assert.match(manifest.start_url, /quick-add/);
    assert.ok(manifest.icons.length > 0);
});
