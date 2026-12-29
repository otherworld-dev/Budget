import { assert, browserTests, dates } from '../lib/app.mjs';

const app = browserTests('settings', {
    seed: async (api) => {
        await api.post('/api/setup/initialize');
        const account = await api.post('/api/accounts', { name: 'Main', type: 'checking', currency: 'GBP', balance: 1234.56 });
        await api.post('/api/transactions', { accountId: account.id, date: '2026-03-04', amount: 1234.5, type: 'debit', description: 'Dated row' });
        return { account };
    },
});

/** Change one setting the way a person does, and wait until it is saved. */
const set = async (id, value) => {
    const box = app.$(`#setting-${id}`);
    if (await shown(id) === value) return;
    const saved = app.page.waitForResponse((r) => r.url().includes('/api/settings') && r.request().method() !== 'GET');
    if (typeof value === 'boolean') {
        await box.setChecked(value, { force: true });
    } else if (await box.evaluate((e) => e.tagName) === 'SELECT') await box.selectOption(value);
    else { await box.fill(value); await box.blur(); }
    assert.ok((await saved).ok());
    await app.settle();
};
const shown = async (id) => app.$(`#setting-${id}`).evaluate((e) => (e.type === 'checkbox' ? e.checked : e.value));

app.feature('every choice is kept after a reload', ['settings.general', 'settings.notifications'], async ({ view }) => {
    await view('settings');
    const choices = {
        'default-currency': 'GBP', 'budget-period': 'weekly', 'budget-start-day': '5', 'budget-from-bills': false, 'budget-bills-on-top': true,
        'report-month-grouping': 'budget', 'date-format': 'd/m/Y', 'first-day-of-week': '1', 'amount-color-scheme': 'colorblind',
        'export-default-format': 'pdf', 'bill-match-window-days': '5', 'budget-alert-threshold': '70',
        'digest-enabled': true, 'digest-frequency': 'monthly', 'digest-email-enabled': true, 'report-email-enabled': true, 'report-files-enabled': true,
    };
    for (const box of ['notification-budget-alert', 'notification-forecast-warning', 'notification-runway-alert', 'anomaly-alerts-enabled', 'import-auto-apply-rules']) {
        choices[box] = !await shown(box);
    }
    for (const [id, value] of Object.entries(choices)) await set(id, value);
    await app.open('settings');
    for (const [id, value] of Object.entries(choices)) assert.equal(await shown(id), value, id);
});

app.feature('dates, numbers and colours show as chosen', ['settings.general'], async ({ $, view }) => {
    await view('settings');
    await set('number-format-decimal-sep', ',');
    await set('number-format-thousands-sep', '.');
    assert.match(await app.text('#number-format-preview'), /1\.234,56/);
    await view('transactions');
    const row = $('#transactions-view tbody tr', { hasText: 'Dated row' });
    assert.match(await row.innerText(), /04\/03\/2026[\s\S]*1\.234,50/);
    await view('settings');
    await set('amount-color-scheme', 'custom');
    await $('#amount-color-light-negative').fill('#123456');
    await $('#amount-color-light-negative').blur();
    await app.settle();
    await app.open('transactions');
    const colour = await row.locator('.amount, .transaction-amount').first().evaluate((e) => getComputedStyle(e).color);
    assert.equal(colour, 'rgb(18, 52, 86)');
});

app.feature('reset puts every setting back and keeps the data', ['settings.reset'], async ({ view, click, data }) => {
    await view('settings');
    await click('#reset-settings-btn');
    await app.confirm(false);
    assert.equal(await shown('date-format'), 'd/m/Y', 'cancel changes nothing');
    await click('#reset-settings-btn');
    await app.confirm();
    await app.open('settings');
    assert.equal(await app.$('.budget-dialog').count(), 0, 'the release notes do not pop up again');
    assert.equal(await shown('date-format'), 'Y-m-d');
    assert.equal(await shown('budget-period'), 'monthly');
    assert.equal(await shown('digest-enabled'), false);
    assert.equal((await app.api.get(`/api/accounts/${data.account.id}`)).name, 'Main');
});

app.feature('help page, help panel, shortcuts and system info', ['help.pages'], async ({ $, view, click, page }) => {
    await view('help');
    assert.ok(await $('#help-docs-grid a, #help-docs-grid button').count() > 15);
    for (const link of await $('#help-docs-grid a').evaluateAll((all) => all.map((a) => a.href))) assert.match(link, /^https:\/\/budget\.otherworld\.dev\/docs\/[a-z-]+\.html/);
    await click('#help-whats-new-btn');
    assert.match(await app.confirm(), /3\.\d+\.\d+/);
    await $('#system-info-content', { hasText: 'Nextcloud' }).waitFor();
    await click('#help-view-shortcuts-btn');
    await page.keyboard.press('Escape');
    assert.match(await $('#quick-add-url').evaluate((e) => e.value ?? e.textContent), /\/apps\/budget\/quick-add/);
    await view('budget');
    await click('#help-fab');
    assert.match(await app.text('#help-panel'), /budget/i);
});
