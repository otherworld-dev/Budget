import { assert, browserTests } from '../lib/app.mjs';

const app = browserTests('first-run', { fresh: true });
const step = (id) => app.$(`.onboarding-step[data-step="${id}"]`);
const done = async (id) => (await step(id).getAttribute('class')).includes('done');

app.feature('sample data can be tried and cleared', ['dashboard.first-run'], async ({ $, click, view, api }) => {
    await $('#onboarding-checklist .onboarding-card').waitFor();
    await click('#onboarding-checklist [data-action="sample"]');
    await app.toast(/Sample data added/);
    await $('#sample-data-banner button').waitFor();
    assert.ok((await api.get('/api/accounts')).length > 1);
    for (const name of ['transactions', 'budget', 'bills', 'reports', 'savings-goals']) await view(name);
    assert.ok(await $('#sample-data-banner').isVisible(), 'the banner shows on every page');
    await $('#sample-data-banner button').click();
    await app.confirm(false);
    assert.ok((await api.get('/api/accounts')).length > 1);
    await $('#sample-data-banner button').click();
    assert.match(await app.confirm(), /deletes everything/);
    await app.toast(/cleared/);
    assert.equal((await api.get('/api/accounts')).length, 0);
    assert.equal(await $('#sample-data-banner').isVisible(), false);
    assert.ok(await $('#onboarding-checklist').isVisible());
});

app.feature('each step leads to its page and ticks itself off', ['dashboard.first-run'], async ({ $, click, api }) => {
    await click('.onboarding-step[data-step="currency"] [data-action="currency"]');
    assert.ok(await $('#settings-view.active').count());
    await $('#setting-default-currency').selectOption('GBP');
    await app.settle();
    await app.open('dashboard');
    assert.ok(await done('currency'));

    await click('[data-action="categories"]');
    assert.ok(await done('categories'));

    await click('.onboarding-step[data-step="account"] [data-action="account"]');
    assert.ok(await $('#account-modal').isVisible());
    const account = await api.post('/api/accounts', { name: 'First', type: 'checking', currency: 'GBP', balance: 10 });
    await app.open('dashboard');
    assert.ok(await done('account'));

    await click('.onboarding-step[data-step="transactions"] [data-action="import"]');
    assert.ok(await $('#import-view.active').count());
    await api.post('/api/transactions', { accountId: account.id, date: '2026-01-05', amount: 5, type: 'debit', description: 'x' });
    await app.open('dashboard');
    assert.ok(await done('transactions'));
    await click('.onboarding-step[data-step="budget"] [data-action="budget"]');
    assert.ok(await $('#budget-view.active').count());
});

app.feature('the checklist can be hidden for good', ['dashboard.first-run'], async ({ $, click }) => {
    await app.open('dashboard');
    await click('.onboarding-tiles-toggle');
    assert.ok(await $('.dashboard-card').first().isVisible());
    await click('.onboarding-dismiss');
    await app.open('dashboard');
    assert.equal(await $('#onboarding-checklist').isVisible(), false);
});
