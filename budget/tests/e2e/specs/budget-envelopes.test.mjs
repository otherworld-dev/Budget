import { assert, browserTests, dates } from '../lib/app.mjs';
import { php } from '../lib/server.mjs';

const app = browserTests('budget-envelopes', {
    seed: async (api) => {
        const account = await api.post('/api/accounts', { name: 'Everyday', type: 'checking', currency: 'GBP', balance: 5000 });
        const joint = await api.post('/api/accounts', { name: 'Joint', type: 'checking', currency: 'GBP', balance: 0 });
        const ids = {};
        const add = async (name, extra = {}) => { ids[name] = (await api.post('/api/categories', { name, type: 'expense', ...extra })).id; };
        await add('Food');
        await add('Groceries', { parentId: ids.Food });
        await add('Fun');
        await add('Hobbies');
        const spend = (date, amount, name, accountId = account.id) =>
            api.post('/api/transactions', { accountId, date, amount, type: 'debit', description: 'Something', categoryId: ids[name] });
        await spend(dates.inMonth(-2, 10), 250, 'Groceries');
        await spend(dates.inMonth(-1, 10), 400, 'Groceries');
        await spend(dates.today(), 15, 'Groceries');
        await spend(dates.today(), 5, 'Food', joint.id);
        await spend(dates.inMonth(-2, 10), 30, 'Fun');
        return { account, joint, ids };
    },
});

const row = (name) => app.page.locator('#budget-tree .budget-category-row').filter({ has: app.page.locator(`.category-label:text-is("${name}")`) });
const cell = async (name, part) => (await row(name).locator(`.budget-${part}`).innerText()).replace(/\s+/g, ' ').trim().replace('−', '-');
const goTo = async (n) => { await app.page.selectOption('#budget-month', dates.month(n)); await app.settle(); };
const left = async (...names) => Promise.all(names.map((n) => cell(n, 'remaining')));

app.feature('an envelope starts in the month it is switched on', ['budget.rollover'], async ({ api, data, confirm, toast }) => {
    await api.put(`/api/categories/${data.ids.Hobbies}`, { budgetAmount: 60 });
    await app.open('budget');
    await row('Hobbies').locator('.budget-rollover-toggle').click();
    await toast('Envelope budgeting enabled');
    assert.equal(await row('Hobbies').locator('.budget-carried-hint').count(), 0, 'nothing from before it');
    assert.equal(await cell('Hobbies', 'remaining'), '£60.00');
    await goTo(1);
    assert.equal(await cell('Hobbies', 'carried-hint'), '+£60.00*');
    assert.match(await row('Hobbies').locator('.budget-carried-hint').getAttribute('title'), /£60\.00 \+ £60\.00 carried = £120\.00 available.*projected/);
    assert.equal(await cell('Hobbies', 'remaining'), '£120.00');
    await goTo(-1);
    assert.equal(await cell('Hobbies', 'remaining'), '£60.00');
    await goTo(0);
    await row('Hobbies').locator('.budget-rollover-toggle').click();
    assert.match(await confirm(false), /Turn off envelope budgeting\? Hobbies has £60\.00 left/);
    assert.equal(await row('Hobbies').locator('.budget-rollover-toggle').getAttribute('aria-pressed'), 'true');
    await row('Hobbies').locator('.budget-rollover-toggle').click();
    await confirm();
    await toast('Envelope budgeting disabled');
    await goTo(1);
    assert.equal(await cell('Hobbies', 'remaining'), '£60.00');
    // Only a monthly budget can carry over
    await row('Hobbies').locator('.budget-period-select').selectOption('weekly');
    await toast('Budget updated');
    assert.equal(await row('Hobbies').locator('.budget-rollover-toggle').count(), 0);
    await api.put(`/api/categories/${data.ids.Hobbies}`, { budgetAmount: 0 });
});

app.feature('what is left or overspent goes to the next month', ['budget.rollover'], async ({ api, data, text, shot }) => {
    const { ids } = data;
    await api.put(`/api/categories/${ids.Food}`, { budgetAmount: 300, budgetRollover: true });
    await api.put(`/api/categories/${ids.Fun}`, { budgetAmount: 100, budgetRollover: true });
    // As if switched on two months ago
    await php(`\\OC::$server->get(\\OCP\\IDBConnection::class)->executeStatement(
        'UPDATE *PREFIX*budget_categories SET rollover_start = ? WHERE id IN (${ids.Food}, ${ids.Fun})', ['${dates.month(-2)}']);`);
    await app.open('budget');
    // Food, with what is under it: 300 − 250 = 50, then 300 + 50 − 400 = −50, now 300 − 50 − 20
    assert.equal(await cell('Food', 'carried-hint'), '-£50.00');
    assert.equal(await cell('Food', 'remaining'), '£230.00');
    // Fun: 100 − 30, + 100, + 100
    assert.equal(await cell('Fun', 'carried-hint'), '+£170.00');
    assert.equal(await cell('Fun', 'remaining'), '£270.00');
    assert.equal(await text('#budget-ready-to-assign-hint'), 'Over-assigned: £0.00 in, £400.00 budgeted', 'what was carried is not given out again');
    await shot('carried');
    await goTo(-2);
    assert.deepEqual(await left('Food', 'Fun'), ['£50.00', '£70.00']);
    await goTo(-1);
    assert.equal(await cell('Food', 'carried-hint'), '+£50.00');
    assert.deepEqual(await left('Food', 'Fun'), ['-£50.00', '£170.00']);
    await goTo(1);
    assert.deepEqual(await left('Food', 'Fun'), ['£530.00', '£370.00']);
    // A change in the past goes through to today
    const late = await api.post('/api/transactions', { accountId: data.account.id, date: dates.inMonth(-2, 11), amount: 25.5, type: 'debit', description: 'Late', categoryId: ids.Fun });
    await app.open('budget');
    assert.equal(await cell('Fun', 'remaining'), '£244.50');
    await api.del(`/api/transactions/${late.id}`);
});

app.feature('move money between envelopes and back', ['budget.moves'], async ({ page, $, click, text, confirm, toast, api, shot }) => {
    await app.open('budget');
    await row('Fun').locator('.budget-move-money').click();
    await $('#envelope-move-modal').waitFor();
    assert.equal(await text('#envelope-move-from-available'), '£270.00 available');
    await page.fill('#envelope-move-amount', '0');
    await click('#envelope-move-form button[type="submit"]');
    await toast('Enter an amount above zero');
    await page.fill('#envelope-move-amount', '300');
    assert.match(await text('#envelope-move-warning'), /more than Fun has available/);
    await page.fill('#envelope-move-amount', '40.25');
    assert.ok(!await $('#envelope-move-warning').isVisible());
    assert.equal((await text('#envelope-move-from-available')), '£270.00 available, £229.75 after the move');
    assert.equal((await text('#envelope-move-to-available')), '£230.00 available, £270.25 after the move');
    await page.fill('#envelope-move-note', 'For the party');
    await shot('move');
    await click('#envelope-move-form button[type="submit"]');
    await toast('£40.25 moved from Fun to Food');
    assert.deepEqual(await left('Food', 'Fun'), ['£270.25', '£229.75']);
    await goTo(-1);
    assert.deepEqual(await left('Food', 'Fun'), ['-£50.00', '£170.00'], 'months before it stay');
    await goTo(1);
    assert.deepEqual(await left('Food', 'Fun'), ['£570.25', '£329.75'], 'months after it follow');
    assert.equal(Number((await api.get(`/api/accounts/${app.data.account.id}`)).balance), 4305, 'no money leaves an account');

    await app.open('budget');
    const list = $('#envelope-moves-section');
    if (!await $('#envelope-moves-list').isVisible()) await list.locator('summary').click();
    assert.match(await text('#envelope-moves-list tr'), /Fun.*Food.*£40\.25.*For the party/);
    await click('.budget-move-delete');
    assert.match(await confirm(), /£40\.25 goes back to Fun/);
    await toast('Envelope transfer deleted');
    assert.deepEqual(await left('Food', 'Fun'), ['£230.00', '£270.00']);
    assert.ok(!await list.isVisible(), 'and the list is gone with its last one');
});

app.feature('combined budgets', ['budget.combined'], async ({ page, $, click, text, confirm, toast, shot }) => {
    const { ids } = app.data;
    const line = (name) => $('#combined-budgets-list tr', { hasText: name });
    const figures = async (name) => (await line(name).locator('td').allInnerTexts()).slice(1, 5).map((s) => s.replace(/\s+/g, ' ').trim().replace('−', '-'));
    await app.open('budget');
    const totals = await text('#budget-total-budgeted');
    if (!await $('#combined-budget-add').isVisible()) await click('#combined-budgets-section summary');
    assert.ok(await $('#combined-budgets-empty').isVisible());
    await click('#combined-budget-add');
    await page.fill('#combined-budget-name', 'Going out');
    await page.fill('#combined-budget-amount', '80');
    await click('#combined-budget-form button[type="submit"]');
    assert.ok(await $('#combined-budget-modal').isVisible(), 'nothing to add up without a category');
    await page.check(`#combined-budget-categories input[value="${ids.Food}"]`);
    const child = $(`#combined-budget-categories input[value="${ids.Groceries}"]`);
    assert.ok(await child.isChecked() && await child.isDisabled(), 'a category brings what is under it');
    await page.check(`#combined-budget-categories input[value="${ids.Fun}"]`);
    await click('#combined-budget-form button[type="submit"]');
    await line('Going out').waitFor();
    assert.deepEqual(await figures('Going out'), ['£80.00', 'Monthly', '£20.00', '£60.00']);
    assert.match(await line('Going out').innerText(), /25%/);
    assert.equal(await text('#budget-total-budgeted'), totals, 'it adds nothing to the totals');
    await shot('combined');

    await goTo(-1);
    assert.deepEqual(await figures('Going out'), ['£80.00', 'Monthly', '£400.00', '-£320.00']);
    await goTo(0);
    await line('Going out').locator('.combined-budget-edit').click();
    assert.equal(await $('#combined-budget-name').inputValue(), 'Going out');
    await page.fill('#combined-budget-name', 'Treats');
    await page.fill('#combined-budget-amount', '10');
    await page.selectOption('#combined-budget-period', 'weekly');
    await page.check('#combined-budget-some-accounts');
    await $('#combined-budget-accounts label', { hasText: 'Joint' }).locator('input').check();
    await click('#combined-budget-form button[type="submit"]');
    await line('Treats').waitFor();
    // 10 × 52 ÷ 12, and only the £5 from the joint account
    assert.deepEqual(await figures('Treats'), ['£10.00 £43.33 a month', 'Weekly', '£5.00', '£38.33']);
    await app.open('budget');
    assert.match(await line('Treats').innerText(), /Joint/);
    await line('Treats').locator('.combined-budget-delete').click();
    await confirm(false);
    assert.equal(await line('Treats').count(), 1);
    await line('Treats').locator('.combined-budget-delete').click();
    await confirm();
    await toast(/deleted/i);
    assert.equal(await line('Treats').count(), 0);
});
