import { assert, browserTests, dates } from '../lib/app.mjs';
import { board, seedDashboard } from './dashboard-help.mjs';

// What the figures come from is written in dashboard-help.mjs
const app = browserTests('dashlayout', { seed: seedDashboard });
const { tile, says, order, locked, unlock, lock, add, press, set, reload } = board(app);
const width = async (key) => Math.round((await tile(key).boundingBox()).width);

app.feature('unlock, move, hide and lock the tiles at the top', ['dashboard.layout'], async ({ page, settle, shot }) => {
    assert.equal(await locked(), true, 'locked until asked');
    assert.equal(await page.locator('.widget-tile-controls:visible').count(), 0);
    await unlock();
    assert.deepEqual((await order('hero')).slice(0, 3), ['netWorth', 'income', 'expenses']);
    await press('netWorth', '.tile-move-btn[data-direction="1"]');
    await press('expenses', '.tile-move-btn[data-direction="-1"]');
    await press('expenses', '.tile-move-btn[data-direction="-1"]');
    await press('savings', '.widget-remove-btn');
    await tile('income').dragTo(tile('assets'));
    await settle();
    await shot('unlocked');
    await lock();
    const now = await order('hero');
    assert.deepEqual(now.slice(0, 2), ['expenses', 'netWorth']);
    assert.ok(now.indexOf('income') > now.indexOf('pension'), 'dragged further along');
    assert.ok(!now.includes('savings'));
    await reload();
    assert.deepEqual(await order('hero'), now, 'kept after a reload');
    assert.equal(await locked(), true);
    await unlock();
    await add('savings');
    assert.match(await says('savings'), /£1,450\.00/);
});

app.feature('resize, move and hide the tiles below', ['dashboard.layout'], async () => {
    await unlock();
    const small = await width('accounts');
    await press('accounts', '.size-btn[data-size="m"]');
    await app.page.waitForFunction(([was]) => document.querySelector('#accounts-card').getBoundingClientRect().width > was * 1.7, [small]);
    const [, second] = await order('widget');
    await press(second, '.tile-move-btn[data-direction="-1"]');
    await press('savingsGoals', '.widget-remove-btn');
    await lock();
    await reload();
    assert.ok(await width('accounts') > small * 1.7, 'the size is kept');
    assert.equal((await order('widget'))[0], second, 'the place is kept');
    assert.ok(!(await order('widget')).includes('savingsGoals'));
    await unlock();
    await add('savingsGoals');
    assert.match(await says('savingsGoals'), /Trip/);
});

app.feature('a second tile of the same kind has its own settings', ['dashboard.layout', 'dashboard.tile-settings'], async ({ page, data, click }) => {
    await unlock();
    await click('#add-tiles-btn');
    await page.locator('.add-another-btn[data-widget-type="recentTransactions"]').click();
    await app.settle();
    const [key] = (await order('widget')).filter((k) => k.startsWith('recentTransactions__'));
    assert.match(await says(key), /New pay/);
    await set(key, { accountId: String(data.pocket.id) });
    assert.doesNotMatch(await says(key), /New pay/);
    assert.match(await says('recentTransactions'), /New pay/, 'the first is left as it was');
    await reload();
    assert.match(await says(key), /Pocket/);
    assert.doesNotMatch(await says(key), /New pay/);
    await unlock();
    await press(key, '.widget-remove-btn');
    await reload();
    assert.equal(await tile(key).count(), 0);
});

app.feature('choose how many columns there are', ['dashboard.layout'], async ({ page, settle }) => {
    await unlock();
    await add('savingsGoals');
    const three = await width('savingsGoals');
    await page.locator('#dashboard-columns-picker .columns-btn[data-cols="4"]').click();
    await page.waitForFunction((was) => document.querySelector('#savings-goals-card').getBoundingClientRect().width < was * 0.85, three);
    await reload();
    assert.ok(await width('savingsGoals') < three * 0.85, 'kept');
    await unlock();
    await page.locator('#dashboard-columns-picker .columns-btn[data-cols="3"]').click();
    await settle();
});

app.feature('the quick add tile is ready as soon as it is added', ['dashboard.quick-add'], async ({ page, data }) => {
    await unlock();
    await add('quickAdd');
    assert.equal(await page.inputValue('#quick-add-date'), dates.today());
    assert.equal(await page.locator(`#quick-add-account option[value="${data.current.id}"]`).count(), 1);
});

app.feature('add money from the quick add tile', ['dashboard.quick-add'], async ({ page, api, data, click, settle, setDate }) => {
    await unlock();
    await add('quickAdd');
    await lock();
    await reload();
    const before = (await api.get('/api/transactions?limit=200')).total;
    const says2 = async () => (await page.locator('#quick-add-message').innerText()).trim();
    const fill = async (type, amount, description, category) => {
        await page.selectOption('#quick-add-account', String(data.pocket.id));
        await page.selectOption('#quick-add-type', type);
        await page.fill('#quick-add-amount', amount);
        await page.fill('#quick-add-description', description);
        if (category) await page.selectOption('#quick-add-category', String(category.id));
    };
    assert.equal(await page.inputValue('#quick-add-date'), dates.today());
    await fill('debit', '0', 'Nothing');
    await click('#quick-add-form [type="submit"]');
    assert.match(await says2(), /valid amount/);
    await click('#quick-add-reset');
    assert.equal(await page.inputValue('#quick-add-description'), '');
    assert.equal(await page.inputValue('#quick-add-date'), dates.today());

    await fill('debit', '12.50', 'Lunch & tip', data.food);
    await click('#quick-add-form [type="submit"]');
    assert.match(await says('expenses'), /£562\.50/, 'the tiles follow');
    await fill('credit', '7', 'Found');
    await setDate('#quick-add-date', dates.inMonth(-1, 1));
    await click('#quick-add-form [type="submit"]');
    await settle();
    const { transactions, total } = await api.get(`/api/transactions?accountId=${data.pocket.id}&limit=20`);
    assert.deepEqual(transactions.map((t) => [t.date, t.type, Number(t.amount), t.description, t.categoryId]), [
        [dates.today(), 'debit', 12.5, 'Lunch & tip', data.food.id], [dates.inMonth(-1, 1), 'credit', 7, 'Found', null],
    ]);
    assert.equal(total, 2);
    assert.equal((await api.get('/api/transactions?limit=200')).total, before + 2);
    for (const { id } of transactions) await api.del(`/api/transactions/${id}`);
    await reload();
});
