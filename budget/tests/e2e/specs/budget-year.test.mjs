import { assert, browserTests, dates } from '../lib/app.mjs';
import { php } from '../lib/server.mjs';

const app = browserTests('budget-year', {
    others: ['day', 'alerts'],
    seed: async (api) => {
        const account = await api.post('/api/accounts', { name: 'Everyday', type: 'checking', currency: 'GBP', balance: 1000 });
        const add = async (name, extra = {}) => (await api.post('/api/categories', { name, type: 'expense', ...extra })).id;
        const car = await add('Car', { budgetAmount: 100 });
        const home = await add('Home');
        const pay = await add('Pay', { type: 'income' });
        const bill = (name, amount, frequency, extra) =>
            api.post('/api/bills', { name, amount, frequency, accountId: account.id, createTransaction: false, ...extra });
        await bill('Car insurance', 240, 'yearly', { dueDay: 15, dueMonth: 6, categoryId: car });
        await bill('Rent', 500, 'monthly', { dueDay: 31, categoryId: home });
        await api.post('/api/recurring-income', { name: 'Salary', amount: 800, frequency: 'monthly', expectedDay: 1, categoryId: pay, accountId: account.id });
    },
});

const year = new Date().getFullYear();
const line = async (name) => (await app.page.locator('.year-plan-table tr').filter({ has: app.page.locator(`th:text-is("${name}")`) }).locator('td').allInnerTexts())
    .map((s) => s.trim().replace('−', '-'));
const months = (value, others = {}) => Array.from({ length: 12 }, (_, i) => others[i + 1] || value);

/** Another user's browser, past the notes for a new version */
const asUser = (name, fn) => app.inBrowserAs(name, async (a) => {
    await a.open('dashboard');
    const news = a.$('.budget-dialog .budget-dialog-confirm');
    if (await news.isVisible()) { await news.click(); await a.settle(); }
    await fn(a);
});

app.feature('the year plan', ['budget.year'], async ({ $, click, page, shot }) => {
    await app.open('budget');
    await click('[data-budget-type="year"]');
    assert.equal(await $('#year-plan-year').inputValue(), String(year));
    assert.deepEqual(await $('#year-plan-year option').allInnerTexts(), [-2, -1, 0, 1, 2].map((n) => String(year + n)));
    // Next year has every bill in it, on whatever day this runs
    await click('#year-plan-next');
    assert.equal(await $('#year-plan-year').inputValue(), String(year + 1));
    assert.deepEqual(await line('Pay'), [...months('£800.00'), '£9,600.00']);
    assert.deepEqual(await line('Car'), [...months('£80.00', { 6: '£320.00' }), '£1,200.00'], 'the budget adds what its bill leaves over');
    assert.deepEqual(await line('Home'), [...months('£500.00'), '£6,000.00'], 'the 31st is in every month');
    assert.deepEqual(await line('Total costs'), [...months('£580.00', { 6: '£820.00' }), '£7,200.00']);
    assert.deepEqual(await line('Result'), [...months('£220.00', { 6: '-£20.00' }), '£2,400.00']);
    const june = $('.year-plan-heatmap .heatmap-month').nth(5);
    assert.match(await june.getAttribute('class'), /negative/);
    assert.match((await june.innerText()).replace(/\s+/g, ' '), /£800\.00 in, £820\.00 out/);
    assert.match(await $('.year-plan-table tr', { hasText: 'Car' }).locator('td').nth(5).getAttribute('title'), /Bills £240\.00, rest of the budget £80\.00/);
    await shot('plan');
    await page.selectOption('#year-plan-year', String(year + 2));
    await app.settle();
    assert.equal((await line('Result')).at(-1), '£2,400.00');
    await click('#year-plan-next');
    assert.equal(await $('#year-plan-year').inputValue(), String(year + 2), 'no further');
    await click('[data-budget-type="expense"]');
    assert.ok(!await $('.year-plan-table').isVisible() && await $('#budget-tree').isVisible());
});

const row = (name) => app.page.locator('#budget-tree .budget-category-row').filter({ has: app.page.locator(`.category-label:text-is("${name}")`) });
const spent = async (name) => (await row(name).locator('.budget-spent').innerText()).trim();

app.feature('a budget month that starts on another day', ['budget.start-day'], async () => {
    const api = app.as('day');
    const account = await api.post('/api/accounts', { name: 'Bank', type: 'checking', currency: 'GBP', balance: 0 });
    const food = await api.post('/api/categories', { name: 'Food', type: 'expense', budgetAmount: 100 });
    const spend = (date, amount) => api.post('/api/transactions', { accountId: account.id, date, amount, type: 'debit', description: 'Shop', categoryId: food.id });
    await spend(dates.inMonth(-3, 9), 1);
    await spend(dates.inMonth(-3, 10), 2);
    await spend(dates.inMonth(-3, 27), 4);
    await spend(dates.inMonth(-3, 28), 8);
    await spend(dates.inMonth(-2, 9), 16);
    await spend(dates.inMonth(-2, 10), 32);
    await asUser('day', async ({ page, $, settle }) => {
        const by = async () => {
            const out = [];
            for (const n of [-4, -3, -2]) { await page.selectOption('#budget-month', dates.month(n)); await settle(); out.push(await spent('Food')); }
            return out;
        };
        const start = async (day) => {
            await app.view('settings');
            await page.fill('#setting-budget-start-day', String(day));
            await page.press('#setting-budget-start-day', 'Tab');
            await settle();
            await app.open('budget');
        };
        const today = new Date().getDate();
        await app.open('budget');
        assert.deepEqual(await by(), ['£0.00', '£15.00', '£48.00']);
        // From the 10th to the 9th, under the month its 15th is in
        await start(10);
        assert.equal(await $('#budget-month').inputValue(), dates.month(today >= 10 ? 0 : -1), 'opens on the period running today');
        assert.deepEqual(await by(), ['£1.00', '£30.00', '£32.00']);
        // From the 28th of the month before to the 27th
        await start(28);
        assert.equal(await $('#budget-month').inputValue(), dates.month(today >= 28 ? 1 : 0));
        assert.deepEqual(await by(), ['£0.00', '£7.00', '£56.00']);
    });
});

app.feature('budget alerts', ['budget.alerts'], async () => {
    const api = app.as('alerts');
    const account = await api.post('/api/accounts', { name: 'Bank', type: 'checking', currency: 'GBP', balance: 0 });
    const add = async (name, budgetAmount, amount, extra = {}) => {
        const { id } = await api.post('/api/categories', { name, type: 'expense', budgetAmount, ...extra });
        await api.post('/api/transactions', { accountId: account.id, date: dates.today(), amount, type: 'debit', description: name, categoryId: id });
        return id;
    };
    await add('Fine', 100, 79);
    await add('Nearly', 100, 85);
    await add('Exactly', 50, 50);
    const over = await add('Over', 50, 60);
    await add('Weekly', 10, 12, { budgetPeriod: 'weekly' });
    await api.post('/api/combined-budgets', { name: 'Both', amount: 100, period: 'monthly', categoryIds: [over], accountIds: null });
    const notices = async () => (await api.get('/ocs/v2.php/apps/notifications/api/v2/notifications?format=json')).ocs.data
        .filter((n) => n.app === 'budget').map((n) => `${n.subject} ${n.message}`);
    const daily = () => php(`\\OC_App::loadApps(); $job = new class(\\OCP\\Server::get(\\OCP\\AppFramework\\Utility\\ITimeFactory::class)) extends \\OCA\\Budget\\BackgroundJob\\Queued\\UserDigestJob {
        public function go(string $user): void { $this->run(['userId' => $user]); } }; $job->go('${api.user}');`);
    await asUser('alerts', async ({ page, $, settle, shot }) => {
        const alerts = async () => (await $('#budget-alerts .budget-alert-item').allInnerTexts()).map((s) => s.replace(/\s+/g, ' ').trim());
        assert.deepEqual(await alerts(), [
            'Over 20% over £60.00 / £50.00', 'Weekly 20% over £12.00 / £10.00',
            'Exactly 100% used £50.00 / £50.00', 'Nearly 85% used £85.00 / £100.00']);
        await shot('alerts');
        const summary = await api.get('/api/alerts/summary');
        assert.equal(summary.warningCount, 2);
        assert.deepEqual((await api.get('/api/alerts/status')).filter((s) => s.status === 'danger').map((s) => s.categoryName).sort(), ['Over', 'Weekly']);

        // Each one is told about once
        await daily();
        const said = await notices();
        assert.equal(said.length, 4, said.join('\n'));
        assert.ok(said.some((s) => /Over/.test(s) && /£60\.00/.test(s) && /£50\.00/.test(s)), said.join('\n'));
        await daily();
        assert.equal((await notices()).length, 4, 'not again the next day');

        await app.view('settings');
        await page.fill('#setting-budget-alert-threshold', '90');
        await page.press('#setting-budget-alert-threshold', 'Tab');
        await settle();
        await app.open('dashboard');
        assert.ok(!(await alerts()).some((s) => s.startsWith('Nearly')), 'below the new level');
    });
});
