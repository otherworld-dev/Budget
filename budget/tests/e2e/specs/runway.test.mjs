import { assert, browserTests, dates } from '../lib/app.mjs';
import { board } from './dashboard-help.mjs';
import { maker, monthName } from './reports-help.mjs';

/*
 * Four complete months, each with 500 in and 1500 out on the 1st, so 1000 a
 * month goes. Everyday is down to 6000 and Savings holds 1000. A roof for 900
 * is marked as a one-off. Keeping to the Living budget (1000 instead of 1500)
 * would halve what goes.
 */
const TILES = ['runway', 'runwayChart', 'runwayOneOffs', 'runwayScenarios', 'runwayBreakdown', 'runwayOverview'];
const app = browserTests('runway', {
    seed: async (api) => {
        const make = maker(api);
        await api.put('/api/settings', { default_currency: 'GBP' });
        const everyday = await make.account('Everyday', { openingBalance: 10900 });
        const savings = await make.account('Savings', { type: 'savings', openingBalance: 1000 });
        const pay = await make.category('Pay', 'income');
        const living = await make.category('Living');
        await api.put(`/api/categories/${living.id}`, { budgetAmount: 1000, budgetPeriod: 'monthly' });
        for (let ago = 1; ago <= 4; ago++) {
            await make.tx(everyday, dates.inMonth(-ago, 1), 500, 'Pay', { categoryId: pay.id });
            await make.tx(everyday, dates.inMonth(-ago, 1), -1500, 'Living', { categoryId: living.id });
        }
        await make.tx(everyday, dates.inMonth(-1, 1), -900, 'New roof', { categoryId: living.id, excludedFromForecast: true });
        return { everyday, savings };
    },
});
const { says, tile, add, unlock, press } = board(app);

/** Days until `money` is gone at `drain` a month, and the month that is */
const lasts = (money, drain) => {
    const days = Math.ceil(money / (drain * 12 / 365.25));
    return { months: Math.round(days / (365.25 / 12)), until: monthName(dates.day(days).slice(0, 7)) };
};
const reads = ({ months, until }) => new RegExp(`About ${months} months.*until around ${until}`);

app.feature('every runway tile shows how long the money lasts', ['runway.tiles'], async ({ page, api, shot }) => {
    await unlock();
    for (const key of TILES) await add(key);
    const { current, onBudget } = (await api.get('/api/runway')).scenarios;
    assert.deepEqual([current.monthlyDrain, onBudget.monthlyDrain], ['1000.00', '500.00']);

    const now = lasts(7000, 1000);
    const kept = lasts(7000, 500);
    assert.equal(now.months, 7);
    assert.match(await says('runway'), reads(now));
    assert.match(await says('runway'), new RegExp(`On budget: About ${kept.months} months, until around ${kept.until}`));
    assert.match(await says('runway'), /Monthly drain £1,000\.00 · last 3 months/);
    assert.match(await says('runwayScenarios'), /At current spending About 7 months £1,000\.00 a month going out.*On budget About 14 months £500\.00 a month going out.*About 7 more months on budget/i);
    assert.match(await says('runwayBreakdown'), /Money out £1,500\.00 Money in £500\.00 Net drain £1,000\.00.*last 3 full months.*Left out of the average: 1 transaction, £900\.00/);
    assert.match(await says('runwayOverview'), reads(now));
    assert.match(await says('runwayOneOffs'), /No planned one-offs/);
    for (const key of ['runwayChart', 'runwayOverview']) assert.ok(await tile(key).locator('canvas').isVisible(), key);
    await tile('runwayOverview').scrollIntoViewIfNeeded();
    await shot('tiles');

    await tile('runwayBreakdown').locator('details summary').click();
    await app.settle();
    const left = tile('runwayBreakdown').locator('.runway-excluded-row');
    assert.match((await left.innerText()).replace(/\s+/g, ' '), /New roof -£900\.00/);
    await left.locator('button').click();
    await app.settle();
    assert.equal(await page.inputValue('#transaction-description'), 'New roof');
    await page.locator('#transaction-modal .cancel-btn').first().click();
});

app.feature('plan a one-off, change it and take it off', ['runway.tiles'], async ({ page, api, setDate, settle, confirm, toast, shot }) => {
    const card = tile('runwayOneOffs');
    const form = card.locator('.runway-oneoff-form');
    await card.scrollIntoViewIfNeeded();
    await card.locator('.runway-oneoff-add').click();
    await form.locator('[type="submit"]').click();
    await toast(/Enter a description/);
    await form.locator('[name="description"]').fill('Boiler & pump');
    await form.locator('[name="amount"]').fill('0');
    await form.locator('[type="submit"]').click();
    await toast(/amount above zero/);
    await form.locator('[name="amount"]').fill('2000');
    await form.locator('[type="submit"]').click();
    await toast(/Choose a date/);
    await setDate('[data-widget-id="runwayOneOffs"] .runway-oneoff-form [name="date"]', dates.day(20));
    await form.locator('[type="submit"]').click();
    await settle();
    assert.match(await says('runwayOneOffs'), /Boiler & pump.*-£2,000\.00/);
    assert.match(await says('runway'), reads(lasts(5000, 1000)), 'every tile follows');
    assert.match(await says('runwayOverview'), /Boiler & pump/);
    await shot('one-off');

    await card.locator('[data-runway-action="edit"]').click();
    await form.locator('[name="direction"]').selectOption('in');
    await form.locator('[name="amount"]').fill('1000');
    await form.locator('[type="submit"]').click();
    await settle();
    assert.match(await says('runway'), reads(lasts(8000, 1000)));
    assert.deepEqual((await api.get('/api/runway')).oneOffs.map((o) => [o.description, o.amount]), [['Boiler & pump', '1000.00']]);

    await card.locator('[data-runway-action="delete"]').click();
    assert.ok((await confirm()).includes('Delete the one-off "Boiler & pump"?'), 'named as it was typed');
    assert.match(await says('runway'), reads(lasts(7000, 1000)));
    assert.equal(await page.locator('[data-widget-id="runwayOverview"] .runway-oneoff').count(), 0);
});

app.feature('choose what the runway counts', ['runway.tiles'], async ({ page, api, data, click, toast, settle, shot }) => {
    await unlock();
    await press('runway', '.tile-gear-btn');
    const setup = page.locator('.runway-setup');
    await setup.waitFor();
    const boxes = setup.locator('[data-runway-account]');
    for (const box of await boxes.all()) await box.setChecked(false);
    await setup.locator('[data-runway-action="save"]').click();
    assert.match(await setup.innerText(), /Tick at least one account/);
    await setup.locator(`[data-runway-account="${data.everyday.id}"]`).setChecked(true);
    await setup.locator('[data-runway-setting="window"]').selectOption('1');
    await setup.locator('[data-runway-setting="alert"]').selectOption('2');
    await shot('setup');
    await setup.locator('[data-runway-action="save"]').click();
    await toast(/Runway settings saved/);
    await settle();
    assert.match(await says('runway'), reads(lasts(6000, 1000)));
    assert.match(await says('runway'), /last 1 month/);
    assert.equal((await api.get('/api/settings')).runway_alert_months, '2');

    await setup.locator('[data-runway-action="default"]').click();
    await toast(/Runway settings saved/);
    await settle();
    assert.match(await setup.innerText(), /Using the default accounts/);
    await click('#tile-settings-close');
    assert.match(await says('runway'), reads(lasts(7000, 1000)));
});

app.feature('payments already entered count, unless they are left out', ['runway.tiles'], async ({ api, data, open }) => {
    const later = await maker(api).tx(data.everyday, dates.day(10), -3000, 'Deposit');
    try {
        await open('dashboard');
        assert.match(await says('runway'), reads(lasts(4000, 1000)));
        await api.put('/api/settings', { runway_include_scheduled: 'false' });
        await open('dashboard');
        assert.match(await says('runway'), reads(lasts(7000, 1000)));
    } finally {
        await api.put('/api/settings', { runway_include_scheduled: 'true' });
        await api.del(`/api/transactions/${later.id}`);
    }
});

app.feature('one-offs that make no sense are refused', ['runway.tiles'], async ({ api }) => {
    const ok = { description: 'Bike', amount: '-10', date: dates.day(5) };
    for (const change of [{ description: '' }, { amount: 'ten' }, { amount: '0' }, { date: '2026-02-31' }, { description: 'x'.repeat(256) }]) {
        assert.equal((await api.post('/api/runway/one-offs', { ...ok, ...change }, { raw: true })).status, 400, JSON.stringify(change).slice(0, 60));
    }
    assert.equal((await api.put('/api/runway/one-offs/999999', { amount: '-1' }, { raw: true })).status, 404);
    assert.equal((await api.del('/api/runway/one-offs/999999', undefined, { raw: true })).status, 404);
    assert.deepEqual((await api.get('/api/runway')).oneOffs, []);
});

app.feature('someone with more coming in is not running out', ['runway.tiles'], async ({ api, data, open }) => {
    const windfalls = [];
    for (let ago = 1; ago <= 3; ago++) windfalls.push(await maker(api).tx(data.everyday, dates.inMonth(-ago, 2), 1200, 'Rent in'));
    try {
        await open('dashboard');
        assert.match(await says('runway'), /Not running out More is coming in than going out.*Monthly surplus £200\.00/);
    } finally {
        for (const row of windfalls) await api.del(`/api/transactions/${row.id}`);
    }
});
