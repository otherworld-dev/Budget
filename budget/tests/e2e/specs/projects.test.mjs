import { assert, browserTests, dates } from '../lib/app.mjs';
import { maker } from './reports-help.mjs';

/*
 * Renovation > Kitchen > Appliances, Renovation > Bathroom.
 * Ten days ago: Kitchen 300, Appliances 200, a 50 refund on Kitchen,
 * Bathroom 100 as one part of a split, 25 on Renovation itself.
 * Forty days ago: Kitchen 999, before the project starts.
 */
const app = browserTests('projects', {
    seed: async (api) => {
        const make = maker(api);
        await api.put('/api/settings', { default_currency: 'GBP' });
        const main = await make.account('Main', { openingBalance: 9000 });
        const hidden = await make.account('Left out', { openingBalance: 100, excludedFromReports: true });
        const renovation = await make.category('Renovation');
        const kitchen = await make.category('Kitchen', 'expense', { parentId: renovation.id });
        const appliances = await make.category('Appliances', 'expense', { parentId: kitchen.id });
        const bathroom = await make.category('Bathroom', 'expense', { parentId: renovation.id });
        const food = await make.category('Food');
        await make.category('Salary', 'income');
        const day = dates.day(-10);
        await make.tx(main, dates.day(-40), -999, 'Too early', { categoryId: kitchen.id });
        await make.tx(main, day, -300, 'Units', { categoryId: kitchen.id });
        await make.tx(main, day, -200, 'Oven', { categoryId: appliances.id });
        await make.tx(main, day, 50, 'Units refund', { categoryId: kitchen.id });
        await make.split(await make.tx(main, day, -130, 'DIY shop'), [[bathroom, 100], [food, 30]]);
        await make.tx(main, day, -25, 'Skip', { categoryId: renovation.id });
        await make.tx(hidden, day, -77, 'Not in reports', { categoryId: kitchen.id });
        return { main, renovation, kitchen, appliances, bathroom, food };
    },
});

const NAME = 'Loft & kitchen';
const card = (name) => app.page.locator('.project-card', { hasText: name });
const openProject = async () => {
    await card(NAME).click();
    await app.settle();
};
const flat = async (locator) => (await locator.innerText()).replace(/\s+/g, ' ').trim();
const breakdown = async () => Object.fromEntries((await app.page.locator('#project-details-rows .project-row').evaluateAll((rows) => rows.map((r) => {
    const get = (part) => r.querySelector(`.project-row-${part}`).textContent.trim();
    return [get('name'), [get('budget'), get('spent'), get('remaining')]];
}))));
const save = async () => {
    await app.click('#project-form [type="submit"]');
    await app.settle();
};

app.feature('add a project and read its figures', ['projects.manage'], async ({ page, api, data, view, click, text, toast, setDate, shot }) => {
    await view('projects');
    await click('#empty-add-project-btn');
    const offered = await page.locator('#project-category').innerText();
    assert.ok(!offered.includes('Salary'), 'only spending can have a project');
    await page.fill('#project-name', NAME);
    await page.selectOption('#project-category', String(data.renovation.id));
    await page.fill('#project-total', '1000');
    await setDate('#project-start', dates.day(-20));
    await setDate('#project-end', dates.day(20));
    await page.fill(`#project-alloc-${data.kitchen.id}`, '400');
    await page.fill(`#project-alloc-${data.bathroom.id}`, '250');
    assert.equal(await text('#project-unallocated'), 'Unallocated: £350.00');
    await shot('project-form');
    await save();
    await toast(/Project created/);

    // 300 + 200 - 50 + 100 + 25; day 20 of 41 or half way, as it is counted
    const shown = await flat(card(NAME));
    assert.match(shown, /Active/);
    assert.match(shown, /£575\.00 of £1,000\.00 £425\.00 left/);
    assert.match(shown, /(49|50|51)% of the time gone, 58% spent/);
    assert.equal((await api.get('/api/categories')).find((c) => c.id === data.renovation.id).excludedFromBudget, true, 'left out of monthly budgets');

    await openProject();
    assert.equal(await text('#project-details-title'), NAME);
    assert.deepEqual(await breakdown(), {
        Bathroom: ['£250.00', '£100.00', '£150.00'],
        Kitchen: ['£400.00', '£450.00', '-£50.00'],
        'Directly in Renovation': ['', '£25.00', ''],
        Unallocated: ['£350.00', '', ''],
    });
    await shot('project-details');
    await page.keyboard.press('Escape');
    await page.locator('#project-details-modal').waitFor({ state: 'hidden' });
});

app.feature('the transactions behind a project', ['projects.manage'], async ({ page, view, click, settle }) => {
    await view('projects');
    await openProject();
    await click('#project-transactions-btn');
    await settle();
    const list = await page.locator('#transactions-view').innerText();
    for (const name of ['Units', 'Oven', 'Units refund', 'DIY shop', 'Skip']) assert.ok(list.includes(name), name);
    assert.ok(!list.includes('Too early'), 'before the project started');
});

app.feature('change a project until it is over its budget', ['projects.manage'], async ({ page, api, view, click, toast, data, shot }) => {
    await view('projects');
    await openProject();
    await click('#project-edit-btn');
    assert.equal(await page.inputValue('#project-total'), '1000');
    assert.equal(await page.inputValue(`#project-alloc-${data.kitchen.id}`), '400');
    await page.fill('#project-total', '500');
    assert.match(await page.locator('#project-unallocated').innerText(), /£150\.00 over the total/);
    await save();
    await toast(/add up to more than the total/);
    await page.fill(`#project-alloc-${data.bathroom.id}`, '');
    await save();
    await toast(/Project saved/);
    assert.match(await flat(card(NAME)), /£575\.00 of £500\.00 £75\.00 over/);
    const [project] = await api.get('/api/projects');
    assert.deepEqual(project.allocations, [{ categoryId: data.kitchen.id, amount: 400 }]);
    await shot('project-over');
});

app.feature('a project that is over goes under Finished, one to come is Upcoming', ['projects.manage'], async ({ page, api, view, click, setDate, toast, data }) => {
    await view('projects');
    await openProject();
    await click('#project-edit-btn');
    await setDate('#project-end', dates.day(-1));
    await save();
    await toast(/Project saved/);
    assert.match(await flat(page.locator('#projects-finished-list')), /Loft & kitchen.*Finished.*£575\.00/);
    assert.equal(await page.locator('#projects-list .project-card').count(), 0);

    await api.post('/api/projects', { name: 'Feast', categoryId: data.food.id, totalAmount: 60, startDate: dates.day(5) });
    await view('projects');
    assert.match(await flat(card('Feast')), /Upcoming.*£0\.00 of £60\.00 £60\.00 left/);
});

app.feature('projects that make no sense are refused', ['projects.manage'], async ({ page, api, data, view, click, toast, setDate }) => {
    const before = (await api.get('/api/projects')).length;
    await view('projects');
    await click('#add-project-btn');
    await page.fill('#project-name', 'Wrong way round');
    await page.selectOption('#project-category', String(data.food.id));
    await page.fill('#project-total', '10');
    await setDate('#project-end', dates.day(-3));
    await save();
    await toast(/end date cannot be before/);
    await click('#project-modal .cancel-btn');

    const ok = { name: 'P', categoryId: data.renovation.id, totalAmount: 100, startDate: dates.today() };
    const part = (category, amount) => ({ categoryId: category.id, amount });
    for (const [why, change] of Object.entries({
        'no name': { name: ' ' },
        'a total of nothing': { totalAmount: 0 },
        'no such category': { categoryId: 999999 },
        'a day that is not one': { startDate: '2026-02-31' },
        'an amount outside the project': { allocations: [part(data.food, 5)] },
        'a subcategory and one under it': { allocations: [part(data.kitchen, 5), part(data.appliances, 5)] },
        'the same one twice': { allocations: [part(data.kitchen, 5), part(data.kitchen, 6)] },
    })) {
        assert.equal((await api.post('/api/projects', { ...ok, ...change }, { raw: true })).status, 400, why);
    }
    assert.equal((await api.get('/api/projects')).length, before);
});

app.feature('delete a project and keep what it was made of', ['projects.manage'], async ({ api, data, view, click, confirm, toast }) => {
    assert.ok((await api.del(`/api/categories/${data.food.id}`, undefined, { raw: true })).status >= 400, 'its category cannot go');
    await view('projects');
    await openProject();
    await click('#project-delete-btn');
    assert.ok((await confirm()).includes(`Delete the project "${NAME}"?`), 'named as it was typed');
    await toast(/Project deleted/);
    assert.equal(await card(NAME).count(), 0);
    assert.ok((await api.get('/api/categories')).some((c) => c.id === data.renovation.id));
});
