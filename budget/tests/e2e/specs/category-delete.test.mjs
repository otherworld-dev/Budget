import { assert, browserTests, dates } from '../lib/app.mjs';

const app = browserTests('category-delete', {
    others: ['copy'],
    seed: async (api) => {
        const account = await api.post('/api/accounts', { name: 'Everyday', type: 'checking', currency: 'GBP', balance: 1000 });
        const add = async (name, extra = {}) => (await api.post('/api/categories', { name, type: 'expense', ...extra })).id;
        const spend = (amount, description, categoryId) =>
            api.post('/api/transactions', { accountId: account.id, date: dates.today(), amount, type: 'debit', description, categoryId });
        return { account, add, spend };
    },
});

const row = (name) => app.page.locator('#categories-tree .category-item').filter({ has: app.page.locator(`.category-name:text-is("${name}")`) });
const names = async () => (await app.api.get('/api/categories')).map((c) => c.name);
const bin = async (name) => { await row(name).hover(); await row(name).locator('.category-delete-btn').click(); };
const start = async () => { await app.open('categories'); await app.click('#expand-all-btn'); };

app.feature('delete an unused category', ['categories.delete'], async ({ click, confirm, toast }) => {
    await app.data.add('Unused');
    await app.data.add('Unused too');
    await start();
    await bin('Unused');
    assert.match(await confirm(false), /delete "Unused"/);
    assert.ok((await names()).includes('Unused'), 'cancel keeps it');
    await bin('Unused');
    await confirm();
    await toast('Category deleted successfully');
    assert.equal(await row('Unused').count(), 0);
    // And from the details
    await row('Unused too').click();
    await app.settle();
    await click('#delete-category-btn');
    await confirm();
    await toast('Category deleted successfully');
    assert.deepEqual((await names()).filter((n) => n.startsWith('Unused')), []);
});

app.feature('delete a branch and move its transactions to Uncategorized', ['categories.delete'], async ({ api, confirm, toast, $ }) => {
    const { add, spend, account } = app.data;
    const car = await add('Car');
    const fuel = await add('Fuel', { parentId: car });
    const other = await add('Other');
    const tx = await spend(40, 'Full tank', fuel);
    const parts = await spend(30, 'Tank and lunch', null);
    await api.post(`/api/transactions/${parts.id}/splits`, { splits: [{ categoryId: fuel, amount: 20 }, { categoryId: other, amount: 10 }] });
    const bill = await api.post('/api/bills', { name: 'Fuel card', amount: 5, frequency: 'monthly', dueDay: 1, categoryId: fuel, accountId: account.id, createTransaction: false });
    await start();
    await bin('Car');
    await confirm();
    assert.match(await confirm(false), /still has transactions assigned to it. Move them to Uncategorized and delete "Car"/);
    assert.ok((await names()).includes('Fuel'), 'saying no keeps the whole branch');
    assert.equal((await api.get(`/api/transactions/${tx.id}`)).categoryId, fuel);
    await bin('Car');
    await confirm();
    await confirm();
    await toast('Category deleted; its transactions are now Uncategorized');
    assert.deepEqual((await names()).filter((n) => ['Car', 'Fuel'].includes(n)), []);
    assert.equal((await api.get(`/api/transactions/${tx.id}`)).categoryId, null);
    const splits = await api.get(`/api/transactions/${parts.id}/splits`);
    assert.deepEqual((splits.splits || splits).map((p) => [Number(p.amount), p.categoryId]).sort((x, y) => x[0] - y[0]), [[10, other], [20, null]]);
    assert.equal((await api.get(`/api/bills/${bill.id}`)).categoryId, null);
    assert.equal(Number((await api.get(`/api/accounts/${account.id}`)).balance), 930, 'no money moves');
    await app.view('transactions');
    assert.match(await $('#transactions-table tbody tr', { hasText: 'Full tank' }).innerText(), /Uncategorized/);
});

app.feature('delete several, one of them under another', ['categories.delete'], async ({ $, confirm }) => {
    const { add } = app.data;
    const pets = await add('Pets');
    await add('Vet', { parentId: pets });
    await add('Hats');
    await start();
    for (const name of ['Pets', 'Vet', 'Hats']) await row(name).locator('.category-checkbox').check();
    await $('#category-bulk-delete-btn').click();
    assert.match(await confirm(), /delete 3 categories/);
    await $('.budget-toast', { hasText: 'deleted successfully' }).waitFor();
    await app.settle();
    const said = await $('.budget-toast').allInnerTexts();
    assert.ok(!said.some((s) => s.includes('Failed')), `everything went, so nothing failed: ${said}`);
    assert.deepEqual((await names()).filter((n) => ['Pets', 'Vet', 'Hats'].includes(n)), []);
    assert.ok(!await $('#category-bulk-toolbar').isVisible(), 'nothing is left selected');
});

app.feature('delete several, one in use', ['categories.delete'], async ({ $, click, confirm, toast }) => {
    const { add, spend } = app.data;
    const used = await add('In use');
    await add('Not in use');
    await spend(3, 'A thing', used);
    await start();
    await row('In use').locator('.category-checkbox').check();
    await row('Not in use').locator('.category-checkbox').check();
    app.expectHttp(409, `/api/categories/${used}`);
    await $('#category-bulk-delete-btn').click();
    await confirm();
    assert.match(await toast('Failed to delete'), /In use: Cannot delete this category because it has transactions/);
    assert.deepEqual((await names()).filter((n) => n.endsWith('in use') || n === 'In use'), ['In use']);
    assert.match(await app.text('#category-bulk-count'), /^1 selected/);
    await click('#category-clear-selection-btn');
});

app.feature('a category a project uses is not deleted', ['categories.delete'], async ({ api, confirm, toast }) => {
    const id = await app.data.add('Kitchen');
    await app.data.spend(9, 'Paint', id);
    await api.post('/api/projects', { name: 'New kitchen', categoryId: id, totalAmount: 500, startDate: dates.today() });
    await start();
    app.expectHttp(400, `/api/categories/${id}`);
    await bin('Kitchen');
    await confirm();
    assert.match(await toast('used by the project'), /"New kitchen"/);
    assert.ok((await names()).includes('Kitchen'));
});

/** A tree without ids, in order, to compare two users' */
const bare = (nodes) => nodes.map((c) => [c.name, c.type, c.icon, c.color, Number(c.budgetAmount) || 0, c.budgetPeriod || 'monthly',
    !!c.excludedFromReports, !!c.excludedFromBudget, !!c.budgetRollover, bare(c.children || [])]);

app.feature('export the tree and import it into another account', ['categories.exchange'], async ({ api, download }) => {
    const { add } = app.data;
    const home = await add('Home, "sweet" home', { icon: 'icon-home', color: '#112233', budgetAmount: 1250.5 });
    const rent = await add('Rent > flat', { parentId: home, color: '#445566', budgetAmount: 9000 });
    await api.put(`/api/categories/${rent}`, { budgetPeriod: 'yearly' });
    const deep = await add('Élan', { parentId: rent, color: '#778899', excludedFromReports: true });
    await add('Deeper', { parentId: deep, color: '#99aabb', excludedFromBudget: true });
    const box = await add('Envelope', { color: '#010203', budgetAmount: 80 });
    await api.put(`/api/categories/${box}`, { budgetRollover: true });
    await add('Pay', { type: 'income', color: '#0a0b0c' });
    await start();
    const file = await download('#categories-export-btn');
    assert.match(file.name, /^budget-categories-\d{4}-\d\d-\d\d\.json$/);
    const json = JSON.parse(file.body.toString('utf8'));
    assert.ok(!file.body.toString().includes('"id"'), 'no ids in it');
    assert.equal(json.categories.find((c) => c.name === 'Envelope').budgetRollover, true);
    const mine = await api.get('/api/categories/tree');

    await app.inBrowserAs('copy', async ({ page, $, click, text, toast, settle }) => {
        const copy = app.as('copy');
        await copy.post('/api/categories', { name: 'envelope', type: 'expense', color: '#ffffff', budgetAmount: 7 });
        await app.open('categories');
        const choose = async (name, body) => {
            await $('#categories-import-input').setInputFiles({ name, mimeType: 'text/plain', buffer: Buffer.from(body) });
            await settle();
        };
        await choose(file.name, file.body);
        const total = (function count(nodes) { return nodes.reduce((n, c) => n + 1 + count(c.children || []), 0); })(mine);
        assert.equal(await text('#category-import-summary'), `${total - 1} new categories will be created. 1 already exist and will be left unchanged.`);
        assert.match(await text('#category-import-tree .category-import-node:has-text("Envelope")'), /Exists/);
        await click('#category-import-cancel-btn');
        assert.equal((await copy.get('/api/categories')).length, 1, 'only looked at so far');
        await choose(file.name, file.body);
        await click('#category-import-confirm-btn');
        await toast(`Imported ${total - 1} categories`);
        const own = bare(await copy.get('/api/categories/tree'));
        const kept = own.find((c) => c[0] === 'envelope');
        assert.deepEqual([kept[3], kept[4]], ['#ffffff', 7], 'what was there is left as it is');
        const without = (tree) => tree.filter((c) => c[0].toLowerCase() !== 'envelope').sort((x, y) => x[0].localeCompare(y[0]));
        assert.deepEqual(without(own), without(bare(mine)));
        await app.click('#expand-all-btn');
        assert.equal(await $('#categories-tree .category-name:text-is("Élan")').count(), 1);
        // Once more: nothing to do
        await choose(file.name, file.body);
        assert.ok(await $('#category-import-confirm-btn').isDisabled());
        assert.equal(await text('#category-import-confirm-btn'), 'Nothing to import');
        await click('#category-import-cancel-btn');
    });
});

app.feature('import categories from a CSV, and files that are no use', ['categories.exchange'], async () => {
    await app.inBrowserAs('copy', async ({ $, click, text, toast, settle }) => {
        const copy = app.as('copy');
        await app.open('categories');
        const choose = async (name, body) => {
            await $('#categories-import-input').setInputFiles({ name, mimeType: 'text/plain', buffer: Buffer.from(body) });
            await settle();
        };
        // Semicolons, quotes, a parent that has no row, things that need a warning
        await choose('tree.csv', '\uFEFFpath;Type;Budget Amount;colour;period\r\n"Sport; and play";expense;12.5;#abcdef;weekly\r\nSport; and play > Tennis\r\nMusic > Lessons;;40;red;\r\nSide job;income;;;\r\nMusic > Lessons;;;;');
        assert.match(await text('#category-import-warnings'), /"Music" has no type; imported as an expense category/);
        assert.match(await text('#category-import-warnings'), /colour "red" is not a hex code/);
        await click('#category-import-confirm-btn');
        await toast('Imported');
        const tree = await copy.get('/api/categories/tree');
        const sport = tree.find((c) => c.name === 'Sport; and play');
        assert.deepEqual([sport.type, Number(sport.budgetAmount), sport.budgetPeriod, sport.color], ['expense', 12.5, 'weekly', '#abcdef']);
        assert.deepEqual(tree.find((c) => c.name === 'Music').children.map((c) => [c.name, c.type, Number(c.budgetAmount)]), [['Lessons', 'expense', 40]]);
        assert.equal(tree.find((c) => c.name === 'Side job').type, 'income');

        // Files that are no use
        const before = (await copy.get('/api/categories')).length;
        app.expectHttp(400, '/import/preview');
        await choose('bad.json', '{"categories": [');
        await toast('The file is not valid JSON');
        await choose('empty.csv', '   ');
        await toast('The file is empty');
        assert.ok(!await $('#category-import-modal').isVisible());
        assert.equal((await copy.get('/api/categories')).length, before);
    });
});

app.feature('leave a category out of budgets or out of reports', ['categories.exclude'], async ({ page, $, view, click, toast, api, text }) => {
    const { add, spend } = app.data;
    const gifts = await add('Gifts', { budgetAmount: 100 });
    const cards = await add('Greeting cards', { parentId: gifts, budgetAmount: 10 });
    const refunds = await add('Passed on', { budgetAmount: 50 });
    await spend(7, 'A card', cards);
    await spend(11, 'For a friend', refunds);
    const reported = async () => {
        const answer = await api.get(`/api/reports/spending?startDate=${dates.today()}&endDate=${dates.today()}`);
        return Object.fromEntries((answer.data || answer).map((r) => [r.name, Number(r.total)]));
    };
    const onBudget = async () => { await view('budget'); return (await $('#budget-tree .category-label').allInnerTexts()).filter((n) => ['Gifts', 'Greeting cards', 'Passed on'].includes(n)); };
    assert.deepEqual(await onBudget(), ['Gifts', 'Greeting cards', 'Passed on']);
    const money = async (id) => Number((await text(id)).replace(/[£,]/g, ''));
    const budgeted = await money('#budget-total-budgeted');
    const spent = await money('#budget-total-spent');
    assert.equal((await reported())['Passed on'], 11);

    const tick = async (name, box) => {
        await start();
        await row(name).click();
        await app.settle();
        await click('#edit-category-btn');
        await page.check(box);
        await click('#category-form button[type="submit"]');
        await toast('Category updated successfully');
    };
    await tick('Gifts', '#category-excluded-from-budget');
    await tick('Passed on', '#category-excluded-from-reports');
    assert.deepEqual(await onBudget(), [], 'both leave the Budget page, a subcategory with its parent');
    assert.equal(Math.round((budgeted - await money('#budget-total-budgeted')) * 100), 16000);
    assert.equal(Math.round((spent - await money('#budget-total-spent')) * 100), 1800);
    const now = await reported();
    assert.equal(now['Greeting cards'] ?? now.Gifts, 7, 'out of budgets still reports');
    assert.equal(now['Passed on'], undefined, 'out of reports does not');
    await start();
    await row('Gifts').click();
    await app.settle();
    await click('#edit-category-btn');
    assert.ok(await $('#category-excluded-from-budget').isChecked(), 'the form remembers');
    assert.ok(!await $('#category-excluded-from-reports').isChecked());
    await page.uncheck('#category-excluded-from-budget');
    await click('#category-form button[type="submit"]');
    await toast('Category updated successfully');
    assert.deepEqual(await onBudget(), ['Gifts', 'Greeting cards'], 'and back');
});
