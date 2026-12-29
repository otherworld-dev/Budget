import { assert, browserTests, dates } from '../lib/app.mjs';
import { php, runJob } from '../lib/server.mjs';

const app = browserTests('transactions', {
    seed: async (api) => {
        const accounts = {};
        for (const [name, balance] of [['Day', 1000], ['Side', 50], ['Many', 0]]) {
            accounts[name] = (await api.post('/api/accounts', { name, type: 'checking', balance, currency: 'GBP' })).id;
        }
        const cats = {};
        for (const [name, type] of [['Food', 'expense'], ['Travel', 'expense'], ['Wages', 'income']]) {
            cats[name] = (await api.post('/api/categories', { name, type, color: '#118833' })).id;
        }
        const tags = {};
        for (const name of ['Holiday', 'Work']) tags[name] = (await api.post('/api/tags/global', { name, color: '#0044aa' })).id;
        const ids = {};
        const add = async (description, date, amount, type, extra = {}) => {
            ids[description] = (await api.post('/api/transactions', { accountId: accounts.Side, date, amount, type, description, ...extra })).id;
        };
        // What the filters are tried on: all in Side
        await add('Bread', dates.day(-2), 3.2, 'debit', { categoryId: cats.Food, vendor: 'Bakery', reference: 'REF-77' });
        await add('Train', dates.day(-9), 41, 'debit', { categoryId: cats.Travel, vendor: 'Rail Co', notes: 'window seat' });
        await add('Pay', dates.day(-20), 1200, 'credit', { categoryId: cats.Wages });
        await add('Mystery', dates.day(-20), 12, 'debit');
        await add('Both', dates.day(-30), 60, 'debit');
        await api.post(`/api/transactions/${ids.Both}/splits`, { splits: [{ categoryId: cats.Food, amount: 45 }, { categoryId: cats.Travel, amount: 15 }] });
        await api.put(`/api/transactions/${ids.Train}/tags`, { tagIds: [tags.Holiday] });
        await api.put(`/api/transactions/${ids.Pay}/tags`, { tagIds: [tags.Work] });
        await api.post('/api/transactions/bulk-reconcile', { ids: [ids.Pay, ids.Both], reconciled: true });
        await add('Hotel', dates.day(6), 90, 'debit', { categoryId: cats.Travel });
        await add('Card hold', dates.day(-1), 8, 'debit');
        await api.put(`/api/transactions/${ids['Card hold']}`, { status: 'pending' });
        for (let i = 1; i <= 60; i++) {
            await api.post('/api/transactions', { accountId: accounts.Many, date: dates.day(-100 - i), amount: i, type: 'debit', description: `Row ${String(i).padStart(2, '0')}` });
        }
        return { accounts, cats, tags, ids };
    },
});

const $rows = () => app.page.locator('#transactions-table tr.transaction-row');
const line = (name) => $rows().filter({ has: app.page.locator('.description-column', { hasText: new RegExp(`^\\s*${name}`) }) }).first();
const names = async () => (await app.page.locator('#transactions-table tr.transaction-row .description-column').allInnerTexts()).map((s) => s.trim().split('\n')[0].trim());
const cell = async (name, column) => (await line(name).locator(`.${column}-column`).innerText()).replace(/\s+/g, ' ').trim();
const balance = async (name) => (await app.api.get(`/api/accounts/${app.data.accounts[name]}`)).balance;
const find = async (name) => (await app.api.get(`/api/transactions?limit=500&search=${encodeURIComponent(name)}`)).transactions.find((t) => t.description === name);
const save = () => app.click('#transaction-form [type="submit"]');
const pick = (selector, value) => app.page.locator(selector).selectOption(String(value), { force: true });
const openFilters = async () => { if (!await app.$('#filter-search').isVisible()) await app.click('#toggle-filters-btn'); };
/** Only these filters on; the rows that come back. */
const filter = async (set) => {
    await openFilters();
    await app.click('#clear-filters-btn');
    for (const [id, value] of Object.entries(set)) {
        const kind = await app.$(`#filter-${id}`).evaluate((e) => (e.tagName === 'SELECT' ? 'select' : /date|created/.test(e.id) ? 'date' : 'text'));
        if (kind === 'select') await pick(`#filter-${id}`, value);
        else if (kind === 'date') await app.setDate(`#filter-${id}`, value);
        else {
            await app.page.fill(`#filter-${id}`, String(value));
            await app.page.waitForTimeout(350); // it filters a moment after typing
        }
    }
    await app.click('#apply-filters-btn');
    return (await names()).sort();
};

app.feature('add money out and money in', ['transactions.create'], async ({ page, $, open, click, toast, data, shot }) => {
    await open('transactions');
    await click('#add-transaction-btn');
    await save();
    assert.ok(await $('#transaction-modal').isVisible(), 'an empty form is not saved');
    await click('#transaction-type-toggle [data-value="debit"]');
    await page.fill('#transaction-amount', '1,50');
    await pick('#transaction-account', data.accounts.Day);
    await app.setDate('#transaction-date', dates.today());
    await page.fill('#transaction-description', 'Coffee <b>large</b>');
    await page.fill('#transaction-vendor', 'Cafe & Co');
    await pick('#transaction-category', data.cats.Food);
    await shot('form');
    await $('#transaction-form [type="submit"]').dblclick();
    await toast('Transaction created');
    await app.settle();
    assert.equal(await balance('Day'), 998.5);
    const coffee = (await app.api.get('/api/transactions?search=Coffee')).transactions;
    assert.equal(coffee.length, 1, 'a double click adds one');
    assert.deepEqual([coffee[0].description, coffee[0].vendor, coffee[0].categoryName, coffee[0].type, coffee[0].amount], ['Coffee <b>large</b>', 'Cafe & Co', 'Food', 'debit', 1.5]);

    await click('#add-transaction-btn');
    await click('#transaction-type-toggle [data-value="credit"]');
    await page.fill('#transaction-amount', '20');
    await pick('#transaction-account', data.accounts.Day);
    await page.fill('#transaction-description', 'Refund');
    await save();
    await toast('Transaction created');
    assert.equal(await balance('Day'), 1018.5);
    await open('transactions');
    assert.equal(await cell('Refund', 'amount'), '+£20.00');
    assert.equal(await cell('Coffee', 'amount'), '-£1.50');
    assert.equal(await cell('Coffee', 'vendor'), 'Cafe & Co');
});

app.feature('change a transaction in its form', ['transactions.edit'], async ({ page, $, open, toast, api, data, click }) => {
    await api.post('/api/transactions', { accountId: data.accounts.Day, date: dates.day(-3), amount: 10, type: 'debit', description: 'Wrong', notes: 'old' });
    const day = await balance('Day');
    const side = await balance('Side');
    await open('transactions');
    await line('Wrong').locator('.transaction-edit-btn').click();
    await app.settle();
    assert.equal(await $('#transaction-amount').inputValue(), '10');
    await page.fill('#transaction-amount', '');
    await save();
    assert.ok(await $('#transaction-modal').isVisible(), 'an amount is needed');
    await page.fill('#transaction-amount', '25.75');
    await page.fill('#transaction-description', 'Right');
    await click('#transaction-type-toggle [data-value="credit"]');
    await pick('#transaction-account', data.accounts.Side);
    await app.setDate('#transaction-date', dates.day(-4));
    await save();
    await toast('Transaction updated');
    const tx = await find('Right');
    assert.deepEqual([tx.amount, tx.type, tx.date, tx.accountId, tx.notes], [25.75, 'credit', dates.day(-4), data.accounts.Side, 'old']);
    assert.equal(await balance('Day'), Number((day + 10).toFixed(2)), 'it leaves the first account');
    assert.equal(await balance('Side'), Number((side + 25.75).toFixed(2)), 'and counts in the other');
    await api.del(`/api/transactions/${tx.id}`);
});

app.feature('change a transaction in the row', ['transactions.edit'], async ({ page, open, toast, api, data }) => {
    const { id } = await api.post('/api/transactions', { accountId: data.accounts.Day, date: dates.today(), amount: 5, type: 'debit', description: 'In row' });
    const day = await balance('Day');
    await open('transactions');
    const edit = async (name, field, value) => {
        await line(name).locator(`.editable-cell[data-field="${field}"]`).click();
        const input = page.locator('.inline-edit-input, .inline-edit-select, .category-autocomplete-input').first();
        if (await input.evaluate((e) => e.tagName) === 'SELECT') await input.selectOption(String(value));
        else await input.fill(String(value));
        await input.press('Enter');
        await toast('Transaction updated');
        await app.settle();
    };
    await edit('In row', 'description', 'By hand');
    assert.equal(await cell('By hand', 'amount'), '-£5.00');
    await edit('By hand', 'vendor', 'Someone');
    await edit('By hand', 'amount', '-7.50');
    assert.equal(await cell('By hand', 'amount'), '-£7.50');
    assert.equal(await balance('Day'), Number((day - 2.5).toFixed(2)));
    const now = await api.get(`/api/transactions/${id}`);
    assert.deepEqual([now.description, now.vendor, now.amount, now.type], ['By hand', 'Someone', 7.5, 'debit']);

    // Escape leaves it alone
    await line('By hand').locator('.editable-cell[data-field="description"]').click();
    await page.fill('.inline-edit-input', 'Nope');
    await page.press('.inline-edit-input', 'Escape');
    assert.equal(await cell('By hand', 'description'), 'By hand');
    // The category by typing
    await line('By hand').locator('.editable-cell[data-field="categoryId"]').click();
    await page.fill('.category-autocomplete-input', 'Trav');
    await page.locator('.category-autocomplete-item, .category-autocomplete-dropdown > *', { hasText: 'Travel' }).first().click();
    await toast('Transaction updated');
    assert.equal(await cell('By hand', 'category'), 'Travel');
    await api.del(`/api/transactions/${id}`);
});

app.feature('the total and the balances follow an amount changed in the row', ['transactions.edit'], async ({ page, open, toast, api, text }) => {
    const { id: account } = await api.post('/api/accounts', { name: 'Follow', type: 'cash', balance: 100, currency: 'GBP' });
    for (const [description, ago] of [['First', 2], ['Second', 1]]) await api.post('/api/transactions', { accountId: account, date: dates.day(-ago), amount: 10, type: 'debit', description });
    await open('transactions');
    await filter({ account });
    assert.deepEqual([await cell('First', 'balance'), await cell('Second', 'balance')], ['£90.00', '£80.00']);
    assert.match(await text('#transactions-total'), /-£20\.00/);
    await line('First').locator('.editable-cell[data-field="amount"]').click();
    await page.fill('.inline-edit-input', '-30');
    await page.press('.inline-edit-input', 'Enter');
    await toast('Transaction updated');
    await app.settle();
    try {
        assert.deepEqual([await cell('First', 'balance'), await cell('Second', 'balance'), (await text('#transactions-total')).match(/-?£[\d.,]+/)[0]], ['£70.00', '£60.00', '-£40.00']);
    } finally {
        await api.del(`/api/accounts/${account}?deleteTransactions=true`).catch(() => {});
    }
});

app.feature('delete one, and put its money back', ['transactions.delete'], async ({ open, confirm, toast, $, api, data }) => {
    await api.post('/api/transactions', { accountId: data.accounts.Day, date: dates.today(), amount: 14.99, type: 'debit', description: 'Mistake' });
    const day = await balance('Day');
    await open('transactions');
    const remove = async () => { await line('Mistake').locator('.more-actions-btn').click(); await $('.action-menu-fixed .transaction-delete-btn').click(); };
    await remove();
    await confirm(false);
    assert.equal(await line('Mistake').count(), 1);
    await remove();
    await confirm();
    await toast('Transaction deleted');
    await app.settle();
    assert.equal(await line('Mistake').count(), 0);
    assert.equal(await balance('Day'), Number((day + 14.99).toFixed(2)));
});

app.feature('duplicate a transaction', ['transactions.duplicate'], async ({ page, open, $, toast, data, api }) => {
    const { id } = await api.post('/api/transactions', { accountId: data.accounts.Day, date: dates.day(-40), amount: 33.33, type: 'debit', description: 'Gym', vendor: 'Fit', categoryId: data.cats.Travel, notes: 'monthly' });
    const day = await balance('Day');
    await open('transactions');
    await line('Gym').locator('.more-actions-btn').click();
    await $('.action-menu-fixed .transaction-duplicate-btn').click();
    await app.settle();
    assert.equal(await $('#transaction-amount').inputValue(), '33.33');
    assert.equal(await $('#transaction-vendor').inputValue(), 'Fit');
    assert.equal(await $('#transaction-date').inputValue(), dates.day(-40));
    await page.fill('#transaction-description', 'Gym again');
    await save();
    await toast('Transaction created');
    await app.settle();
    const copy = await find('Gym again');
    assert.notEqual(copy.id, id);
    assert.deepEqual([copy.amount, copy.categoryId, copy.notes, copy.accountId], [33.33, data.cats.Travel, 'monthly', data.accounts.Day]);
    assert.equal(await balance('Day'), Number((day - 33.33).toFixed(2)));
    assert.equal((await api.get(`/api/transactions/${id}`)).description, 'Gym', 'the first one is as it was');
});

app.feature('a duplicate has the tags and the reference too', ['transactions.duplicate'], async ({ page, open, $, toast, data, api }) => {
    const { id } = await api.post('/api/transactions', { accountId: data.accounts.Day, date: dates.day(-41), amount: 3, type: 'debit', description: 'Tagged', reference: 'INV-9' });
    await api.put(`/api/transactions/${id}/tags`, { tagIds: [data.tags.Work] });
    await open('transactions');
    await line('Tagged').locator('.more-actions-btn').click();
    await $('.action-menu-fixed .transaction-duplicate-btn').click();
    await app.settle();
    await page.fill('#transaction-description', 'Copy of it');
    await save();
    await toast('Transaction created');
    await app.settle();
    assert.deepEqual([await cell('Copy of it', 'tags'), (await find('Copy of it')).reference], ['Work', 'INV-9']);
});

app.feature('scheduled, pending and cleared', ['transactions.status'], async ({ page, $, open, click, toast, api, data }) => {
    const day = await balance('Day');
    await open('transactions');
    await click('#add-transaction-btn');
    await click('#transaction-type-toggle [data-value="debit"]');
    await page.fill('#transaction-amount', '70');
    await pick('#transaction-account', data.accounts.Day);
    await app.setDate('#transaction-date', dates.day(12));
    await page.fill('#transaction-description', 'Later on');
    await save();
    await toast('Transaction created');
    await app.settle();
    const { id, status } = await find('Later on');
    assert.equal(status, 'scheduled');
    assert.equal(await line('Later on').locator('.scheduled-badge').count(), 1);
    assert.equal(await balance('Day'), day, 'money that has not moved yet is not in the balance');
    assert.equal(await line('Card hold').locator('.pending-badge').count(), 1);

    // Its day comes
    await php(`\\OC::$server->get(\\OCP\\IDBConnection::class)->executeStatement("UPDATE oc_budget_transactions SET date = '${dates.day(-1)}' WHERE id = ${id}");`);
    await runJob('ScheduledTransactionJob');
    assert.equal((await find('Later on')).status, 'cleared');
    assert.equal(await balance('Day'), day - 70);
    await open('transactions');
    assert.equal(await line('Later on').locator('.scheduled-badge').count(), 0);

    assert.equal((await api.put(`/api/transactions/${id}`, { status: 'lost' }, { raw: true })).status, 400);
    await api.del(`/api/transactions/${id}`);
});

app.feature('a transaction moved to a day to come waits for it', ['transactions.status', 'transactions.edit'], async ({ open, toast, api, data }) => {
    const { id } = await api.post('/api/transactions', { accountId: data.accounts.Day, date: dates.today(), amount: 6, type: 'debit', description: 'Postponed' });
    const day = await balance('Day');
    await open('transactions');
    await line('Postponed').locator('.transaction-edit-btn').click();
    await app.settle();
    await app.setDate('#transaction-date', dates.day(30));
    await save();
    await toast('Transaction updated');
    const now = { status: (await find('Postponed')).status, balance: await balance('Day') };
    await api.del(`/api/transactions/${id}`);
    assert.deepEqual(now, { status: 'scheduled', balance: day + 6 });
});

app.feature('every filter gives exactly its rows', ['transactions.filters'], async ({ open, click, shot, text, data, page }) => {
    await open('transactions');
    const side = data.accounts.Side;
    const all = ['Both', 'Bread', 'Card hold', 'Hotel', 'Mystery', 'Pay', 'Train'];
    assert.deepEqual(await filter({ account: side }), all);
    await shot('filters');
    const cases = [
        [{ category: data.cats.Food }, ['Both', 'Bread']],
        [{ category: 'uncategorized' }, ['Card hold', 'Mystery']],
        [{ type: 'credit' }, ['Pay']],
        [{ type: 'debit' }, all.filter((n) => n !== 'Pay')],
        [{ type: 'split' }, ['Both']],
        [{ status: 'scheduled' }, ['Hotel']],
        [{ status: 'pending' }, ['Card hold']],
        [{ status: 'cleared' }, ['Both', 'Bread', 'Mystery', 'Pay', 'Train']],
        [{ reconciled: 'yes' }, ['Both', 'Pay']],
        [{ reconciled: 'no' }, ['Bread', 'Card hold', 'Hotel', 'Mystery', 'Train']],
        [{ 'date-from': dates.day(-9), 'date-to': dates.day(-2) }, ['Bread', 'Train']],
        [{ 'date-to': dates.day(-20) }, ['Both', 'Mystery', 'Pay']],
        [{ 'amount-min': '12', 'amount-max': '60' }, ['Both', 'Mystery', 'Train']],
        [{ search: 'rail' }, ['Train']],
        [{ search: 'REF-77' }, ['Bread']],
        [{ search: 'window' }, ['Train']],
        [{ search: 'pay', type: 'debit' }, []],
        [{ 'created-from': dates.day(1) }, []],
        [{ 'created-from': dates.day(-1), 'created-to': dates.day(1) }, all],
    ];
    const wrong = [];
    for (const [set, expected] of cases) {
        const got = await filter({ account: side, ...set });
        if (JSON.stringify(got) !== JSON.stringify(expected)) wrong.push({ set, got, expected });
    }
    assert.deepEqual(wrong, []);

    // Tags, and clearing the lot
    await filter({ account: side });
    await click('#filter-tags');
    await page.locator('#filter-tags input').first().fill('Holi');
    await page.locator('#filter-tags .tags-autocomplete-item', { hasText: 'Holiday' }).click();
    await app.settle();
    assert.deepEqual(await names(), ['Train']);
    await click('#clear-filters-btn');
    assert.ok((await names()).length > 20);
    assert.ok(await text('#transactions-count'));
});

app.feature('typing and pressing Apply straight away filters by what was typed', ['transactions.filters'], async ({ open, $, page }) => {
    await open('transactions');
    await openFilters();
    await page.fill('#filter-search', 'window');
    await page.locator('#apply-filters-btn').click();
    await page.waitForTimeout(400);
    await app.settle();
    assert.equal(await $('#filter-search').inputValue(), 'window');
    assert.deepEqual(await names(), ['Train']);
});

app.feature('filters are saved by name, used again and deleted', ['transactions.filters'], async ({ open, $, page, data, api, toast, confirm, click, shot }) => {
    const stored = async () => JSON.parse((await api.get('/api/settings')).transaction_saved_filters || '[]').map((f) => f.name);
    const saveAs = async (name) => {
        await click('#save-filters-btn');
        const box = page.locator('.budget-dialog-panel input');
        await box.fill(name);
        await box.press('Enter');
    };
    const options = async () => (await $('#saved-filters-select option').allInnerTexts()).slice(1);
    const use = async (name) => { await page.selectOption('#saved-filters-select', name); await app.settle(); };
    await open('transactions');
    await openFilters();
    await click('#clear-filters-btn');
    assert.ok(!await $('#saved-filters-select').isVisible(), 'none yet');
    await click('#save-filters-btn');
    await toast('Set at least one filter first');

    await filter({ account: String(data.accounts.Side), category: String(data.cats.Travel) });
    const travel = await names();
    await saveAs('Travel & trips');
    await toast('Filters saved');
    assert.equal(await $('#saved-filters-select').inputValue(), 'Travel & trips');
    await click('#clear-filters-btn');
    assert.equal(await $('#saved-filters-select').inputValue(), '', 'the list shows something else now');
    await click('#filter-tags');
    await page.locator('#filter-tags input').first().fill('Holi');
    await page.locator('#filter-tags .tags-autocomplete-item', { hasText: 'Holiday' }).click();
    await page.fill('#filter-amount-min', '10');
    await saveAs('Holiday');
    await toast('Filters saved');
    assert.deepEqual(await options(), ['Holiday', 'Travel & trips']);
    await shot('saved-filters');

    // Still there after a reload, and they fill in the panel
    await page.reload();
    await open('transactions');
    await openFilters();
    await use('Travel & trips');
    assert.deepEqual(await names(), travel);
    assert.deepEqual([await $('#filter-account').inputValue(), await $('#filter-category').inputValue()], [String(data.accounts.Side), String(data.cats.Travel)]);
    await use('Holiday');
    assert.deepEqual(await names(), ['Train']);
    assert.equal(await $('#filter-amount-min').inputValue(), '10');
    assert.equal(await $('#filter-account').inputValue(), '', 'nothing left from the one before');

    // The same name replaces it, after asking
    await filter({ search: 'rail' });
    await saveAs('holiday');
    assert.match(await confirm(), /Replace the saved filter "Holiday"\?/);
    await toast('Filters saved');
    assert.deepEqual(await stored(), ['holiday', 'Travel & trips']);

    await click('#delete-saved-filter-btn');
    await confirm();
    await toast('Saved filter deleted');
    assert.deepEqual(await stored(), ['Travel & trips']);

    // One for a category deleted since says so instead of listing everything
    const { id } = await api.post('/api/categories', { name: 'Brief', type: 'expense', color: '#118833' });
    await api.put('/api/settings', { transaction_saved_filters: JSON.stringify([{ name: 'Brief', filters: { category: String(id) } }]) });
    await api.del(`/api/categories/${id}`);
    await page.reload();
    await open('transactions');
    await openFilters();
    await filter({ search: 'rail' });
    await use('Brief');
    await toast('no longer exists');
    assert.deepEqual(await names(), ['Train']);
    await click('#delete-saved-filter-btn');
    await confirm();
    await toast('Saved filter deleted');
    assert.deepEqual(await stored(), []);
    await click('#clear-filters-btn');
});

app.feature('pages, page size and sorting', ['transactions.paging'], async ({ open, click, text, page, data }) => {
    await open('transactions');
    await filter({ account: data.accounts.Many });
    assert.equal((await names()).length, 25);
    assert.match(await text('#page-info'), /1 of 3/);
    assert.match(await text('#transactions-count'), /60/);
    assert.match(await text('#transactions-total'), /-£325\.00/, 'the total of the page: 1 to 25');
    assert.equal((await names())[0], 'Row 01');
    await click('#next-page-btn');
    assert.equal((await names())[0], 'Row 26');
    await click('#next-page-btn-bottom');
    assert.deepEqual([(await names())[0], (await names()).length], ['Row 51', 10]);
    await click('#prev-page-btn');
    assert.equal((await names())[0], 'Row 26');
    await click('#prev-page-btn');

    await click('#transactions-table th[data-sort="amount"]');
    const one = await names();
    await click('#transactions-table th[data-sort="amount"]');
    const two = await names();
    assert.deepEqual([one[0], two[0]].sort(), ['Row 01', 'Row 60'], 'over all pages, both ways');
    await page.selectOption('#rows-per-page', '100');
    await app.settle();
    assert.equal((await names()).length, 60);
    assert.match(await text('#page-info'), /1 of 1/);
    await click('#transactions-table th[data-sort="description"]');
    const byName = await names();
    assert.deepEqual(byName, [...byName].sort(byName[0] === 'Row 01' ? undefined : (a, b) => b.localeCompare(a)));
});

app.feature('choose the columns, and find them again', ['transactions.columns'], async ({ open, click, $, page, shot, data }) => {
    await open('transactions');
    await click('#column-config-btn');
    for (const column of ['vendor', 'tags']) await $(`#col-toggle-${column}`).uncheck();
    await app.settle();
    const seen = async (column) => page.locator(`#transactions-table th.${column}-column`).isVisible();
    assert.deepEqual([await seen('vendor'), await seen('tags'), await seen('category')], [false, false, true]);
    await open('transactions');
    assert.deepEqual([await seen('vendor'), await seen('tags'), await seen('category')], [false, false, true]);
    assert.equal(await line('Bread').locator('.vendor-column').isVisible(), false);
    await click('#column-config-btn');
    for (const column of ['vendor', 'tags']) await $(`#col-toggle-${column}`).check();
    await app.settle();
    // The balance column needs one account to be a balance of
    await page.keyboard.press('Escape');
    await filter({ account: data.accounts.Side });
    assert.ok(await seen('balance'));
    // 50 + 1200 - 60 - 12 - 41 - 3.20
    assert.equal(await cell('Bread', 'balance'), '£1,133.80');
    await shot('columns');
});

app.feature('set tags on a transaction and take them off', ['transactions.tags'], async ({ open, $, api, data, toast }) => {
    await open('transactions');
    await line('Bread').locator('.transaction-edit-btn').click();
    await app.settle();
    const holiday = $('#transaction-tags-container label', { hasText: 'Holiday' });
    await holiday.click();
    await save();
    await toast('Transaction updated');
    await app.settle();
    assert.match(await cell('Bread', 'tags'), /Holiday/);
    const saved = async () => JSON.stringify(await api.get(`/api/transactions/${data.ids.Bread}/tags`));
    assert.match(await saved(), /Holiday/);
    await line('Bread').locator('.transaction-edit-btn').click();
    await app.settle();
    assert.ok(await holiday.locator('input').isChecked());
    await holiday.click();
    await save();
    await toast('Transaction updated');
    await app.settle();
    assert.doesNotMatch(await saved(), /Holiday/);
    assert.doesNotMatch(await cell('Bread', 'tags'), /Holiday/);
    // ...and all at once
    await api.put(`/api/transactions/${data.ids.Bread}/tags`, { tagIds: Object.values(data.tags) });
    assert.match(await saved(), /Work/);
    await api.del(`/api/transactions/${data.ids.Bread}/tags`);
    assert.doesNotMatch(await saved(), /Work|Holiday/);
});

app.feature('export what the filters show as a CSV', ['transactions.export'], async ({ open, click, download, data }) => {
    await open('transactions');
    await filter({ account: data.accounts.Side });
    await click('#transactions-view .header-menu-toggle');
    const { name, body } = await download('#transactions-export-btn');
    assert.match(name, /\.csv$/);
    const lines = body.toString('utf8').replace(/^\uFEFF/, '').trim().split(/\r?\n/).map((l) => l.match(/("([^"]|"")*"|[^,]*)(,|$)/g).map((c) => c.replace(/,$/, '').replace(/^"|"$/g, '')).slice(0, 13));
    assert.deepEqual(lines[0], ['Date', 'Description', 'Vendor', 'Category', 'Account', 'Type', 'Amount', 'Currency', 'Reference', 'Notes', 'Status', 'Split of', 'Receipts']);
    const by = Object.fromEntries(lines.slice(1).map((l) => [l[1], l]));
    assert.deepEqual(Object.keys(by).sort(), ['Both', 'Bread', 'Card hold', 'Hotel', 'Mystery', 'Pay', 'Train']);
    assert.deepEqual(by.Bread, [dates.day(-2), 'Bread', 'Bakery', 'Food', 'Side', 'Expense', '-3.20', 'GBP', 'REF-77', '', 'cleared', '', '']);
    assert.deepEqual(by.Pay.slice(3, 8), ['Wages', 'Side', 'Income', '1200.00', 'GBP']);
    assert.deepEqual(by.Both.slice(3, 7), ['Food / Travel', 'Side', 'Expense', '-60.00']);
    assert.equal(by.Hotel[10], 'scheduled');

    // Under a category, a split counts for its part
    await filter({ account: data.accounts.Side, category: data.cats.Food });
    await click('#transactions-view .header-menu-toggle');
    const food = (await download('#transactions-export-btn')).body.toString('utf8');
    assert.match(food, /Both.*-45\.00.*-60\.00/);
    assert.doesNotMatch(food, /Train/);
});

app.feature('work through the list with the keyboard', ['transactions.keyboard'], async ({ open, page, $ }) => {
    await open('transactions');
    await page.locator('#transactions-view h2').first().click();
    const press = async (key) => { await page.keyboard.press(key); await app.settle(); };
    const at = () => page.locator('#transactions-table tr.kbd-cursor').getAttribute('data-transaction-id');
    const order = await $rows().evaluateAll((rows) => rows.map((r) => r.dataset.transactionId));
    await press('j');
    await press('j');
    assert.equal(await at(), order[1]);
    await press('k');
    assert.equal(await at(), order[0]);
    await press('x');
    assert.ok(await $rows().first().locator('.transaction-checkbox').isChecked());
    await press('x');
    await press('e');
    assert.ok(await $('#transaction-modal').isVisible());
    await press('Escape');
    assert.equal(await $('#transaction-modal').isVisible(), false);
    await press('/');
    assert.equal(await page.evaluate(() => /search/i.test(document.activeElement.id)), true);
    await page.keyboard.type('gj');
    assert.ok(await $('#transactions-view').isVisible(), 'typing in a box is only typing');
    await page.evaluate(() => document.activeElement.blur());
    await press('?');
    assert.match(await page.locator('body').innerText(), /Focus search/);
    await press('Escape');
    await press('g');
    await press('a');
    assert.ok(await $('#accounts-view').isVisible());
});
