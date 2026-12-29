import { assert, browserTests, dates } from '../lib/app.mjs';

const app = browserTests('transactions-bulk', {
    seed: async (api) => {
        const cats = {};
        for (const [name, type] of [['Food', 'expense'], ['Travel', 'expense']]) cats[name] = (await api.post('/api/categories', { name, type, color: '#118833' })).id;
        const tags = {};
        for (const name of ['Trip', 'Shared', 'Old']) tags[name] = (await api.post('/api/tags/global', { name, color: '#0044aa' })).id;
        return { cats, tags };
    },
});

let made = 0;
/** An account of £500 with these rows of money out, shown alone in the list. */
const list = async (rows, open = true) => {
    const { id } = await app.api.post('/api/accounts', { name: `Pot ${++made}`, type: 'checking', balance: 500, currency: 'GBP' });
    const ids = {};
    let ago = 1;
    for (const [name, amount] of Object.entries(rows)) {
        ids[name] = (await app.api.post('/api/transactions', { accountId: id, date: dates.day(-ago++), amount, type: 'debit', description: name })).id;
    }
    if (open) await show(id);
    return { id, ids, balance: async () => (await app.api.get(`/api/accounts/${id}`)).balance, row: (n) => app.api.get(`/api/transactions/${ids[n]}`) };
};
const show = async (account) => {
    await app.open('transactions');
    await app.click('#toggle-filters-btn');
    await app.page.selectOption('#filter-account', String(account));
    await app.settle();
};
const tick = async (acc, ...names) => { for (const n of names) await app.page.locator(`.transaction-checkbox[data-transaction-id="${acc.ids[n]}"]`).check(); };
const bulk = async (button) => { if (!await app.$(button).isVisible()) await app.click('#bulk-actions-btn'); await app.click(button); };
const shown = () => app.page.locator('#transactions-table tr.transaction-row').count();

app.feature('delete only what is ticked', ['transactions.bulk'], async ({ $, text, confirm, toast, shot }) => {
    const acc = await list({ A: 10, B: 20, C: 30, D: 40 });
    assert.ok(await $('#bulk-actions-btn').isDisabled(), 'nothing ticked, nothing to do');
    await tick(acc, 'A', 'C');
    await app.click('#bulk-actions-btn');
    assert.equal(await text('#selected-count'), '2');
    await shot('toolbar');
    await bulk('#bulk-delete-btn');
    assert.match(await confirm(false), /delete 2 transactions/);
    assert.equal(await acc.balance(), 400);
    await bulk('#bulk-delete-btn');
    await confirm();
    await toast('Successfully deleted 2 transactions');
    await app.settle();
    assert.equal(await acc.balance(), 440);
    assert.equal(await shown(), 2);
    assert.deepEqual([(await acc.row('B')).description, (await acc.row('D')).description], ['B', 'D']);
});

app.feature('after a bulk action nothing is selected any more', ['transactions.bulk'], async ({ $, confirm, toast }) => {
    const acc = await list({ A: 10, B: 20, C: 30 });
    await tick(acc, 'A');
    await bulk('#bulk-delete-btn');
    await confirm();
    await toast('Successfully deleted 1 transaction');
    await app.settle();
    assert.equal((await $('#selected-count').textContent()).trim(), '0');
    assert.ok(await $('#bulk-actions-btn').isDisabled());
});

app.feature('edit fields of the ticked rows and leave the others', ['transactions.bulk'], async ({ page, confirm, toast, data }) => {
    const acc = await list({ A: 10, B: 20, C: 30 });
    await app.api.put(`/api/transactions/${acc.ids.A}`, { notes: 'mine' });
    await show(acc.id);
    await tick(acc, 'A', 'B');
    await bulk('#bulk-edit-btn');
    await app.click('#bulk-edit-submit-btn');
    await toast('Please fill in at least one field to update');
    await page.selectOption('#bulk-edit-category', { label: 'Food' });
    await page.fill('#bulk-edit-vendor', 'Market');
    await page.fill('#bulk-edit-reference', 'R1');
    await app.click('#bulk-edit-submit-btn');
    assert.match(await confirm(), /update 2 transactions/);
    await toast('Successfully updated 2 transactions');
    const of = async (n) => { const t = await acc.row(n); return [t.categoryId ?? null, t.vendor ?? null, t.reference ?? null, t.notes ?? null, t.amount]; };
    assert.deepEqual(await of('A'), [data.cats.Food, 'Market', 'R1', 'mine', 10], 'what was left blank is not wiped');
    assert.deepEqual((await of('B')).slice(0, 3), [data.cats.Food, 'Market', 'R1']);
    assert.deepEqual((await of('C')).slice(0, 3), [null, null, null]);

    // Back to no category
    await app.settle();
    await tick(acc, 'B');
    await bulk('#bulk-edit-btn');
    await page.selectOption('#bulk-edit-category', 'none');
    await app.click('#bulk-edit-submit-btn');
    await confirm();
    await toast('Successfully updated 1 transaction');
    assert.deepEqual([(await of('A'))[0], (await of('B'))[0], (await of('B'))[1]], [data.cats.Food, null, 'Market']);
});

app.feature('mark the ticked rows reconciled, and not', ['transactions.bulk'], async ({ confirm, toast }) => {
    const acc = await list({ A: 10, B: 20, C: 30 });
    const marks = async () => Promise.all(['A', 'B', 'C'].map(async (n) => !!(await acc.row(n)).reconciled));
    await tick(acc, 'A', 'B');
    await bulk('#bulk-reconcile-btn');
    await confirm();
    await toast('Successfully reconciled 2 transactions');
    await app.settle();
    assert.deepEqual(await marks(), [true, true, false]);
    await tick(acc, 'B');
    await bulk('#bulk-unreconcile-btn');
    await confirm();
    await toast('Successfully unreconciled 1 transaction');
    assert.deepEqual(await marks(), [true, false, false]);
    assert.equal(await acc.balance(), 440);
});

app.feature('add and remove tags on the ticked rows', ['transactions.bulk', 'transactions.tags'], async ({ page, toast, data, shot }) => {
    const acc = await list({ A: 10, B: 20, C: 30 }, false);
    for (const n of ['A', 'B', 'C']) await app.api.put(`/api/transactions/${acc.ids[n]}/tags`, { tagIds: [data.tags.Old, data.tags.Shared] });
    await show(acc.id);
    await tick(acc, 'A', 'B');
    await bulk('#bulk-tags-btn');
    await app.click('#bulk-tags-submit-btn');
    await toast('Please select at least one tag');
    await shot('tags');
    await page.locator(`#bulk-tags-add input[value="${data.tags.Trip}"]`).check({ force: true });
    await page.locator(`#bulk-tags-remove input[value="${data.tags.Old}"]`).check({ force: true });
    await app.click('#bulk-tags-submit-btn');
    await toast('Updated tags on 2 transactions');
    await app.settle();
    const cell = async (n) => (await page.locator(`#transactions-table tr[data-transaction-id="${acc.ids[n]}"] .tags-column`).innerText()).split(/\s+/).filter(Boolean).sort();
    assert.deepEqual([await cell('A'), await cell('B'), await cell('C')], [['Shared', 'Trip'], ['Shared', 'Trip'], ['Old', 'Shared']]);
});

app.feature('select every match over all pages', ['transactions.bulk', 'transactions.paging'], async ({ page, $, text, click, confirm, toast }) => {
    const rows = Object.fromEntries(Array.from({ length: 28 }, (_, i) => [`Bad ${i}`, 1]));
    const acc = await list({ ...rows, Good: 100 }, false);
    await show(acc.id);
    await page.fill('#filter-search', 'Bad');
    await page.waitForTimeout(350);
    await app.settle();
    await $('#select-all-transactions').click();
    assert.match(await text('#select-all-matching-text'), /All 25 transactions on this page/);
    await click('#select-all-matching-btn');
    assert.match(await text('#select-all-matching-text'), /All 28 transactions/);
    await bulk('#bulk-delete-btn');
    assert.match(await confirm(), /delete 28 transactions/);
    await toast('Successfully deleted 28 transactions');
    assert.equal(await acc.balance(), 400);
    assert.equal((await acc.row('Good')).amount, 100);
});

app.feature('a bulk action leaves out rows the filter has since hidden', ['transactions.bulk', 'transactions.filters'], async ({ page, text, click }) => {
    const acc = await list({ Keep: 10, Remove: 20 });
    await tick(acc, 'Keep');
    await page.fill('#filter-search', 'Remove');
    await page.waitForTimeout(350);
    await app.settle();
    assert.equal(await shown(), 1);
    await tick(acc, 'Remove');
    await click('#bulk-actions-btn');
    assert.equal(await text('#selected-count'), '1', 'only the row in view');
});

app.feature('categorise several in one call, and refuse a category that is not yours', ['transactions.bulk'], async ({ api, data }) => {
    const acc = await list({ A: 10, B: 20, C: 30 }, false);
    const result = await api.post('/api/transactions/bulk-categorize', { updates: [{ id: acc.ids.A, categoryId: data.cats.Food }, { id: acc.ids.B, categoryId: 999999 }] });
    assert.deepEqual([result.success, result.failed], [1, 1]);
    assert.deepEqual([(await acc.row('A')).categoryId, (await acc.row('B')).categoryId, (await acc.row('C')).categoryId], [data.cats.Food, null, null]);
    const uncategorised = (await api.get('/api/transactions/uncategorized?limit=500')).map((t) => t.id);
    assert.deepEqual([acc.ids.A, acc.ids.B, acc.ids.C].map((i) => uncategorised.includes(i)), [false, true, true]);
});

app.feature('find duplicates and delete the spare one', ['transactions.bulk'], async ({ page, $, click, confirm, toast, api, shot }) => {
    const acc = await list({ Alone: 12 }, false);
    for (const n of [1, 2]) await api.post('/api/transactions', { accountId: acc.id, date: dates.day(-5), amount: 77.7, type: 'debit', description: 'Twice', notes: `n${n}` });
    await show(acc.id);
    await click('#transactions-view .header-menu-toggle');
    await click('#find-duplicates-btn');
    await page.locator('#duplicates-delete-btn').waitFor();
    await shot('duplicates');
    const ticked = () => page.locator('.duplicate-checkbox:checked').count();
    assert.ok(await ticked() >= 1);
    assert.doesNotMatch(await app.text('#duplicates-modal'), /Alone/);
    await click('#duplicates-select-none-btn');
    assert.equal(await ticked(), 0);
    assert.ok(await $('#duplicates-delete-btn').isDisabled());
    await page.locator('.duplicate-checkbox').filter({ visible: true }).last().check();
    await click('#duplicates-delete-btn');
    if (await page.locator('.budget-dialog').count()) await confirm();
    await toast(/[Dd]eleted/);
    await app.settle();
    const left = (await api.get(`/api/transactions?accountId=${acc.id}`)).transactions.map((t) => t.description).sort();
    assert.deepEqual(left, ['Alone', 'Twice']);
    assert.equal(await acc.balance(), 500 - 12 - 77.7);
});
