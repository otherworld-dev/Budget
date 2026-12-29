import { assert, browserTests, dates } from '../lib/app.mjs';
import { BASE } from '../lib/server.mjs';

const app = browserTests('layout', {
    seed: async (api) => {
        await api.post('/api/setup/initialize');
        const account = await api.post('/api/accounts', { name: 'Everyday account', type: 'checking', currency: 'GBP', openingBalance: 1000 });
        for (let i = 0; i < 12; i++) {
            await api.post('/api/transactions', { accountId: account.id, date: dates.day(-i * 9), amount: 10 + i, type: i % 4 ? 'debit' : 'credit', description: `A fairly long description number ${i}`, vendor: 'Some shop' });
        }
        return { account };
    },
});

const VIEWS = ['dashboard', 'accounts', 'transactions', 'categories', 'tags', 'budget', 'import', 'bills', 'transfers', 'rules', 'income',
    'savings-goals', 'projects', 'forecast', 'reports', 'pensions', 'assets', 'investments', 'debt-payoff', 'shared-expenses',
    'exchange-rates', 'sharing', 'settings', 'help'];

app.feature('every page opens from the menu', ['layout.back'], async ({ view, text, page, settle }) => {
    for (const name of VIEWS) {
        await view(name);
        assert.ok((await text(`#${name}-view`)).length > 10, `${name} is empty`);
    }
    await page.goBack();
    await settle();
    assert.ok(await page.locator('#settings-view.active').isVisible(), 'back goes to the page before');
    await page.goForward();
    await settle();
    assert.ok(await page.locator('#help-view.active').isVisible(), 'forward returns');
    await app.open('bills');
    assert.ok(await page.locator('#bills-view.active').isVisible(), 'a link straight to a page works');
});

app.feature('every page fits a phone', ['layout.phone'], async ({ page, settle, $ }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const wide = [];
    try {
        for (const name of VIEWS) {
            const link = $(`#app-navigation li[data-id="${name}"] > a`);
            await $('#budget-nav-toggle').click();
            await page.waitForSelector('#app-navigation.nav-open');
            if (!await link.isVisible()) await $('#app-settings-header .settings-toggle').click();
            await link.click();
            await page.waitForSelector(`#${name}-view.active`, { state: 'attached' });
            await settle();
            const over = await page.evaluate(() => {
                const box = document.getElementById('app-content');
                return Math.max(document.documentElement.scrollWidth - innerWidth, box.scrollWidth - box.clientWidth);
            });
            if (over > 1) wide.push(`${name} by ${over}px`);
        }
    } finally {
        await page.setViewportSize({ width: 1400, height: 950 });
    }
    assert.deepEqual(wide, [], 'pages wider than the phone');
});

app.feature('every page opens in the dark theme', ['layout.dark'], async ({ page, view, api, shot }) => {
    const theme = (id, method) => fetch(`${BASE}/ocs/v2.php/apps/theming/api/v1/theme/${id}/enable`, {
        method, headers: { Authorization: `Basic ${Buffer.from(`${api.user}:${api.password}`).toString('base64')}`, 'OCS-APIRequest': 'true' },
    });
    assert.equal((await theme('dark', 'PUT')).status, 200);
    await app.open('dashboard');
    const unreadable = [];
    for (const name of VIEWS) {
        await view(name);
        // Dark text on the dark background is what a colour that ignores the theme looks like
        const bad = await page.evaluate((id) => {
            const light = (c) => { const m = c.match(/[\d.]+/g).map(Number); return m.length > 3 && m[3] < 0.1 ? null : (0.299 * m[0] + 0.587 * m[1] + 0.114 * m[2]) / 255; };
            const back = (e) => { for (let n = e; n; n = n.parentElement) { const l = light(getComputedStyle(n).backgroundColor); if (l !== null) return l; } return 0; };
            const seen = [];
            for (const e of document.querySelectorAll(`#${id}-view :is(h2,h3,p,label,td,th,button,span)`)) {
                if (!e.checkVisibility() || ![...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())) continue;
                if (Math.abs(light(getComputedStyle(e).color) - back(e)) < 0.15) seen.push(`${e.tagName}.${e.className}: ${e.textContent.trim().slice(0, 30)}`);
            }
            return [...new Set(seen)].slice(0, 5);
        }, name);
        if (bad.length) unreadable.push(`${name}: ${bad.join(' | ')}`);
    }
    await shot('dark-last');
    assert.deepEqual(unreadable, [], 'text that cannot be read in the dark theme');
});
