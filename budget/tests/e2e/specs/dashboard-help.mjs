import { dates } from '../lib/app.mjs';
import { maker } from './reports-help.mjs';

/**
 * A little of everything, so every tile has something to show. Pounds, with
 * one dollar account (1 GBP = 1.5625 USD).
 *
 *              today                                 1st of last month
 * in           2000 pay                              1600 pay
 * Food         300 (budget 400)                      400
 * Fun          100 (budget 80)
 * Garden       100, a subcategory of Home
 * nothing      50
 *
 * Current 10650, Dollars $156.25 = 100, Pocket -30, Card -1200: 9520 in all.
 */
export const seedDashboard = async (api) => {
    const make = maker(api);
    await api.put('/api/settings', { default_currency: 'GBP' });
    await api.post('/api/exchange-rates/refresh');
    const today = dates.today();
    const before = dates.inMonth(-1, 1);

    const current = await make.account('Current', { openingBalance: 8000 });
    const dollars = await make.account('Dollars', { type: 'savings', currency: 'USD', openingBalance: 156.25 });
    const pocket = await make.account('Pocket', { type: 'cash', openingBalance: -30 });
    const card = await make.account('Card', { type: 'credit_card', openingBalance: 1200, interestRate: 0, minimumPayment: 100 });

    const pay = await make.category('Pay', 'income');
    const food = await make.category('Food');
    const fun = await make.category('Fun');
    const home = await make.category('Home');
    const garden = await make.category('Garden', 'expense', { parentId: home.id });
    await api.put(`/api/categories/${food.id}`, { budgetAmount: 400, budgetPeriod: 'monthly' });
    await api.put(`/api/categories/${fun.id}`, { budgetAmount: 80, budgetPeriod: 'monthly' });

    await make.tx(current, before, 1600, 'Old pay', { categoryId: pay.id });
    await make.tx(current, before, -400, 'Old shop', { categoryId: food.id });
    await make.tx(current, today, 2000, 'New pay', { categoryId: pay.id });
    await make.tx(current, today, -300, 'Big shop', { categoryId: food.id });
    await make.tx(current, today, -100, 'Fair', { categoryId: fun.id });
    await make.tx(current, today, -100, 'Seeds', { categoryId: garden.id });
    await make.tx(current, today, -50, 'Who knows');

    const bill = (name, amount, due, more = {}) => api.post('/api/bills', {
        name, amount, accountId: current.id, frequency: 'monthly', dueDay: Number(due.slice(8)), startDate: due, createTransaction: false, ...more,
    });
    await bill('Rent', 700, dates.day(3));
    await bill('Club', 45, dates.day(50), { frequency: 'yearly', dueMonth: Number(dates.day(50).slice(5, 7)) });
    await api.post('/api/recurring-income', { name: 'Wage', amount: 1500, accountId: current.id, frequency: 'monthly', expectedDay: Number(dates.day(4).slice(8)), startDate: dates.day(4) });
    await api.post('/api/savings-goals', { name: 'Trip', targetAmount: 1000, currentAmount: 250 });
    await api.post('/api/projects', { name: 'Shed', categoryId: home.id, totalAmount: 500, startDate: before });
    await api.post('/api/pensions', { name: 'Old age', type: 'workplace', currency: 'GBP', currentBalance: 20000 });
    await api.post('/api/assets', { name: 'House', type: 'real_estate', currency: 'GBP', currentValue: 150000 });
    const portfolio = await api.post('/api/investments', { name: 'Fund', currency: 'GBP' });
    const share = await api.post(`/api/investments/${portfolio.id}/securities`, { name: 'World' });
    await api.post(`/api/investments/${portfolio.id}/transactions`, { type: 'buy', date: before, securityId: share.id, quantity: 100, price: 10 });
    await api.post(`/api/investments/securities/${share.id}/prices`, { date: today, price: 12 });
    await api.post('/api/import-rules', { name: 'Shops', pattern: 'shop', field: 'description', matchType: 'contains', priority: 1 });
    return { current, dollars, pocket, card, food, fun, home, garden, portfolio, share };
};

/** The parts of the dashboard, by the tile's key. */
export const board = (app) => {
    const tile = (key) => app.page.locator(`.dashboard-card[data-widget-id="${key}"], .hero-card[data-widget-id="${key}"]`);
    const it = {
        tile,
        /** What a tile says, white space made single. */
        says: async (key) => (await tile(key).innerText()).replace(/\s+/g, ' ').trim(),
        order: (kind) => app.page.locator(kind === 'hero' ? '.hero-card' : '.dashboard-card').evaluateAll((cards) => cards
            .filter((c) => c.checkVisibility())
            .map((c) => {
                // Tiles in the grid glide to their place, so ask the grid and not the screen
                const { x, y } = c.closest('.grid-stack-item')?.gridstackNode ?? c.getBoundingClientRect();
                return [{ x, y: Math.round(y) }, c.dataset.widgetId];
            })
            .sort(([a], [b]) => a.y - b.y || a.x - b.x)
            .map(([, id]) => id)),
        locked: async () => (await app.page.locator('#add-tiles-dropdown').isHidden()),
        unlock: async () => { if (await it.locked()) { await app.click('#toggle-dashboard-lock-btn'); } },
        lock: async () => { if (!await it.locked()) { await app.click('#toggle-dashboard-lock-btn'); } },
        /** Wait until changes to the dashboard are saved: it holds them back for a moment */
        saved: async () => {
            await app.page.waitForFunction(() => Object.keys(window.budgetApp.dashboardModule._pendingSettings).length === 0);
            await app.settle();
        },
        reload: async () => { await it.saved(); await app.open('dashboard'); },
        /** Put a hidden tile on, from the Add Tiles menu. */
        add: async (key) => {
            if (await tile(key).isVisible()) return;
            const button = app.page.locator(`.add-tile-btn[data-widget-id="${key}"]`);
            if (!await button.isVisible()) await app.click('#add-tiles-btn');
            await button.click();
            await app.settle();
            await app.click('#add-tiles-btn'); // the menu stays open, over the tiles
        },
        /** Press one of the buttons a tile has while the dashboard is unlocked. */
        press: async (key, button) => {
            await tile(key).scrollIntoViewIfNeeded();
            await tile(key).hover();
            await tile(key).locator(`.widget-tile-controls ${button}`).click();
            await app.settle();
        },
        /** Change settings in a tile's own box: { rowCount: '3' } */
        set: async (key, settings) => {
            await it.press(key, '.tile-gear-btn');
            for (const [name, value] of Object.entries(settings)) {
                const box = app.page.locator(`#tile-settings-modal .tile-setting-input[data-setting="${name}"]`);
                const kind = await box.evaluate((e) => (e.tagName === 'SELECT' ? 'select' : e.type));
                if (kind === 'select') await box.selectOption(value);
                else if (kind === 'checkbox') await box.setChecked(value);
                else { await box.fill(value); await box.press('Tab'); }
                await app.settle();
            }
            await app.click('#tile-settings-close');
        },
        /** A chart's labels and first or later set of figures */
        chart: (name, set = 0) => app.page.evaluate(([n, s]) => {
            const { labels, datasets } = window.budgetApp.charts[n].data;
            return { labels: [...labels], data: [...datasets[s].data] };
        }, [name, set]),
    };
    return it;
};
