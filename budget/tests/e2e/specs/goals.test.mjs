import { assert, browserTests, dates } from '../lib/app.mjs';
import { maker } from './reports-help.mjs';

const app = browserTests('goals', {
    seed: async (api) => {
        const make = maker(api);
        await api.put('/api/settings', { default_currency: 'GBP' });
        const main = await make.account('Main', { openingBalance: 3000 });
        const savings = await make.account('Savings', { type: 'savings' });
        const holiday = await make.tag('Holiday fund');
        const roof = await make.tag('Roof');
        const day = dates.day(-10);

        // A tagged transfer into savings counts once: +300, then 50 taken back out
        const move = async (from, to, amount) => {
            const out = await make.tx(from, day, -amount, `Move ${amount}`);
            const into = await make.tx(to, day, amount, `Move ${amount}`);
            await make.link(out, into);
            await make.setTags(out, [holiday]);
            await make.setTags(into, [holiday]);
        };
        await move(main, savings, 300);
        await move(savings, main, 50);
        await make.setTags(await make.tx(main, day, 40, 'Birthday money'), [holiday]);
        await make.setTags(await make.tx(main, dates.day(20), 500, 'Not here yet'), [holiday]);

        await make.setTags(await make.tx(main, day, 90, 'Sold bike'), [roof]);
        await make.setTags(await make.tx(savings, day, 60, 'Interest'), [roof]);
        return { main, savings, holiday, roof };
    },
});

const card = (name) => app.page.locator('.goal-card', { hasText: name });
const says = async (name) => (await card(name).innerText()).replace(/\s+/g, ' ');
const summary = async () => ({
    active: await app.text('#goals-total-count'),
    saved: await app.text('#goals-total-saved'),
    target: await app.text('#goals-total-target'),
    done: await app.text('#goals-completed-count'),
});
const save = async () => {
    await app.click('#save-goal-btn');
    await app.settle();
};
const goalNamed = async (name) => (await app.api.get('/api/savings-goals')).find((g) => g.name === name);

app.feature('add a goal, put money in and reach it', ['goals.manage'], async ({ page, view, click, toast, shot, setDate }) => {
    await view('savings-goals');
    assert.ok(await page.locator('#empty-goals').isVisible());
    await click('#empty-goals-add-btn');
    await page.fill('#goal-name', 'Laptop & bag');
    await page.fill('#goal-target', '800');
    await page.fill('#goal-current', '200.50');
    await setDate('#goal-target-date', dates.day(10));
    await page.fill('#goal-notes', 'The light one');
    await save();
    await toast(/Goal created/);
    assert.match(await says('Laptop & bag'), /£200\.50 25% of £800\.00 .*10 days left/);
    assert.deepEqual(await summary(), { active: '1', saved: '£200.50', target: '£800.00', done: '0' });
    await shot('goal');

    await card('Laptop').locator('.goal-add-money-btn').click();
    assert.equal(await page.locator('#add-to-goal-name').innerText(), 'Laptop & bag');
    await page.fill('#add-amount', '99.50');
    await click('#add-to-goal-form [type="submit"]');
    await toast(/Added £99\.50 to goal/);
    assert.match(await says('Laptop'), /£300\.00 38% of £800\.00/);
    assert.equal((await goalNamed('Laptop & bag')).currentAmount, 300);

    await card('Laptop').locator('.goal-add-money-btn').click();
    await page.fill('#add-amount', '500');
    await click('#add-to-goal-form [type="submit"]');
    await toast(/Added £500\.00/);
    assert.match(await says('Laptop'), /100%.*Goal reached!/);
    assert.deepEqual(await summary(), { active: '0', saved: '£800.00', target: '£800.00', done: '1' });
    await shot('goal-reached');
});

app.feature('change a goal and take its date and notes off', ['goals.manage'], async ({ page, api, view, toast, setDate }) => {
    const goal = await api.post('/api/savings-goals', { name: 'Boat', targetAmount: 1000, currentAmount: 10, targetDate: dates.day(400), description: 'Blue' });
    await view('savings-goals');
    await card('Boat').locator('.edit-goal-btn').click();
    assert.equal(await page.inputValue('#goal-name'), 'Boat');
    assert.equal(await page.inputValue('#goal-notes'), 'Blue');
    await page.fill('#goal-name', 'Small boat');
    await page.fill('#goal-target', '500');
    await page.fill('#goal-current', '125');
    await save();
    await toast(/Goal updated/);
    assert.match(await says('Small boat'), /£125\.00 25% of £500\.00/);

    await card('Small boat').locator('.edit-goal-btn').click();
    await setDate('#goal-target-date', '');
    await page.fill('#goal-notes', '');
    await save();
    await toast(/Goal updated/);
    const saved = await api.get(`/api/savings-goals/${goal.id}`);
    assert.equal(saved.targetDate, null, 'the date was taken off');
    assert.ok(!saved.description, 'the notes were taken off');
});

app.feature('delete a goal', ['goals.manage'], async ({ api, view, confirm, toast, settle }) => {
    await api.post('/api/savings-goals', { name: 'Kite', targetAmount: 30 });
    await view('savings-goals');
    await card('Kite').locator('.delete-goal-btn').click();
    await confirm(false);
    await settle();
    assert.ok(await goalNamed('Kite'), 'kept when the answer is no');
    await card('Kite').locator('.delete-goal-btn').click();
    await confirm();
    await toast(/Goal deleted/);
    assert.equal(await card('Kite').count(), 0);
    assert.equal(await goalNamed('Kite'), undefined);
});

app.feature('a goal that makes no sense is refused', ['goals.manage'], async ({ page, api, view, click }) => {
    await view('savings-goals');
    const before = (await api.get('/api/savings-goals')).length;
    await click('#add-goal-btn');
    await page.fill('#goal-target', '100');
    await click('#save-goal-btn');
    assert.ok(await page.locator('#goal-modal').isVisible(), 'a name is needed');
    await page.fill('#goal-name', 'Nothing');
    await page.fill('#goal-target', '0');
    app.expectHttp(400, '/api/savings-goals');
    await save();
    assert.ok(await page.locator('#goal-modal').isVisible(), 'a target of nothing is refused');
    await click('#goal-modal .cancel-btn');
    for (const wrong of [{ name: '', targetAmount: 10 }, { name: 'Minus', targetAmount: -10 }]) {
        assert.equal((await api.post('/api/savings-goals', wrong, { raw: true })).status, 400, JSON.stringify(wrong));
    }
    assert.equal((await api.get('/api/savings-goals')).length, before);
    assert.equal((await api.get('/api/savings-goals/999999', { raw: true })).status, 404);
});

app.feature('a goal that follows a tag', ['goals.linked'], async ({ page, view, click, data, toast, shot }) => {
    await view('savings-goals');
    await click('#add-goal-btn');
    await page.fill('#goal-name', 'Trip');
    await page.fill('#goal-target', '1000');
    await page.selectOption('#goal-tag', String(data.holiday.id));
    assert.equal(await page.isDisabled('#goal-current'), true, 'the amount is worked out');
    assert.ok(await page.locator('#goal-tag-hint').isVisible());
    await save();
    await toast(/Goal created/);
    assert.match(await says('Trip'), /£290\.00 29% of £1,000\.00.*Auto-tracked/, '300 in, 50 out, 40 given; the one to come is not counted');
    assert.equal(await card('Trip').locator('.goal-add-money-btn').count(), 0);
    await shot('goal-tag');
});

app.feature('a goal held to a tag in one account', ['goals.linked'], async ({ page, api, view, click, data, toast }) => {
    await view('savings-goals');
    await click('#add-goal-btn');
    await page.fill('#goal-name', 'New roof');
    await page.fill('#goal-target', '600');
    await page.selectOption('#goal-tag', String(data.roof.id));
    await save();
    await toast(/Goal created/);
    assert.match(await says('New roof'), /£150\.00 25%/);

    await card('New roof').locator('.edit-goal-btn').click();
    assert.equal(await page.inputValue('#goal-tag'), String(data.roof.id));
    await page.selectOption('#goal-account', String(data.savings.id));
    await save();
    await toast(/Goal updated/);
    assert.match(await says('New roof'), /£60\.00 10%/, 'only what is in Savings');

    await card('New roof').locator('.edit-goal-btn').click();
    await page.selectOption('#goal-tag', '');
    await page.selectOption('#goal-account', '');
    await page.fill('#goal-current', '7');
    await save();
    await toast(/Goal updated/);
    const saved = await goalNamed('New roof');
    assert.deepEqual([saved.tagId, saved.accountId, saved.currentAmount], [null, null, 7]);
});

app.feature('what is left and what is needed each month', ['goals.forecast'], async ({ api }) => {
    const year = Number(dates.today().slice(0, 4));
    const goal = await api.post('/api/savings-goals', { name: 'Car', targetAmount: 2500, currentAmount: 100, targetDate: `${year + 2}-01-01` });
    const progress = await api.get(`/api/savings-goals/${goal.id}/progress`);
    assert.equal(progress.percentage, 4);
    assert.equal(progress.remaining, 2400);
    const today = new Date();
    const months = 24 - today.getMonth() - (today.getDate() > 1 ? 1 : 0);
    assert.equal(progress.monthlyRequired, Math.round(240000 / months) / 100, `${months} whole months to go`);

    await api.put(`/api/savings-goals/${goal.id}`, { currentAmount: 2500 });
    const done = await api.get(`/api/savings-goals/${goal.id}/progress`);
    assert.deepEqual([done.remaining, done.monthlyRequired, done.onTrack], [0, 0, true]);
});

app.feature('when a goal will be reached, from what was saved lately', ['goals.forecast'], async ({ page, api, view, data, toast, shot }) => {
    const forecastOf = async (name) => (await goalNamed(name)).forecast;
    const line = async (name) => (await card(name).locator('.goal-forecast').innerText()).trim();
    const goal = (name, more) => api.post('/api/savings-goals', { name, targetAmount: 1000, ...more });
    const boat = await goal('Rowing club', { currentAmount: 100 });
    await goal('Piano', { currentAmount: 100, targetDate: dates.inMonth(12, 15) });
    await goal('Garden', { tagId: data.roof.id, targetDate: dates.day(40) });
    await goal('Kitchen', { tagId: data.roof.id, targetAmount: 200, targetDate: dates.inMonth(12, 15) });
    await view('savings-goals');
    assert.equal(await line('Rowing club'), 'Nothing saved lately, so there is no forecast.', 'what it started with is no pace');
    assert.match(await line('Piano'), /^Nothing saved lately\. £[\d.]+ a month is needed to reach it in time\.$/);

    // 200 put in: 700 left at 200 in the last month
    await card('Rowing club').locator('.goal-add-money-btn').click();
    await page.fill('#add-amount', '200');
    await page.press('#add-amount', 'Enter');
    await toast(/./);
    await app.settle();
    const boats = await forecastOf('Rowing club');
    assert.ok(boats.monthlyRate > 190 && boats.monthlyRate < 220, `${boats.monthlyRate}`);
    const days = Math.round((new Date(boats.projectedDate) - new Date(dates.today())) / 86400000);
    assert.ok(days > 95 && days < 112, `${days} days`);
    assert.match(await line('Rowing club'), /^Reached by .+ at £\d+\.\d\d a month\.$/);

    // 150 came in with the tag ten days ago
    assert.equal((await forecastOf('Garden')).status, 'behind');
    assert.match(await line('Garden'), /^Behind: .+ a month, £850\.00 a month is needed\.$/);
    assert.equal((await forecastOf('Kitchen')).status, 'ahead');
    assert.match(await line('Kitchen'), /^Ahead: /);
    await shot('forecast');

    const progress = await api.get(`/api/savings-goals/${boat.id}/progress`);
    assert.deepEqual([progress.onTrack, progress.projectedCompletion], [true, boats.projectedDate]);
    await api.put(`/api/savings-goals/${boat.id}`, { currentAmount: 1000 });
    await view('savings-goals');
    assert.equal(await card('Rowing club').locator('.goal-forecast').count(), 0, 'nothing to forecast once reached');
});
