import { assert, browserTests, dates } from '../lib/app.mjs';
import { board, seedDashboard } from './dashboard-help.mjs';
import { wizard } from './import-help.mjs';

// What the figures come from is written in dashboard-help.mjs
const app = browserTests('dashboard', { seed: seedDashboard });
const { tile, says, unlock, lock, add, reload, chart } = board(app);
const HIDDEN = [
    'savingsRate', 'cashFlow', 'budgetRemaining', 'budgetHealth', 'uncategorizedCount', 'lowBalanceAlert', 'runway', 'daysUntilDebtFree',
    'topCategories', 'accountPerformance', 'budgetBreakdown', 'goalsSummary', 'paymentBreakdown', 'reconciliationStatus', 'investments',
    'pensionProjection', 'monthlyComparison', 'largeTransactions', 'weeklyTrend', 'unmatchedTransfers', 'categoryTrends', 'billsDueSoon',
    'cashFlowForecast', 'runwayChart', 'runwayOneOffs', 'runwayScenarios', 'runwayBreakdown', 'runwayOverview', 'yoyComparison',
    'incomeTracking', 'recentImports', 'ruleEffectiveness', 'spendingVelocity', 'quickAdd',
];
const check = async (expected) => {
    const wrong = [];
    for (const [key, pattern] of Object.entries(expected)) {
        const said = await says(key);
        if (!pattern.test(said)) wrong.push(`${key}: "${said}" does not match ${pattern}`);
    }
    assert.deepEqual(wrong, []);
};
const long = (date) => new Date(`${date}T12:00`).toLocaleDateString('en-GB', { month: 'short', year: 'numeric' });

app.feature('the tiles a new dashboard has', ['dashboard.tiles'], async ({ open, shot }) => {
    await open('dashboard');
    await check({
        netWorth: /£180,720\.00 Converted to GBP at current rates/, // 9520 + 20000 + 150000 + 100 shares at 12
        income: /£2,000\.00 ↑ 25\.0% vs last month/,
        expenses: /£550\.00 ↑ 37\.5% vs last month/,
        savings: /£1,450\.00 72\.5% savings rate/,
        pension: /£20,000\.00 1 pension/,
        assets: /£150,000\.00.*1 asset/,
        recentTransactions: /Who knows.*Uncategorized -£50\.00.*Seeds.*Garden -£100\.00.*Fair.*Fun -£100\.00.*Big shop.*Food -£300\.00.*New pay.*Pay \+£2,000\.00$/,
        budgetAlerts: /Fun 25% over £100\.00 \/ £80\.00/,
        upcomingBills: /Rent Due in 3 days £700\.00$/,
        budgetProgress: /Food £300\.00 \/ £400\.00 Fun £100\.00 \/ £80\.00 Over budget/,
        savingsGoals: /Trip Target: £1,000\.00 £250\.00 saved 25%/,
        projects: /Shed 20% £100\.00 of £500\.00/,
        debtPayoff: /Total Debt £1,200\.00 Accounts 1 Monthly Min £100\.00/,
        spendingChart: /Food 77\.8% £700\.00 Fun 11\.1% £100\.00 Garden 11\.1% £100\.00/,
        netWorthHistory: /No net worth history yet.*Record snapshot now/,
    });
    const trend = [await chart('trendChart', 0), await chart('trendChart', 1)];
    assert.deepEqual(trend.map((c) => c.data), [[0, 0, 0, 0, 1600, 2000], [0, 0, 0, 0, 400, 550]]);
    assert.deepEqual((await chart('spendingChart')).data, [700, 100, 100]);
    assert.equal((await chart('assetValueHistory')).data.at(-1), 150000);
    await shot('default');
});

app.feature('every hidden tile can be added, with its figures', ['dashboard.tiles', 'dashboard.layout'], async ({ page, shot, settle }) => {
    await unlock();
    for (const key of HIDDEN) await add(key);
    await lock();
    await reload();
    await tile(HIDDEN.at(-1)).waitFor(); // they load one after another
    for (const key of HIDDEN) {
        assert.ok(await tile(key).isVisible(), `${key} is still there after a reload`);
        assert.doesNotMatch(await says(key), /NaN|undefined|Infinity|\bnull\b|--/, key);
    }
    const due = dates.day(4).slice(0, 7) === dates.month() ? 1 : 0;
    await check({
        savingsRate: /72\.5%/,
        cashFlow: /£1,450\.00 ↑ 20\.8% vs last month/, // 1450 after 1200
        budgetRemaining: /£100\.00 1 category under budget/,
        budgetHealth: /50% 1\/2 on track/,
        uncategorizedCount: /UNCATEGORIZED 1$/i,
        lowBalanceAlert: /LOW BALANCE ALERT 1\b/i,
        runway: /Not running out.*Monthly surplus £1,196\.25/, // 1600 in; 400 and a twelfth of 45 out
        daysUntilDebtFree: new RegExp(`36\\d Debt free by ${long(dates.inMonth(12, 1))}`),
        topCategories: /Food £700\.00 Fun £100\.00 Garden £100\.00$/,
        budgetBreakdown: /Food £400\.00 £300\.00 £100\.00 Fun £80\.00 £100\.00 -£20\.00$/,
        goalsSummary: /Trip 25% £250\.00 £1,000\.00/,
        investments: /£1,200\.00 \+£200\.00 unrealised gain Fund £1,200\.00/,
        pensionProjection: /£69,625\.81 Projected at retirement £2,785\.03/, // 5% a year for 25 years, then 4% of it
        monthlyComparison: /Income £2,000\.00 ↑ 25% Expenses £550\.00 ↑ 37\.5%/,
        weeklyTrend: /£550\.00 Last 7 days/,
        categoryTrends: /Food £700\.00.*Fun £100\.00.*Garden £100\.00/,
        billsDueSoon: /Rent Due in 3 days £700\.00$/,
        runwayBreakdown: /Money out £403\.75 Money in £1,600\.00 Net surplus £1,196\.25/,
        incomeTracking: new RegExp(`0 of ${due} received this month £1,500\\.00 Wage .*£1,500\\.00`),
        ruleEffectiveness: /1 Active rules 1 Total rules/,
        recentImports: /No recent imports/,
    });
    assert.equal((await chart('cashFlowForecast')).data[0], 9520);
    const years = [await chart('yoyComparison', 0), await chart('yoyComparison', 1)].map((c) => c.data);
    assert.deepEqual(years, dates.month(-1).slice(0, 4) === dates.month().slice(0, 4) ? [[0, 3600], [0, 950]] : [[1600, 2000], [400, 550]]);
    for (const key of ['runwayChart', 'cashFlowForecast', 'yoyComparison']) assert.ok(await tile(key).locator('canvas').isVisible(), key);

    // The whole board in one picture, to look at
    await page.setViewportSize({ width: 1400, height: 6500 });
    await settle(600);
    await shot('every-tile');
    await page.setViewportSize({ width: 1400, height: 950 });
});

app.feature('the debt tiles stay once added', ['dashboard.tiles', 'dashboard.layout'], async () => {
    const keys = ['debtChart', 'debtProgress'];
    await unlock();
    for (const key of keys) await add(key);
    for (const key of keys) assert.match(await says(key), /£1,200\.00/, key);
    await reload();
    for (const key of keys) assert.ok(await tile(key).isVisible(), `${key} is still there after a reload`);
});

app.feature('money in and out of one account can be added', ['dashboard.tiles', 'dashboard.layout'], async ({ page, click }) => {
    await unlock();
    for (const [key, name, figure] of [['accountIncome', 'Account Income', '£2,000.00'], ['accountExpenses', 'Account Expenses', '£550.00']]) {
        await click('#add-tiles-btn');
        assert.ok((await page.locator('#add-tiles-menu').innerText()).includes(name), `${name} is offered`);
        await add(key);
        await tile(key).locator('select').selectOption({ label: 'Current' });
        assert.ok((await says(key)).includes(figure), key);
    }
});

app.feature('accounts are shown as what they are', ['dashboard.tiles'], async () => {
    const said = await says('accounts');
    for (const line of ['Dollars Savings $156.25 ≈ £100.00', 'Pocket Cash -£30.00', 'Card Credit Card -£1,200.00', 'Current Checking £10,650.00']) {
        assert.ok(said.includes(line), `${line} in ${said}`);
    }
});

app.feature('payment methods add up each kind of account', ['dashboard.tiles'], async () => {
    await check({ paymentBreakdown: /Checking 1 account £10,650\.00/ });
    assert.match(await says('paymentBreakdown'), /Savings 1 account £100\.00/, 'dollars are converted');
});

app.feature('account performance is in the currency of each account', ['dashboard.tiles'], async () => {
    await check({ accountPerformance: /Dollars \$156\.25/ });
});

app.feature('large transactions lists the biggest', ['dashboard.tiles'], async () => {
    await check({ largeTransactions: /New pay.*£2,000\.00.*Big shop.*£300\.00/ });
});

app.feature('spending velocity is what goes each day', ['dashboard.tiles'], async () => {
    const days = Number(dates.today().slice(8));
    await check({ spendingVelocity: new RegExp((550 / days).toFixed(2).replace('.', '\\.')) });
});

app.feature('a week is seven days', ['dashboard.tiles'], async () => {
    await check({ weeklyTrend: /£78\.57 Daily average/ });
});

app.feature('reconciliation status leaves out no account that was never reconciled', ['dashboard.tiles'], async () => {
    assert.doesNotMatch(await says('reconciliationStatus'), /Card Up to date/);
});

app.feature('a transfer with only one side is pointed out', ['dashboard.tiles'], async ({ api, data, open }) => {
    // The same amount out of one account and into another, not linked
    const out = await api.post('/api/transactions', { accountId: data.current.id, date: dates.today(), amount: 25, type: 'debit', description: 'To pocket' });
    const into = await api.post('/api/transactions', { accountId: data.pocket.id, date: dates.today(), amount: 25, type: 'credit', description: 'From current' });
    try {
        await open('dashboard');
        assert.match(await says('unmatchedTransfers'), /To pocket|From current/);
    } finally {
        for (const { id } of [out, into]) await api.del(`/api/transactions/${id}`);
    }
});

app.feature('an import shows in recent imports', ['dashboard.tiles'], async ({ open }) => {
    await wizard(app).import('week.csv', `Date,Description,Amount\n${dates.today()},Coffee,-3.00\n${dates.today()},Tea,-2.00\n`, 'Pocket');
    await open('dashboard');
    assert.match(await says('recentImports'), /Pocket 2 transactions · /);
});

app.feature('record the first net worth from its tile', ['dashboard.tiles'], async ({ open, settle }) => {
    await open('dashboard');
    await tile('netWorthHistory').getByText('Record snapshot now').click();
    await settle();
    assert.doesNotMatch(await says('netWorthHistory'), /No net worth history/);
    assert.equal((await chart('netWorthHistory')).data.at(-1), 180715, 'less the coffee and tea');
});
