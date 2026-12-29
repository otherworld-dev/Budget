import { assert, browserTests, dates } from '../lib/app.mjs';
import { BASE } from '../lib/server.mjs';

const WIDGETS = '/ocs/v2.php/apps/dashboard/api/v2/widget-items?format=json&widgets[]=budget-overview&widgets[]=budget-upcoming-bills';

const app = browserTests('nextcloud', {
    seed: async (api) => {
        await api.post('/api/setup/initialize');
        await api.put('/api/settings', { default_currency: 'GBP' });
        const account = await api.post('/api/accounts', { name: 'Main', type: 'checking', currency: 'GBP', balance: 500 });
        await api.post('/api/transactions', { accountId: account.id, date: dates.day(-3), amount: 12.5, type: 'debit', description: 'Zebra feed & hay' });
        await api.post('/api/transactions', { accountId: account.id, date: dates.day(-2), amount: 3, type: 'debit', description: 'Something else' });
        await api.post('/api/bills', { name: 'Stable rent', amount: 45, accountId: account.id, frequency: 'monthly', createTransaction: false, startDate: dates.day(6), dueDay: Number(dates.day(6).slice(8)) });
        return { account };
    },
});

app.feature('unified search finds a transaction and opens the list on it', ['nextcloud.search'], async ({ page, $ }) => {
    const find = async (term) => (await app.api.get(`/ocs/v2.php/search/providers/budget-transactions/search?term=${encodeURIComponent(term)}&format=json`)).ocs.data;
    const { entries } = await find('zebra feed');
    assert.deepEqual(entries.map((e) => e.title), ['Zebra feed & hay']);
    assert.match(entries[0].subline, /-12\.50/);
    assert.equal((await find('nothing like it')).entries.length, 0);
    await page.goto('about:blank');
    await page.goto(new URL(entries[0].resourceUrl, BASE).href.replace(/^https?:\/\/[^/]+/, BASE));
    await $('#transactions-view tbody tr', { hasText: 'Zebra feed & hay' }).waitFor();
    await app.settle();
    assert.equal(await $('#transactions-view tbody tr', { hasText: 'Something else' }).count(), 0);
});

app.feature('both widgets show on the Nextcloud dashboard', ['dashboard.widgets'], async ({ page }) => {
    const { data } = (await app.api.get(WIDGETS)).ocs;
    const text = (id) => JSON.stringify(data[id]?.items ?? null);
    const ids = Object.keys(data).filter((id) => id.startsWith('budget'));
    assert.equal(ids.length, 2, Object.keys(data).join());
    const all = ids.map(text).join();
    assert.match(all, /484\.50/);
    assert.match(all, /Stable rent/);
    await app.api.post('/ocs/v2.php/apps/dashboard/api/v3/layout?format=json', { layout: ids });
    await page.goto(`${BASE}/index.php/apps/dashboard/`);
    await page.getByText('Stable rent').first().waitFor();
    await page.getByText(/484\.50/).first().waitFor();
});

app.feature('a new user sees the widgets say there is nothing yet', ['dashboard.widgets'], async () => {
    await app.api.post('/api/setup/factory-reset', { confirmed: true });
    const { data } = (await app.api.get(WIDGETS)).ocs;
    const said = Object.entries(data).filter(([id]) => id.startsWith('budget')).map(([, w]) => w.emptyContentMessage);
    assert.deepEqual(said.sort(), ['No accounts yet', 'No upcoming bills']);
});
