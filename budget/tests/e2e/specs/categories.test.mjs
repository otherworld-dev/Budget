import { assert, browserTests, dates } from '../lib/app.mjs';

const app = browserTests('categories', {
    others: ['fresh'],
    seed: async (api) => {
        const account = await api.post('/api/accounts', { name: 'Everyday', type: 'checking', currency: 'GBP', balance: 1000 });
        const other = await api.post('/api/accounts', { name: 'Card', type: 'checking', currency: 'GBP' });
        const ids = {};
        const add = async (name, extra = {}) => { ids[name] = (await api.post('/api/categories', { name, type: 'expense', color: '#3b82f6', ...extra })).id; };
        await add('Alpha');
        await add('Bravo');
        await add('Charlie');
        await add('Food');
        await add('Groceries', { parentId: ids.Food });
        await add('Wages', { type: 'income' });
        const tx = (date, amount, type, description, categoryId, accountId = account.id) =>
            api.post('/api/transactions', { accountId, date, amount, type, description, categoryId });
        await tx(dates.today(), 12.5, 'debit', 'Corner shop', ids.Food);
        await tx(dates.today(), 37.5, 'debit', 'Big shop', ids.Groceries);
        await tx(dates.today(), 5, 'credit', 'Returned milk', ids.Groceries);
        await tx(dates.inMonth(-1, 15), 20, 'debit', 'Last month shop', ids.Groceries, other.id);
        await tx(dates.inMonth(-2, 15), 30, 'debit', 'Older shop', ids.Groceries);
        const split = await tx(dates.today(), 60, 'debit', 'Supermarket and more', null);
        await api.post(`/api/transactions/${split.id}/splits`, { splits: [
            { categoryId: ids.Groceries, amount: 45, description: 'food' }, { categoryId: ids.Alpha, amount: 15, description: 'bulbs' }] });
        return { account, other, ids };
    },
});

const row = (name) => app.page.locator('#categories-tree .category-item').filter({ has: app.page.locator(`.category-name:text-is("${name}")`) });
const save = () => app.click('#category-form button[type="submit"]');
const saved = async (name) => (await app.api.get('/api/categories')).find((c) => c.name === name);
const rgb = (hex) => `rgb(${[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(', ')})`;
const topOrder = async (type = 'expense') => (await app.api.get('/api/categories/tree')).filter((c) => c.type === type).map((c) => c.name);
const shown = () => app.page.locator('#categories-tree > .category-node > .category-item .category-name').allInnerTexts();

app.feature('add a category with an icon and a colour, and one under it', ['categories.create'], async ({ page, $, view, click, toast, api, shot }) => {
    await view('categories');
    await click('#add-category-btn');
    await save();
    assert.ok(await $('#category-modal').isVisible(), 'a form without a name stays open');
    await page.fill('#category-name', '   ');
    await save();
    await toast('Category name is required');

    await page.fill('#category-name', 'Garden');
    await page.fill('#category-color', '#118833');
    await click('#category-icon-picker [data-icon="icon-paw"]');
    assert.equal(await $('#category-icon-picker [aria-checked="true"]').getAttribute('data-icon'), 'icon-paw');
    await shot('form');
    await $('#category-form button[type="submit"]').dblclick();
    await toast('Category created successfully');
    await app.settle();
    assert.equal((await api.get('/api/categories')).filter((c) => c.name === 'Garden').length, 1, 'a double click adds one');
    assert.equal(await row('Garden').locator('.category-icon').evaluate((e) => getComputedStyle(e).backgroundColor), rgb('#118833'));

    await click('#add-category-btn');
    assert.equal(await $('#category-type').inputValue(), 'expense', 'follows the tab');
    await page.fill('#category-name', 'Seeds & <b>bulbs</b>');
    await page.selectOption('#category-parent', { label: await $('#category-parent option', { hasText: 'Garden' }).innerText() });
    await save();
    await toast('Category created successfully');
    await app.open('categories');
    await click('#expand-all-btn');
    const garden = await saved('Garden');
    const seeds = await saved('Seeds & <b>bulbs</b>');
    assert.ok(seeds, 'the name is kept as typed');
    assert.equal(garden.icon, 'icon-paw');
    assert.equal(garden.color, '#118833');
    assert.equal(seeds.parentId, garden.id);
    const child = row('Garden').locator('xpath=..').locator('.category-children .category-name');
    assert.deepEqual(await child.allInnerTexts(), ['Seeds & <b>bulbs</b>']);
    await child.click();
    await app.settle();
    assert.equal(await app.text('#category-display-path'), 'Garden');
    await shot('tree');

    // The same name at the same level is refused, the same name elsewhere is not
    app.expectHttp(400, '/api/categories');
    await click('#add-category-btn');
    await page.fill('#category-name', 'Garden');
    await save();
    await toast('already exists');
    await click('#category-modal .cancel-btn');
});

app.feature('the income tab adds income categories and has no expense parents', ['categories.create'], async ({ page, $, view, click, toast }) => {
    await view('categories');
    await click('.categories-tabs [data-tab="income"]');
    assert.deepEqual(await shown(), ['Wages']);
    await click('#add-category-btn');
    assert.equal(await $('#category-type').inputValue(), 'income');
    assert.deepEqual((await $('#category-parent option').allInnerTexts()).map((s) => s.trim()), ['None (Top Level)', 'Wages']);
    await page.selectOption('#category-type', 'expense');
    const parents = (await $('#category-parent option').allInnerTexts()).join();
    assert.ok(parents.includes('Food') && !parents.includes('Wages'), 'the parents follow the type');
    await page.selectOption('#category-type', 'income');
    await page.fill('#category-name', 'Bonus');
    await save();
    await toast('Category created successfully');
    assert.equal((await saved('Bonus')).type, 'income');
    assert.deepEqual((await shown()).sort(), ['Bonus', 'Wages']);
    await click('.categories-tabs [data-tab="expense"]');
});

app.feature('edit a category', ['categories.edit'], async ({ page, $, view, click, toast }) => {
    await view('categories');
    await row('Bravo').click();
    await app.settle();
    await click('#edit-category-btn');
    assert.equal(await $('#category-name').inputValue(), 'Bravo');
    assert.ok(!(await $('#category-parent option').allInnerTexts()).some((s) => s.includes('Bravo')), 'not its own parent');
    await page.fill('#category-name', 'Beta');
    await page.fill('#category-color', '#aa2211');
    await click('#category-icon-picker [data-icon="icon-home"]');
    await $('#category-icon-picker [data-icon="icon-home"]').press('ArrowRight');
    const next = await $('#category-icon-picker [aria-checked="true"]').getAttribute('data-icon');
    assert.notEqual(next, 'icon-home', 'the arrow keys move the choice');
    await save();
    await toast('Category updated successfully');
    const beta = await saved('Beta');
    assert.equal(beta.id, app.data.ids.Bravo);
    assert.equal(beta.color, '#aa2211');
    assert.equal(beta.icon, next);
    assert.equal(await app.text('#category-display-name'), 'Beta');
    await click('#edit-category-btn');
    await page.fill('#category-name', 'Never saved');
    await click('#category-modal .cancel-btn');
    assert.ok(await saved('Beta'), 'cancel changes nothing');
    await click('#edit-category-btn');
    await page.fill('#category-name', 'Bravo');
    await save();
    await toast('Category updated successfully');
    assert.equal(await row('Bravo').count(), 1);
});

app.feature('give several categories new colours', ['categories.edit'], async ({ $, view, click, toast, confirm, api }) => {
    await view('categories');
    const names = ['Alpha', 'Charlie', 'Food'];
    const kept = (await saved('Garden'))?.color;
    for (const name of names) await row(name).locator('.category-checkbox').check();
    assert.match(await app.text('#category-bulk-count'), /^3 selected/);
    await $('#category-bulk-recolor-btn').click();
    assert.match(await confirm(), /Give 3 categories new colors/);
    await toast('3 categories recolored');
    const all = await api.get('/api/categories');
    const colours = names.map((n) => all.find((c) => c.name === n).color);
    assert.equal(new Set(colours).size, 3, `all different: ${colours}`);
    assert.ok(!colours.includes('#3b82f6'), 'and none is one that an unticked category has');
    assert.equal(all.find((c) => c.name === 'Garden')?.color, kept);
    assert.equal(await row('Alpha').locator('.category-icon').evaluate((e) => getComputedStyle(e).backgroundColor), rgb(colours[0]));
    await click('#category-clear-selection-btn');
    assert.ok(!await $('#category-bulk-toolbar').isVisible());
});

app.feature('expand, collapse and search the tree', ['categories.details'], async ({ page, click, view }) => {
    await view('categories');
    await click('#expand-all-btn');
    assert.ok(await row('Groceries').isVisible());
    await click('#collapse-all-btn');
    assert.ok(!await row('Groceries').isVisible());
    await row('Food').locator('.category-toggle').click();
    assert.ok(await row('Groceries').isVisible());
    await page.fill('#categories-search', 'grocer');
    assert.ok(!await row('Alpha').isVisible(), 'others go');
    assert.ok(await row('Groceries').isVisible());
    await page.fill('#categories-search', '');
    assert.ok(await row('Alpha').isVisible());
});

app.feature('search finds a subcategory while its parent is collapsed', ['categories.details'], async ({ page, click, view }) => {
    await view('categories');
    await click('#collapse-all-btn');
    await page.fill('#categories-search', 'grocer');
    assert.ok(await row('Groceries').isVisible());
    await page.fill('#categories-search', '');
});

app.feature('reorder by dragging', ['categories.reorder'], async ({ click, toast, view }) => {
    await view('categories');
    await click('#collapse-all-btn');
    const drag = async (from, to, y) => {
        const box = await row(to).boundingBox();
        await row(from).dragTo(row(to), { targetPosition: { x: 150, y: box.height * y } });
        await app.settle();
    };
    const only = async () => (await topOrder()).filter((n) => ['Alpha', 'Bravo', 'Charlie'].includes(n));
    await drag('Charlie', 'Alpha', 0.1);
    await toast('Category reordered successfully');
    assert.deepEqual(await only(), ['Charlie', 'Alpha', 'Bravo']);
    await drag('Charlie', 'Bravo', 0.9);
    await toast('Category reordered successfully');
    assert.deepEqual(await only(), ['Alpha', 'Bravo', 'Charlie']);
    await drag('Charlie', 'Bravo', 0.5);
    await toast('Category reordered successfully');
    assert.equal((await saved('Charlie')).parentId, app.data.ids.Bravo, 'dropped on it: under it');
    await click('#expand-all-btn');
    // Into its own subcategory is no move at all
    await drag('Bravo', 'Charlie', 0.5);
    assert.equal((await saved('Bravo')).parentId, null);
    await drag('Charlie', 'Bravo', 0.1);
    await toast('Category reordered successfully');
    assert.equal((await saved('Charlie')).parentId, null, 'back to the top level');
    assert.deepEqual(await only(), ['Alpha', 'Charlie', 'Bravo']);
});

app.feature('reorder by keyboard', ['categories.reorder'], async ({ page, toast, api, view, click }) => {
    // From a known order
    await api.post(`/api/categories/${app.data.ids.Charlie}/reorder`, { targetId: app.data.ids.Bravo, position: 'below' });
    await view('dashboard');
    await app.open('categories');
    const press = async (name, key) => { await row(name).focus(); await page.keyboard.press(key); await toast('Category reordered successfully'); await app.settle(); };
    const only = async () => (await topOrder()).filter((n) => ['Alpha', 'Bravo', 'Charlie'].includes(n));
    await press('Bravo', 'Alt+ArrowUp');
    assert.deepEqual(await only(), ['Bravo', 'Alpha', 'Charlie']);
    await press('Bravo', 'Alt+ArrowDown');
    assert.deepEqual(await only(), ['Alpha', 'Bravo', 'Charlie']);
    await press('Charlie', 'Alt+ArrowRight');
    assert.equal((await saved('Charlie')).parentId, app.data.ids.Bravo);
    await click('#expand-all-btn');
    await press('Charlie', 'Alt+ArrowLeft');
    assert.equal((await saved('Charlie')).parentId, null);
    assert.deepEqual(await only(), ['Alpha', 'Bravo', 'Charlie'], 'just below its old parent');
    // Nowhere to go
    const first = (await shown())[0];
    const before = await topOrder();
    await row(first).focus();
    await page.keyboard.press('Alt+ArrowUp');
    await app.settle();
    assert.deepEqual(await topOrder(), before);
});

app.feature('the chart can be narrowed to an account and a period', ['categories.details'], async ({ page, $, click }) => {
    await app.open('categories');
    await click('#expand-all-btn');
    await row('Groceries').click();
    await app.settle();
    assert.ok(await $('#category-chart-account').isVisible(), 'the account box shows');
    assert.ok(await $('#category-chart-period').isVisible(), 'the period box shows');
    const answer = async (selector, value) => {
        const [response] = await Promise.all([page.waitForResponse((r) => r.url().includes('/details?')), page.selectOption(selector, value)]);
        await app.settle();
        return response;
    };
    const card = await (await answer('#category-chart-account', { label: 'Card' })).json();
    assert.deepEqual(card.monthlySpending.map((m) => [m.month, m.total]), [[dates.month(-1), 20]]);
    await answer('#category-chart-account', '');
    const short = await answer('#category-chart-period', '3');
    assert.equal(new URL(short.url()).searchParams.get('startDate'), dates.inMonth(-3));
});

app.feature('category details add up', ['categories.details'], async ({ page, $, text, shot }) => {
    await app.open('categories');
    await row('Food').click();
    await app.settle();
    // 12.50 + 37.50 - 5 + 20 + 30 + 45 of the split
    assert.equal(await text('#category-total-spent-value'), '£140.00');
    assert.equal(await text('#total-transactions-count'), '6');
    assert.equal(await text('#category-this-month'), '£90.00', '12.50 + 37.50 - 5 + 45');
    assert.match(await text('#category-trend'), /Increasing/, '90 against 25 a month before');
    assert.equal(await $('#category-total-label').textContent(), 'Total Spent');
    const recent = (await $('#category-recent-transactions .transaction-item').allInnerTexts()).map((s) => s.replace(/\s+/g, ' '));
    assert.equal(recent.length, 5, 'the five newest');
    const split = recent.find((s) => s.includes('Supermarket and more'));
    assert.match(split, /Split part of £60\.00.*-£45\.00/);
    assert.match(recent.find((s) => s.includes('Returned milk')), /\+£5\.00/);
    assert.ok(!recent.some((s) => s.includes('Older shop')));
    await shot('details');

    await app.click('.categories-tabs [data-tab="income"]');
    await row('Wages').click();
    await app.settle();
    assert.equal(await $('#category-total-label').textContent(), 'Total Income');
    assert.match(await text('#category-recent-transactions'), /No transactions in this category yet/);
    await app.click('.categories-tabs [data-tab="expense"]');
});

app.feature('view all transactions opens the category filtered', ['categories.details'], async ({ page, $, click }) => {
    await app.open('categories');
    await click('#expand-all-btn');
    await row('Groceries').click();
    await app.settle();
    await click('#view-all-transactions-btn');
    await page.waitForSelector('#transactions-view.active');
    await app.settle();
    const list = await $('#transactions-table tbody').innerText();
    for (const name of ['Big shop', 'Returned milk', 'Last month shop', 'Older shop', 'Supermarket and more']) assert.ok(list.includes(name), name);
    assert.ok(!list.includes('Corner shop'), 'the parent has its own');
});

app.feature('the default categories', ['categories.defaults'], async () => {
    await app.inBrowserAs('fresh', async ({ page, $, click, toast }) => {
        const fresh = app.as('fresh');
        await app.open('categories');
        assert.match(await app.text('#empty-categories'), /No categories yet/);
        await click('#create-default-categories-btn');
        await toast('Default categories created successfully');
        const expected = ['Housing', 'Food', 'Transportation', 'Entertainment', 'Healthcare', 'Shopping', 'Savings', 'Subscriptions', 'Personal'];
        assert.deepEqual((await $('#categories-tree > .category-node > .category-item .category-name').allInnerTexts()).sort(), [...expected].sort());
        await click('#expand-all-btn');
        assert.equal(await $('#categories-tree .category-children .category-item').count(), 30);
        assert.equal(await $('#empty-categories').isVisible(), false);
        await click('.categories-tabs [data-tab="income"]');
        await click('#expand-all-btn');
        assert.deepEqual((await $('#categories-tree .category-name').allInnerTexts()).sort(), ['Freelance', 'Income', 'Investment', 'Other Income', 'Salary']);
        const rules = await fresh.get('/api/import-rules');
        assert.deepEqual(rules.map((r) => r.name).sort(), ['Gas Stations', 'Grocery Stores', 'Online Shopping', 'Restaurants', 'Utilities']);
        // Asked for again, nothing doubles
        const before = (await fresh.get('/api/categories')).length;
        await fresh.post('/api/setup/initialize');
        assert.equal((await fresh.get('/api/categories')).length, before);
        await page.locator('#categories-search').fill('');
    });
});
