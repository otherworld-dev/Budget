import { assert, browserTests, dates } from '../lib/app.mjs';
import { board, seedDashboard } from './dashboard-help.mjs';
import { maker } from './reports-help.mjs';

// What the figures come from is written in dashboard-help.mjs. Added here:
// 60 on Food four months ago, and bills due in 40 and 80 days.
const app = browserTests('dashset', {
    seed: async (api) => {
        const data = await seedDashboard(api);
        await maker(api).tx(data.current, dates.inMonth(-4, 1), -60, 'Long ago', { categoryId: data.food.id });
        await maker(api).tx(data.pocket, dates.today(), -5, 'Sweets', { categoryId: data.fun.id });
        const bill = (name, days, accountId) => api.post('/api/bills', {
            name, amount: 20, accountId, frequency: 'yearly', dueDay: Number(dates.day(days).slice(8)), dueMonth: Number(dates.day(days).slice(5, 7)),
            startDate: dates.day(days), createTransaction: false,
        });
        await bill('Dentist', 40, data.pocket.id);
        await bill('Vet', 80, data.current.id);
        return data;
    },
});
const { tile, says, unlock, add, press, set, saved, reload, chart } = board(app);
const names = async (key) => (await chart(key)).labels;

app.feature('the chart type shown first is the one in use', ['dashboard.tile-settings'], async ({ page }) => {
    await unlock();
    await add('trendChart');
    const drawn = await page.evaluate(() => window.budgetApp.charts.trendChart.config.type);
    await press('trendChart', '.tile-gear-btn');
    assert.equal(await page.inputValue('#tile-settings-modal [data-setting="chartType"]'), drawn);
    await page.locator('#tile-settings-close').click();
});

app.feature('spending by category follows its settings', ['dashboard.tile-settings'], async ({ page, data, settle }) => {
    const key = 'spendingChart';
    await unlock();
    assert.deepEqual((await chart(key)).data, [760, 105, 100]);
    await set(key, { dateRange: 'period' });
    assert.deepEqual((await chart(key)).data, [300, 105, 100], 'this month only');
    await set(key, { accountId: String(data.pocket.id) });
    assert.deepEqual(await chart(key), { labels: ['Fun'], data: [5] });
    await set(key, { accountId: '', topLevelOnly: true, chartType: 'bar' });
    assert.deepEqual((await names(key)).sort(), ['Food', 'Fun', 'Home']);
    assert.equal(await page.evaluate(() => window.budgetApp.charts.spendingChart.config.type), 'bar');
    await press(key, '.tile-gear-btn');
    await page.locator('#tile-settings-modal-list').getByLabel('Food').setChecked(false);
    await settle();
    await page.locator('#tile-settings-close').click();
    assert.deepEqual((await names(key)).sort(), ['Fun', 'Home'], 'a category can be left off');
    await reload();
    assert.deepEqual((await names(key)).sort(), ['Fun', 'Home'], 'kept after a reload');
});

app.feature('income and expenses follow their settings', ['dashboard.tile-settings'], async ({ page, data }) => {
    await unlock();
    await set('trendChart', { dateRange: '90d', chartType: 'bar', accountId: String(data.pocket.id), showLegend: false });
    assert.equal((await chart('trendChart', 1)).data.at(-1), 5);
    assert.equal(await page.evaluate(() => window.budgetApp.charts.trendChart.config.type), 'bar');
    assert.match(await says('trendChart'), /Pocket Last 90 days/);
    await set('trendChart', { dateRange: '1y', accountId: '', chartType: 'line' });
    assert.deepEqual((await chart('trendChart', 1)).data.slice(-5), [60, 0, 0, 400, 555]);
});

app.feature('the months on the income and expenses tile are whole and stay the same', ['dashboard.tile-settings'], async () => {
    await unlock();
    await set('trendChart', { dateRange: '6m' });
    const picked = (await names('trendChart')).length;
    await reload();
    assert.equal((await names('trendChart')).length, picked, 'no month comes or goes with a reload');
});

app.feature('lists show as many rows, as far ahead, as asked', ['dashboard.tile-settings'], async ({ data }) => {
    await unlock();
    await add('billsDueSoon');
    await set('recentTransactions', { rowCount: '3' });
    assert.equal(await tile('recentTransactions').locator('[class*="transaction"][class*="item"]').count(), 3);
    for (const key of ['upcomingBills', 'billsDueSoon']) {
        assert.match(await says(key), /Rent/);
        assert.doesNotMatch(await says(key), /Dentist|Vet/, 'thirty days to begin with');
        await set(key, { forwardHorizon: '60' });
        assert.match(await says(key), /Rent.*Club.*|Rent.*Dentist/);
        assert.doesNotMatch(await says(key), /Vet/);
        await set(key, { forwardHorizon: '90', accountId: String(data.pocket.id) });
        assert.match(await says(key), /Dentist Due .* £20\.00$/);
    }
});

app.feature('budget and top category tiles follow their settings', ['dashboard.tile-settings'], async ({ data }) => {
    await unlock();
    for (const key of ['topCategories', 'budgetBreakdown', 'categoryTrends', 'weeklyTrend', 'monthlyComparison']) await add(key);
    await set('topCategories', { dateRange: 'period', topLevelOnly: true });
    assert.match(await says('topCategories'), /Food £300\.00 Fun £105\.00 Home £100\.00$/);
    await set('budgetBreakdown', { accountId: String(data.pocket.id), dateRange: 'period' });
    assert.match(await says('budgetBreakdown'), /Fun £80\.00 £5\.00 £75\.00/);
    await set('budgetProgress', { accountId: String(data.pocket.id), dateRange: 'period' });
    assert.match(await says('budgetProgress'), /Fun £5\.00 \/ £80\.00/);
    await set('weeklyTrend', { accountId: String(data.pocket.id) });
    assert.match(await says('weeklyTrend'), /£5\.00 Last 7 days/);
    await set('monthlyComparison', { accountId: String(data.pocket.id) });
    assert.match(await says('monthlyComparison'), /Income £0\.00.*Expenses £5\.00/);
});

app.feature('category trends follow the boxes they offer', ['dashboard.tile-settings'], async ({ page, data }) => {
    await unlock();
    await add('categoryTrends');
    await press('categoryTrends', '.tile-gear-btn');
    const offered = await page.locator('#tile-settings-modal .tile-setting-input').evaluateAll((all) => all.map((e) => e.dataset.setting));
    await page.locator('#tile-settings-close').click();
    if (offered.includes('topLevelOnly')) {
        await set('categoryTrends', { topLevelOnly: true });
        assert.match(await says('categoryTrends'), /Home £100\.00/);
        await set('categoryTrends', { topLevelOnly: false });
    }
    if (offered.includes('accountId')) {
        await set('categoryTrends', { accountId: String(data.pocket.id) });
        assert.match(await says('categoryTrends'), /Fun £5\.00/);
        assert.doesNotMatch(await says('categoryTrends'), /Food/);
    }
});

app.feature('large transactions follow their settings', ['dashboard.tile-settings'], async ({ data }) => {
    await unlock();
    await add('largeTransactions');
    await set('largeTransactions', { rowCount: '3' });
    assert.equal(await tile('largeTransactions').locator('.widget-list-item').count(), 3);
    await set('largeTransactions', { accountId: String(data.pocket.id) });
    assert.match(await says('largeTransactions'), /Sweets/);
    assert.doesNotMatch(await says('largeTransactions'), /Big shop/);
});

app.feature('the forecast and year tiles follow their settings', ['dashboard.tile-settings'], async ({ data }) => {
    await unlock();
    await add('cashFlowForecast');
    await add('yoyComparison');
    const months = (await names('cashFlowForecast')).length;
    await set('cashFlowForecast', { forecastMonths: '12' });
    assert.equal((await names('cashFlowForecast')).length, months + 6);
    await set('yoyComparison', { yearsToCompare: '5', accountId: String(data.pocket.id) });
    assert.deepEqual((await chart('yoyComparison', 1)).data, [0, 0, 0, 0, 5]);
});

app.feature('low balance warns below the amount asked for', ['dashboard.tile-settings'], async () => {
    await unlock();
    await add('lowBalanceAlert');
    const count = async () => Number((await says('lowBalanceAlert')).match(/ALERT (\d+)/i)[1]);
    assert.equal(await count(), 1, 'Pocket; a card is meant to be below zero');
    await set('lowBalanceAlert', { lowBalanceThreshold: '200,50' });
    assert.equal(await count(), 2, 'and the $156.25');
    await set('lowBalanceAlert', { lowBalanceThreshold: '-100' });
    assert.equal(await count(), 0);
});

app.feature('choose the accounts, their order and the budgets that warn', ['dashboard.tile-settings'], async ({ page, click }) => {
    await unlock();
    await press('accounts', '.tile-gear-btn');
    const row = (name) => page.locator('#tile-settings-modal-list .tile-config-item', { hasText: name });
    const listed = () => page.locator('#tile-settings-modal-list .tile-config-name').allInnerTexts();
    const before = await listed();
    assert.deepEqual(before, [...before].sort((a, b) => a.localeCompare(b)), 'by name until an order is set');
    await row('Dollars').locator('input').setChecked(false);
    await saved();
    const last = (await listed()).at(-1);
    await row(last).locator('.tile-config-move-btn[data-direction="-1"]').click();
    await saved();
    const first = (await listed()).filter((name) => name !== last && name !== 'Dollars').at(-1);
    await row(first).dragTo(page.locator('#tile-settings-modal-list .tile-config-item').first(), { targetPosition: { x: 40, y: 2 } });
    await saved();
    const now = (await listed()).filter((name) => name !== 'Dollars');
    assert.equal(now[0], first, 'dragged to the top');
    await click('#tile-settings-close');
    await reload();
    assert.match(await says('accounts'), new RegExp(now.map((name) => `${name} `).join('.*')));
    assert.doesNotMatch(await says('accounts'), /Dollars/);

    await unlock();
    assert.match(await says('budgetAlerts'), /Fun/);
    await press('budgetAlerts', '.tile-gear-btn');
    await row('Fun').locator('input').setChecked(false);
    await saved();
    await click('#tile-settings-close');
    await reload();
    assert.ok(!await tile('budgetAlerts').isVisible() || !(await says('budgetAlerts')).includes('Fun'));
});
