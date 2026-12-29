import { assert, browserTests, dates } from '../lib/app.mjs';

const app = browserTests('tags', {
    seed: async (api) => {
        const account = await api.post('/api/accounts', { name: 'Everyday', type: 'checking', currency: 'GBP', balance: 100 });
        const food = await api.post('/api/categories', { name: 'Food', type: 'expense' });
        const travel = await api.post('/api/categories', { name: 'Travel', type: 'expense' });
        const buy = (description, categoryId = food.id) =>
            api.post('/api/transactions', { accountId: account.id, date: dates.today(), amount: 5, type: 'debit', description, categoryId });
        return { account, food, travel, buy };
    },
});

const chip = (name) => app.page.locator('.global-tag-chip', { hasText: name });
const rgb = (hex) => `rgb(${[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(', ')})`;
const save = async (form) => app.click(`${form} button[type="submit"]`);
/** The tags of a transaction, by name */
const tagsOf = async (tx) => (await app.api.get(`/api/transactions/${tx.id}/tags`)).map((t) => t.name).sort();
const offered = async (container) => (await app.page.locator(`${container} .tag-option`).allInnerTexts()).map((s) => s.trim());

app.feature('add, edit and delete tags', ['tags.global'], async ({ page, $, click, text, confirm, toast, api, data, shot }) => {
    await app.open('tags');
    assert.equal(await text('#tags-total-count'), '0');
    await click('#add-global-tag-btn');
    await page.fill('#global-tag-name', '   ');
    await save('#global-tag-form');
    await toast('Tag name is required');
    await page.fill('#global-tag-name', 'Holiday');
    await page.fill('#global-tag-color-hex', '#336699');
    assert.equal(await $('#global-tag-color').inputValue(), '#336699', 'the two colour boxes follow each other');
    await $('#global-tag-form button[type="submit"]').dblclick();
    await toast('Tag created');
    await app.settle();
    assert.equal(await chip('Holiday').count(), 1, 'a double click adds one');
    assert.equal(await text('#tags-total-count'), '1');
    assert.equal(await text('#tags-recent'), 'Holiday');

    await click('#add-global-tag-btn');
    await page.fill('#global-tag-name', 'Work & <i>play</i>');
    await save('#global-tag-form');
    await toast('Tag created');
    assert.equal(await chip('Work & <i>play</i>').count(), 1, 'shown as typed');
    await shot('page');

    await chip('Work').locator('.edit-global-tag-btn').click();
    assert.equal(await $('#global-tag-name').inputValue(), 'Work & <i>play</i>');
    await page.fill('#global-tag-name', 'Work');
    await page.fill('#global-tag-color', '#aa5500');
    await save('#global-tag-form');
    await toast('Tag updated');
    await app.open('tags');
    const work = (await api.get('/api/tags/global')).find((t) => t.name === 'Work');
    assert.equal(work.color, '#aa5500');
    const colours = await chip('Work').evaluate((e) => [e, ...e.querySelectorAll('*')].map((x) => getComputedStyle(x).backgroundColor));
    assert.ok(colours.includes(rgb('#aa5500')), `the chip has the new colour: ${colours}`);

    // Deleting takes it off its transactions, and leaves those alone
    const tx = await data.buy('Train to work');
    await api.put(`/api/transactions/${tx.id}/tags`, { tagIds: [work.id] });
    assert.deepEqual(await tagsOf(tx), ['Work']);
    await app.open('tags');
    await chip('Work').locator('.delete-global-tag-btn').click();
    assert.match(await confirm(false), /removed from all transactions/);
    assert.equal(await chip('Work').count(), 1);
    await chip('Work').locator('.delete-global-tag-btn').click();
    await confirm();
    await toast('Tag deleted');
    assert.equal(await chip('Work').count(), 0);
    assert.deepEqual(await tagsOf(tx), []);
    assert.equal((await api.get(`/api/transactions/${tx.id}`)).description, 'Train to work');
});

app.feature('the most used tag is the one used most', ['tags.global'], async ({ text, api, data }) => {
    const add = async (name) => (await api.post('/api/tags/global', { name, color: '#336699' })).id;
    const first = await add('Aardvark');
    const popular = await add('Zebra');
    for (const what of ['One', 'Two']) await api.put(`/api/transactions/${(await data.buy(what)).id}/tags`, { tagIds: [popular] });
    await api.put(`/api/transactions/${(await data.buy('Three')).id}/tags`, { tagIds: [first] });
    await app.open('tags');
    assert.equal(await text('#tags-most-used'), 'Zebra');
    // On two more, by parts of a split: three against two. Both parts of one receipt are one use
    for (const [what, tagIds] of [['Four', [first]], ['Five', [first]]]) {
        await api.post(`/api/transactions/${(await data.buy(what)).id}/splits`, { splits: [2, 3].map((amount) => ({ amount, categoryId: data.food.id, tagIds })) });
    }
    await app.open('tags');
    assert.equal(await text('#tags-most-used'), 'Aardvark');
});

app.feature('a hidden tag is not offered but stays where it is', ['tags.global'], async ({ page, $, click, toast, api, data }) => {
    const old = await api.post('/api/tags/global', { name: 'Old trip', color: '#336699' });
    await api.post('/api/tags/global', { name: 'New trip', color: '#336699' });
    const tx = await data.buy('Tagged long ago');
    await api.put(`/api/transactions/${tx.id}/tags`, { tagIds: [old.id] });
    await app.open('tags');
    await chip('Old trip').locator('.edit-global-tag-btn').click();
    await page.check('#global-tag-hidden');
    await save('#global-tag-form');
    await toast('Tag updated');
    assert.match(await chip('Old trip').getAttribute('class'), /is-hidden/);
    assert.match(await chip('Old trip').innerText(), /Hidden/i);

    await app.view('transactions');
    await click('#add-transaction-btn');
    const fresh = await offered('#transaction-tags-container');
    assert.ok(fresh.includes('New trip') && !fresh.includes('Old trip'), String(fresh));
    await page.keyboard.press('Escape');
    if (await $('#transaction-modal').isVisible()) await click('#transaction-modal .cancel-btn');

    await $('#transactions-table tbody tr', { hasText: 'Tagged long ago' }).locator('.transaction-edit-btn, .edit-btn').first().click();
    await app.settle();
    assert.ok((await offered('#transaction-tags-container')).includes('Old trip'), 'still there on the one that has it');
    await $('#transaction-tags-container .tag-option', { hasText: 'New trip' }).click();
    await app.settle();
    assert.deepEqual(await tagsOf(tx), ['New trip', 'Old trip'], 'adding another keeps the hidden one');

    await app.open('tags');
    await chip('Old trip').locator('.edit-global-tag-btn').click();
    await page.uncheck('#global-tag-hidden');
    await save('#global-tag-form');
    await toast('Tag updated');
    assert.doesNotMatch(await chip('Old trip').getAttribute('class'), /is-hidden/);
});

const openCategory = async (name) => {
    await app.open('categories');
    await app.page.locator('#categories-tree .category-item', { hasText: name }).click();
    await app.settle();
};
const set = (name) => app.page.locator('#category-tag-sets-list .tag-set-row', { hasText: name });
const tag = (setName, name) => set(setName).locator('.tag-badge', { hasText: name });
const addTag = async (setName, name, colour) => {
    await set(setName).locator('.add-tag-btn').click();
    await app.page.fill('#tag-name', name);
    if (colour) await app.page.fill('#tag-color', colour);
    await save('#add-tag-modal');
};

app.feature('a tag set and its tags on a category', ['tags.sets'], async ({ page, $, click, confirm, toast, api, data, shot }) => {
    await openCategory('Food');
    await click('#add-tag-set-btn-detail');
    await page.fill('#tag-set-name', 'Shop');
    await page.fill('#tag-set-description', 'Where it was bought');
    await save('#add-tag-set-modal');
    await toast('Tag set created successfully');
    assert.match(await set('Shop').innerText(), /Where it was bought/);
    await click('#add-tag-set-btn-detail');
    await page.fill('#tag-set-name', 'shop');
    await save('#add-tag-set-modal');
    await toast('already exists in this category');
    await click('#add-tag-set-modal .cancel-tag-set-btn');

    await addTag('Shop', 'Market', '#118833');
    await toast('Tag created successfully');
    await addTag('Shop', 'Bakery');
    await toast('Tag created successfully');
    await addTag('Shop', 'MARKET');
    await toast('already exists in this tag set');
    await click('#add-tag-modal .cancel-tag-btn');
    assert.deepEqual((await set('Shop').locator('.tag-badge').allInnerTexts()).map((s) => s.trim().split('\n')[0]), ['Bakery', 'Market'], 'in the order of the alphabet');
    assert.equal(await tag('Shop', 'Market').evaluate((e) => getComputedStyle(e).backgroundColor), rgb('#118833'));
    await shot('sets');

    await set('Shop').locator('.edit-tag-set-btn').click();
    assert.equal(await $('#edit-tag-set-description').inputValue(), 'Where it was bought');
    await page.fill('#edit-tag-set-name', 'Store');
    await save('#edit-tag-set-modal');
    await toast('Tag set updated successfully');
    await tag('Store', 'Market').locator('.edit-tag-btn').click();
    await page.fill('#edit-tag-name', 'Street market');
    await page.fill('#edit-tag-color', '#aa5500');
    await save('#edit-tag-modal');
    await toast(/Tag updated/);
    await openCategory('Food');
    assert.deepEqual((await set('Store').locator('.tag-badge').allInnerTexts()).map((s) => s.trim().split('\n')[0]), ['Bakery', 'Street market']);
    assert.equal(await tag('Store', 'Street market').evaluate((e) => getComputedStyle(e).backgroundColor), rgb('#aa5500'));

    // Offered on this category's transactions only
    await app.view('transactions');
    await click('#add-transaction-btn');
    await page.selectOption('#transaction-category', String(data.food.id));
    await app.settle();
    const forFood = await offered('#transaction-tags-container');
    assert.ok(forFood.includes('Bakery') && forFood.includes('Street market'), String(forFood));
    await page.selectOption('#transaction-category', String(data.travel.id));
    await app.settle();
    assert.ok(!(await offered('#transaction-tags-container')).includes('Bakery'), 'another category does not have it');
    // Back again, and save one with a tag
    await page.selectOption('#transaction-category', String(data.food.id));
    await app.settle();
    await page.selectOption('#transaction-account', String(data.account.id));
    await page.fill('#transaction-description', 'Loaf');
    await page.fill('#transaction-amount', '3');
    await $('#transaction-tags-container .tag-option', { hasText: 'Bakery' }).click();
    await click('#transaction-form button[type="submit"]');
    const rows = await api.get('/api/transactions?search=Loaf');
    const loaf = (rows.transactions || rows.data || rows).find((t) => t.description === 'Loaf');
    assert.deepEqual(await tagsOf(loaf), ['Bakery']);

    // Delete one tag, then the set
    await openCategory('Food');
    await tag('Store', 'Bakery').locator('.delete-tag-btn').click();
    assert.match(await confirm(), /removed from all transactions/);
    await toast('Tag deleted');
    assert.deepEqual(await tagsOf(loaf), []);
    await set('Store').locator('.delete-tag-set-btn').click();
    await confirm(false);
    assert.equal(await set('Store').count(), 1);
    await set('Store').locator('.delete-tag-set-btn').click();
    assert.match(await confirm(), /All tags in this set will be removed/);
    await toast('Tag set deleted');
    assert.equal(await set('Store').count(), 0);
    assert.deepEqual(await api.get(`/api/tag-sets?categoryId=${data.food.id}`), []);
});

const answer = async (value) => {
    const box = app.page.locator('.budget-dialog').last();
    await box.waitFor();
    await box.locator('input').fill(value);
    await box.locator('.budget-dialog-confirm').click();
    await app.settle();
};

app.feature('tag sets from the category form', ['tags.sets'], async ({ $, click, confirm, toast, api, data }) => {
    await openCategory('Travel');
    await click('#edit-category-btn');
    await click('#category-tag-sets-container .add-tag-set-btn');
    await answer('Reason');
    await answer('Why the journey');
    await toast('Tag set created successfully');
    await click('#category-tag-sets-container .add-tag-btn');
    await answer('Family');
    await answer('#336699');
    await toast('Tag created successfully');
    const [made] = await api.get(`/api/tag-sets?categoryId=${data.travel.id}`);
    assert.deepEqual([made.name, made.description, made.tags.map((t) => [t.name, t.color])], ['Reason', 'Why the journey', [['Family', '#336699']]]);

    await click('#category-tag-sets-container .delete-tag-btn');
    await confirm();
    await toast('Tag deleted');
    await click('#category-tag-sets-container .delete-tag-set-btn');
    await confirm();
    await toast('Tag set deleted');
    assert.deepEqual(await api.get(`/api/tag-sets?categoryId=${data.travel.id}`), []);
    await click('#category-modal .cancel-btn');
    assert.ok(!await $('#category-modal').isVisible());
});

app.feature('a tag can be added in the details after the form was open', ['tags.sets'], async ({ $, click, api, data }) => {
    const made = await api.post('/api/tag-sets', { categoryId: data.travel.id, name: 'Mode', description: null });
    await openCategory('Travel');
    await click('#edit-category-btn');
    await click('#category-modal .cancel-btn');
    await set('Mode').locator('.add-tag-btn').click();
    await $('#add-tag-modal').waitFor();
    assert.equal(await $('.budget-dialog').count(), 0, 'only the form opens, not a question on top of it');
    await app.page.fill('#tag-name', 'Train');
    await save('#add-tag-modal');
    assert.deepEqual((await api.get(`/api/tag-sets?categoryId=${data.travel.id}`)).find((s) => s.id === made.id).tags.map((t) => t.name), ['Train']);
});
