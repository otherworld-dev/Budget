import { assert, browserTests, dates } from '../lib/app.mjs';
import { php } from '../lib/server.mjs';

const DEBTS = [
    { name: 'Card', type: 'credit_card', balance: 1200, interestRate: 24, minimumPayment: 100 },
    { name: 'Car loan', type: 'loan', balance: 300, interestRate: 12, minimumPayment: 50 },
    { name: 'Overdraft', type: 'line_of_credit', balance: 500, interestRate: 0, minimumPayment: 25 },
];

const app = browserTests('debts', {
    others: ['payer'],
    seed: async (api, ctx) => {
        for (const debt of DEBTS) await api.post('/api/accounts', { ...debt, currency: 'GBP' });
        // Overpaid, so nothing to plan for
        await api.post('/api/accounts', { name: 'Store card', type: 'credit_card', currency: 'GBP', balance: 40, liabilityInCredit: true, interestRate: 30, minimumPayment: 5 });
        const payer = ctx.as('payer');
        const loan = await payer.post('/api/accounts', { name: 'Family loan', type: 'loan', currency: 'GBP', balance: 3000, interestRate: 0, minimumPayment: 100 });
        return { loan };
    },
});

/**
 * The plan worked out here, apart from the app: interest, then every minimum,
 * then all that is left of the month's money to the first debt in the order.
 */
function work(strategy, { extra = 0, only = null, lump = 0, lumpMonth = 1, rates = {} } = {}) {
    const debts = DEBTS.filter((d) => !only || only.includes(d.name))
        .map((d) => ({ name: d.name, owed: d.balance, rate: rates[d.name] ?? d.interestRate, min: d.minimumPayment, interest: 0, month: null }));
    const money = debts.reduce((sum, d) => sum + d.min, 0) + extra;
    let month = 0;
    while (debts.some((d) => d.month === null)) {
        month++;
        let left = money + (month === lumpMonth ? lump : 0);
        const open = debts.filter((d) => d.month === null);
        for (const d of open) {
            const interest = d.owed * d.rate / 1200;
            d.interest += interest;
            const pay = Math.min(d.min, d.owed + interest);
            d.owed += interest - pay;
            left -= pay;
        }
        open.sort((a, b) => (strategy === 'avalanche' ? b.rate - a.rate : a.owed - b.owed));
        for (const d of open) {
            const pay = Math.min(left, d.owed);
            d.owed -= pay;
            left -= pay;
            if (d.owed < 0.01) d.month = month;
        }
    }
    return { months: month, money, interest: debts.reduce((sum, d) => sum + d.interest, 0), debts };
}

const pounds = (n) => `£${n.toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const monthName = (months) => { const [y, m] = dates.month(months).split('-'); return new Date(y, m - 1, 1).toLocaleDateString('en-GB', { month: 'short', year: 'numeric' }); };

/** The page shows this plan: totals, date and a card for every debt. */
async function shows(plan, owed) {
    assert.equal(await app.text('#debt-total-value'), pounds(owed));
    assert.equal(await app.text('#debt-monthly-value'), pounds(plan.money));
    assert.equal(await app.text('#debt-interest-value'), pounds(plan.interest));
    assert.equal((await app.text('#debt-payoff-date-value')).replace('Sept', 'Sep'), monthName(plan.months).replace('Sept', 'Sep'));
    assert.equal(await app.$('#debt-payoff-order .debt-card').count(), plan.debts.length);
    for (const d of plan.debts) {
        const card = (await app.$('#debt-payoff-order .debt-card', { hasText: d.name }).innerText()).replace(/\s+/g, ' ');
        assert.ok(card.includes(`month ${d.month})`), `${d.name} is paid off in month ${d.month}: ${card}`);
        if (d.interest > 0.005) assert.ok(card.includes(pounds(d.interest)), `${d.name} costs ${pounds(d.interest)}: ${card}`);
    }
}

async function scenario({ name, strategy, 'extra-payment': extra, 'lump-sum': lump, 'lump-month': month, only, rates = {} }) {
    await app.click('#add-scenario-btn');
    if (name) await app.$('#scenario-name').fill(name);
    if (strategy) await app.$('#scenario-strategy').selectOption(strategy);
    for (const [box, value] of [['extra-payment', extra], ['lump-sum', lump], ['lump-month', month]]) if (value !== undefined) await app.$(`#scenario-${box}`).fill(String(value));
    if (only) {
        for (const { name: debt } of [...DEBTS, { name: 'Store card' }]) await app.$('#scenario-debt-checkboxes label', { hasText: new RegExp(`^\\s*${debt}`) }).locator('input').setChecked(only.includes(debt));
    }
    for (const [debt, rate] of Object.entries(rates)) await app.$('.scenario-rate-item', { hasText: debt }).locator('input').fill(String(rate));
    await app.click('#scenario-modal-save');
}

app.feature('the plan pays the highest rate first, every month the same amount', ['debts.plan'], async ({ view, api, shot, page, click }) => {
    await view('debt-payoff');
    const plan = work('avalanche');
    await shows(plan, 2000);
    await shot('plan');
    const told = await api.get('/api/debts/payoff-plan?strategy=avalanche');
    assert.equal(told.totalMonths, plan.months);
    assert.equal(told.totalPaid, Math.round((2000 + plan.interest) * 100) / 100);
    for (const month of told.timeline.slice(0, -1)) {
        assert.ok(Math.abs(month.payments.reduce((sum, p) => sum + p.payment, 0) - 175) < 0.03, `month ${month.month} pays 175`);
    }
    const chart = () => page.evaluate(() => window.budgetApp.debtPayoffChart.data.datasets.map((d) => ({ name: d.label, fill: d.fill, last: d.data.at(-1) })));
    assert.deepEqual((await chart()).map((d) => d.name).sort(), ['Car loan', 'Card', 'Overdraft']);
    assert.ok((await chart()).every((d) => Number(d.last) === 0), 'every line ends at nothing owed');
    await click('#debt-chart-toggle-lines');
    assert.ok((await chart()).every((d) => !d.fill));
});

app.feature('Payoff Order lists the debts as they are paid off', ['debts.plan'], async ({ view, $ }) => {
    await view('debt-payoff');
    const order = work('avalanche').debts.sort((a, b) => a.month - b.month).map((d) => d.name);
    assert.deepEqual(await $('#debt-payoff-order .debt-card-name').allInnerTexts(), order);
});

app.feature('an overpaid debt is not counted', ['debts.plan'], async ({ api }) => {
    const summary = await api.get('/api/debts/summary');
    assert.deepEqual([summary.totalBalance, summary.totalMinimumPayment, summary.highestInterestRate, summary.lowestBalance], [2000, 175, 24, 300]);
    assert.equal(summary.debtCount, 3);
});

app.feature('a scenario with the smallest first and extra money is saved and shown', ['debts.scenarios', 'debts.plan'], async ({ view, api, $, click, toast, text, shot }) => {
    await view('debt-payoff');
    await click('#add-scenario-btn');
    await click('#scenario-modal-save');
    await toast('Please enter a scenario name');
    await click('#scenario-modal-cancel');
    assert.deepEqual(await api.get('/api/debt-scenarios'), []);

    await scenario({ name: 'Quick wins', strategy: 'snowball', 'extra-payment': 125 });
    const plan = work('snowball', { extra: 125 });
    await shows(plan, 2000);
    assert.ok((await text('.debt-scenario-card')).includes('Snowball · +£125.00/mo'));
    await shot('scenario');
    await app.open('debt-payoff');
    // Not made active yet, so the plain plan is back
    await shows(work('avalanche'), 2000);
    await $('.debt-scenario-card', { hasText: 'Quick wins' }).locator('.scenario-card-name').click();
    await app.settle();
    await shows(plan, 2000);
});

app.feature('Payoff Order is right for the smallest first too', ['debts.plan'], async ({ view, $ }) => {
    await view('debt-payoff');
    await $('.debt-scenario-card', { hasText: 'Quick wins' }).locator('.scenario-card-name').click();
    await app.settle();
    const order = work('snowball', { extra: 125 }).debts.sort((a, b) => a.month - b.month).map((d) => d.name);
    assert.deepEqual(order, ['Car loan', 'Overdraft', 'Card']);
    assert.deepEqual(await $('#debt-payoff-order .debt-card-name').allInnerTexts(), order);
});

app.feature('a scenario can take some debts only, a lump sum and other rates', ['debts.scenarios', 'debts.plan'], async ({ view, api }) => {
    await view('debt-payoff');
    // 500 at 100 a month: 400, then 100 + 200 leaves 100, then nothing
    await scenario({ name: 'Overdraft only', 'extra-payment': 75, 'lump-sum': 200, 'lump-month': 2, only: ['Overdraft'] });
    const lump = work('avalanche', { only: ['Overdraft'], extra: 75, lump: 200, lumpMonth: 2 });
    assert.deepEqual([lump.months, lump.interest], [3, 0]);
    await shows(lump, 500);
    // 1% a month: 5 + 4.05 + 3.09 + 2.12 + 1.14 + 0.15
    await scenario({ name: 'If the rate goes up', 'extra-payment': 75, only: ['Overdraft'], rates: { Overdraft: 12 } });
    const dearer = work('avalanche', { only: ['Overdraft'], extra: 75, rates: { Overdraft: 12 } });
    assert.deepEqual([dearer.months, dearer.interest.toFixed(2)], [6, '15.56']);
    await shows(dearer, 500);

    const [first, second] = (await api.get('/api/debt-scenarios')).filter((s) => s.name !== 'Quick wins').sort((a, b) => a.id - b.id);
    const compared = await api.get(`/api/debt-scenarios/compare?ids=${first.id},${second.id}`);
    assert.deepEqual(compared.map((c) => [c.plan.totalMonths, c.plan.totalInterest]), [[3, 0], [6, 15.56]]);
});

app.feature('a scenario is edited, made active and deleted', ['debts.scenarios'], async ({ view, $, click, confirm, api }) => {
    await view('debt-payoff');
    const card = (name) => $('.debt-scenario-card', { hasText: name });
    await card('Quick wins').locator('.scenario-edit-btn').click();
    assert.equal(await $('#scenario-extra-payment').inputValue(), '125');
    assert.equal(await $('#scenario-strategy').inputValue(), 'snowball');
    await $('#scenario-name').fill('Quicker wins');
    await $('#scenario-extra-payment').fill('225');
    await click('#scenario-modal-save');
    const plan = work('snowball', { extra: 225 });
    await shows(plan, 2000);
    await card('Quicker wins').locator('.scenario-activate-btn').click();
    await app.settle();
    await app.open('debt-payoff');
    await shows(plan, 2000);
    assert.deepEqual((await api.get('/api/debt-scenarios')).filter((s) => s.isActive).map((s) => s.name), ['Quicker wins']);

    await card('Overdraft only').locator('.scenario-activate-btn').click();
    await app.settle();
    assert.deepEqual((await api.get('/api/debt-scenarios')).filter((s) => s.isActive).map((s) => s.name), ['Overdraft only'], 'one at a time');
    await card('Overdraft only').locator('.scenario-delete-btn').click();
    await confirm(false);
    assert.equal(await card('Overdraft only').count(), 1);
    await card('Overdraft only').locator('.scenario-delete-btn').click();
    await confirm();
    assert.equal(await card('Overdraft only').count(), 0);
    await app.open('debt-payoff');
    await shows(work('avalanche'), 2000);
});

app.feature('the two strategies are compared', ['debts.scenarios'], async ({ view, click, text, shot, page, $ }) => {
    await view('debt-payoff');
    await $('.debt-scenario-card', { hasText: 'Quicker wins' }).locator('.scenario-card-name').click();
    await app.settle();
    await click('#compare-strategies-btn');
    const [a, s] = [work('avalanche', { extra: 225 }), work('snowball', { extra: 225 })];
    const cards = (await page.locator('.debt-comparison-card').allInnerTexts()).map((c) => c.replace(/\s+/g, ' '));
    assert.ok(cards[0].includes(`Months to payoff ${a.months} `) && cards[0].includes(pounds(a.interest)), cards[0]);
    assert.ok(cards[1].includes(`Months to payoff ${s.months} `) && cards[1].includes(pounds(s.interest)), cards[1]);
    assert.ok((await text('#debt-comparison-recommendation')).includes(`Avalanche saves ${pounds(s.interest - a.interest)} in interest`));
    await page.locator('#debt-comparison-section').scrollIntoViewIfNeeded();
    await shot('compare');
});

app.feature('comparing keeps to the debts and rates of the chosen scenario', ['debts.scenarios'], async ({ view, click, page, $ }) => {
    await view('debt-payoff');
    await $('.debt-scenario-card', { hasText: 'If the rate goes up' }).locator('.scenario-card-name').click();
    await app.settle();
    await click('#compare-strategies-btn');
    const card = (await page.locator('.debt-comparison-card').first().innerText()).replace(/\s+/g, ' ');
    assert.ok(card.includes('Months to payoff 6 ') && card.includes('£15.56'), card);
});

/** Make the scenario active so many days ago. */
const age = (id, days) => php(`$db = \\OC::$server->get(\\OCP\\IDBConnection::class); $db->executeStatement("UPDATE oc_budget_dscn SET activated_at = '${dates.day(-days)} 12:00:00' WHERE id = ${id}");`);

app.feature('keeping to the plan is on track, paying more is ahead, paying less is behind', ['debts.progress'], async () => {
    const payer = app.as('payer');
    assert.deepEqual(await payer.get('/api/debts/progress'), { hasActiveScenario: false });
    const steady = await payer.post('/api/debt-scenarios', { name: 'Steady', strategy: 'avalanche', extraPayment: 0 });
    await payer.post(`/api/debt-scenarios/${steady.id}/activate`);
    const start = await payer.get('/api/debts/progress');
    assert.deepEqual([start.monthsElapsed, start.projectedBalance, start.actualBalance, start.status, start.totalMonths], [0, 3000, 3000, 'on_track', 30]);
    await age(steady.id, 92);

    // Three months without a payment: 300 behind the 2,700 it should be, over 5% of 3,000
    const pay = (days, amount) => payer.post('/api/transactions', { accountId: app.data.loan.id, date: dates.day(-days), amount, type: 'credit', description: 'Loan payment' });
    const progress = async () => { const p = await payer.get('/api/debts/progress'); return [p.monthsElapsed, p.projectedBalance, p.actualBalance, p.status]; };
    assert.deepEqual(await progress(), [3, 2700, 3000, 'behind']);
    for (const days of [62, 32, 2]) await pay(days, 100);
    assert.deepEqual(await progress(), [3, 2700, 2700, 'on_track']);
    await pay(1, 600);
    assert.deepEqual(await progress(), [3, 2700, 2100, 'ahead']);
});

app.feature('the Debt Progress tile shows what is left and what is paid', ['debts.progress'], async () => {
    // Paid down to 2,100, whatever the test before got to
    const payer = app.as('payer');
    const { totalBalance } = await payer.get('/api/debts/summary');
    if (totalBalance > 2100) await payer.post('/api/transactions', { accountId: app.data.loan.id, date: dates.day(-1), amount: totalBalance - 2100, type: 'credit', description: 'Loan payment' });
    await app.inBrowserAs('payer', async ({ page, text, click, shot }) => {
        const news = page.locator('.budget-dialog .budget-dialog-confirm');
        await app.open('dashboard');
        if (await news.isVisible()) await news.click();
        await click('#toggle-dashboard-lock-btn');
        await click('#add-tiles-btn');
        await page.locator('.add-tile-btn[data-widget-id="debtProgress"]').click();
        await app.settle();
        // 3,000 with 900 paid
        const left = await text('#debt-progress-remaining');
        assert.ok(left.startsWith('£2,100.00'), left);
        assert.equal(await text('#debt-progress-percent'), '30% paid off');
        assert.equal(await text('#debt-progress-months'), '21');
        assert.equal(await text('#debt-progress-next-name'), 'Family loan');
        await page.locator('#debt-progress-card').scrollIntoViewIfNeeded();
        await shot('tile');
        // 2,700 was due by now
        assert.equal(await text('#debt-progress-status'), 'Ahead of schedule');
    });
});
