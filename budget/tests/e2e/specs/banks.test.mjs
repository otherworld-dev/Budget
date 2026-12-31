import { generateKeyPairSync } from 'node:crypto';
import { assert, browserTests, dates } from '../lib/app.mjs';
import { fakeRequests, php, runJob, runQueued } from '../lib/server.mjs';

// The switch for bank sync is the administrator's, so these run as them
const app = browserTests('banks', {
    admin: true,
    seed: async (api) => {
        await api.post('/api/setup/factory-reset', { confirmed: true });
        await api.put('/api/admin/settings', { bankSyncEnabled: false });
        const make = (name, currency) => api.post('/api/accounts', { name, type: 'checking', currency, balance: 0 });
        return { dollars: await make('Dollar account', 'USD'), pounds: await make('Pound account', 'GBP'), euros: await make('Euro account', 'EUR') };
    },
});

const ROWS = [['FAKE BANK COFFEE', 12.5, 'debit'], ['FAKE BANK SALARY', 1500, 'credit'], ['FAKE BANK SUPERMARKET', 45, 'debit']];
const saved = async (account) => (await app.api.get(`/api/transactions?accountId=${account.id}&limit=100`)).transactions
    .map((t) => [t.description, Number(t.amount), t.type]).sort();
const balance = async (account) => Number((await app.api.get(`/api/accounts/${account.id}`)).balance);
const card = (name) => app.$('.bank-connection-card', { hasText: name });

const start = async (provider, name) => {
    await app.view('bank-sync');
    await app.click('#add-bank-connection-btn');
    await app.$('#bank-sync-provider').selectOption(provider);
    await app.$('#bank-sync-name').fill(name);
};
const map = async (name, external, account) => {
    await card(name).locator('.bank-mappings-btn').click();
    const row = app.$('.bank-mapping-row', { hasText: external });
    await row.locator('.mapping-account-select').selectOption(String(account.id));
    await app.toast('Mapping updated');
    await row.locator('.mapping-enabled-checkbox').check();
    await app.toast('Mapping updated');
    await app.settle(); // the card's count follows the message
};
const disconnect = async (name) => {
    await card(name).locator('.bank-disconnect-btn').click();
    await app.confirm();
    await app.toast('Bank disconnected');
    assert.equal(await card(name).count(), 0);
};
/** Follow the link to the bank and approve, the way a person does in the other tab. */
const approveAtBank = async (url) => {
    const bank = await app.page.context().newPage();
    // The stand-in only exists for the server, so the browser is given its page here
    await bank.route(/^https:\/\//, (route) => route.fulfill({ contentType: 'text/html', body: '<h1>Fake bank</h1>' }));
    await bank.goto(url);
    return bank;
};

app.feature('the administrator turns bank sync on', ['settings.admin', 'bank.simplefin'], async ({ $, view, click, toast }) => {
    assert.equal(await $('#bank-sync-nav').isVisible(), false);
    await view('settings');
    await $('#setting-bank-sync-enabled').setChecked(true);
    await toast(/./);
    await app.open('dashboard');
    await view('bank-sync');
    assert.ok(await $('#bank-sync-content').isVisible());
    await click('#add-bank-connection-btn');
    await click('#bank-sync-step1-next');
    assert.match(await app.text('#bank-sync-step1-error'), /./, 'an empty form says what is missing');
    await click('#bank-sync-step-1 .cancel-btn');
});

app.feature('SimpleFIN: a refused token, then connect, map and sync', ['bank.simplefin'], async ({ $, data, click, settle }) => {
    const token = (t) => Buffer.from(`https://beta-bridge.simplefin.org/simplefin/claim/${t}`).toString('base64');
    await start('simplefin', 'My SimpleFIN');
    app.expectHttp(400, '/bank-sync/connections');
    await $('#bank-sync-setup-token').fill(token('fail'));
    await click('#bank-sync-step1-next');
    assert.match(await app.text('#bank-sync-step1-error'), /403/);
    app.expectHttp(400, '/bank-sync/connections');
    await $('#bank-sync-setup-token').fill(Buffer.from('https://example.com/claim/x').toString('base64'));
    await click('#bank-sync-step1-next');
    assert.match(await app.text('#bank-sync-step1-error'), /example\.com/, 'a token for another server is not followed');

    await $('#bank-sync-setup-token').fill(token('good'));
    await click('#bank-sync-step1-next');
    await app.toast('Bank connected');
    await map('My SimpleFIN', 'Fake Current', data.dollars);
    assert.match(await card('My SimpleFIN').innerText(), /1 account\(s\) mapped/);

    await card('My SimpleFIN').locator('.bank-sync-btn').click();
    assert.match(await app.toast('Sync complete'), /3 imported, 0 skipped/);
    assert.deepEqual(await saved(data.dollars), ROWS);
    assert.equal(await balance(data.dollars), 1442.5);
    await card('My SimpleFIN').locator('.bank-sync-btn').click();
    assert.match(await app.toast('Sync complete'), /0 imported, 3 skipped/);

    await card('My SimpleFIN').locator('.include-pending-checkbox').check();
    await app.toast('Pending transactions will be included');
    await card('My SimpleFIN').locator('.bank-sync-btn').click();
    assert.match(await app.toast('Sync complete'), /1 imported/);
    const pending = (await app.api.get(`/api/transactions?accountId=${data.dollars.id}&limit=100`)).transactions.find((t) => t.description === 'FAKE BANK PENDING');
    assert.deepEqual([pending.status, Number(pending.amount)], ['pending', 7.77]);

    // Deleted rows stay deleted, unless the person asks for them again
    const coffee = (await app.api.get(`/api/transactions?accountId=${data.dollars.id}&limit=100`)).transactions.find((t) => t.description === 'FAKE BANK COFFEE');
    await app.api.del(`/api/transactions/${coffee.id}`);
    await card('My SimpleFIN').locator('.bank-sync-btn').click();
    assert.match(await app.toast('Sync complete'), /0 imported/);
    await card('My SimpleFIN').locator('.bank-force-sync-btn').click();
    assert.match(await app.toast('Sync complete'), /1 imported/);
    await settle();
});

app.feature('GoCardless: connect, choose the bank, map and sync', ['bank.gocardless'], async ({ $, data, page, click }) => {
    await start('gocardless', 'My GoCardless');
    app.expectHttp(400, '/gocardless/institutions');
    await $('#bank-sync-secret-id').fill('fail');
    await $('#bank-sync-secret-key').fill('fail');
    await click('#bank-sync-step1-next');
    assert.match(await app.text('#bank-sync-step1-error'), /./);
    await $('#bank-sync-secret-id').fill('id');
    await $('#bank-sync-secret-key').fill('key');
    await click('#bank-sync-step1-next');
    await $('#bank-sync-country').selectOption('FR');
    await $('.bank-institution-tile', { hasText: 'Fake Bank FR' }).waitFor();
    await $('#bank-sync-institution-search').fill('other');
    assert.equal(await $('.bank-institution-tile:visible').count(), 1, 'the search narrows the list');
    await $('#bank-sync-institution-search').fill('');
    await $('.bank-institution-tile', { hasText: 'Fake Bank FR' }).click();
    const tab = page.context().waitForEvent('page');
    await click('#bank-sync-step2-connect');
    await (await tab).close();
    await click('#bank-sync-check-auth');
    assert.match(await app.text('#bank-sync-step3-success'), /1 account\(s\) found/);
    await click('#bank-sync-check-auth');
    await map('My GoCardless', 'GC Current', data.pounds);
    await card('My GoCardless').locator('.bank-sync-btn').click();
    assert.match(await app.toast('Sync complete'), /3 imported/);
    assert.deepEqual(await saved(data.pounds), ROWS);
    assert.equal(await balance(data.pounds), 1442.5);
});

app.feature('Enable Banking: keys, sign in, map and sync', ['bank.enablebanking'], async ({ $, data, page, click }) => {
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
    const id = '11111111-2222-4333-8444-555555555555';
    await start('enablebanking', 'My Enable');
    await app.settle();
    assert.match(await $('#bank-sync-eb-callback-url').inputValue(), /\/apps\/budget\/bank-sync\/callback$/);
    app.expectHttp(400, '/enablebanking/settings');
    await $('#bank-sync-eb-application-id').fill(id);
    await $('#bank-sync-eb-private-key').fill('not a key');
    await click('#bank-sync-step1-next');
    assert.match(await app.text('#bank-sync-step1-error'), /key/i);
    await $('#bank-sync-eb-private-key').fill(privateKey);
    await click('#bank-sync-step1-next');

    const signIn = async () => {
        await $('.bank-institution-tile', { hasText: 'Fake Bank DE' }).click();
        const since = Math.floor(Date.now() / 1000) - 1;
        const tab = page.context().waitForEvent('page');
        await click('#bank-sync-step2-connect');
        await (await tab).close();
        const sent = JSON.parse((await fakeRequests(since)).findLast((r) => r.host === 'api.enablebanking.com' && r.path === '/auth').body);
        const back = await approveAtBank('https://bank.example/');
        await back.goto(`${sent.redirect_url}?code=eb-code&state=${sent.state}`);
        const said = await back.innerText('body');
        await back.goto(`${sent.redirect_url}?code=eb-code&state=${sent.state}`);
        assert.notEqual(await back.innerText('body'), said, 'the same answer cannot be used twice');
        await back.close();
    };
    await signIn();
    await click('#bank-sync-check-auth');
    assert.match(await app.text('#bank-sync-step3-success'), /1 account\(s\) found/);
    await click('#bank-sync-check-auth');
    await map('My Enable', 'EB Current', data.euros);
    await card('My Enable').locator('.bank-sync-btn').click();
    assert.match(await app.toast('Sync complete'), /3 imported/);
    assert.deepEqual(await saved(data.euros), ROWS);
    assert.equal(await balance(data.euros), 1442.5);
    assert.ok(!JSON.stringify(await app.api.get('/api/bank-sync/connections')).includes('PRIVATE KEY'), 'the key never comes back');
});

app.feature('the nightly job syncs, without adding anything twice', ['jobs.bank-sync'], async ({ data }) => {
    const before = await saved(data.pounds);
    const connections = (await app.api.get(`/api/bank-sync/connections`)).length;
    assert.ok(connections >= 1);
    const since = Math.floor(Date.now() / 1000);
    await runJob('BankSyncJob');
    await runQueued('BankSyncConnectionJob');
    assert.ok((await fakeRequests(since)).some((r) => r.host.includes('gocardless')), 'the job asked the bank');
    assert.deepEqual(await saved(data.pounds), before);
});

app.feature('a balance that is off is shown, and matched to the bank on request', ['bank.gocardless'], async ({ $, view, data, click }) => {
    // A payment the bank knows nothing about
    await app.api.post('/api/transactions', { accountId: data.pounds.id, date: dates.day(-2), amount: 42.5, type: 'debit', description: 'Cash' });
    assert.equal(await balance(data.pounds), 1400);
    await view('bank-sync');
    await card('My GoCardless').locator('.bank-sync-btn').click();
    await app.toast('Sync complete');
    await card('My GoCardless').locator('.bank-mappings-btn').click();
    const row = $('.bank-mapping-row', { hasText: 'GC Current' });
    assert.match(await row.innerText(), /1,442\.50[\s\S]*1,400\.00[\s\S]*42\.50/);
    await row.locator('.bank-reconcile-btn').click();
    await app.toast('Balance matched to the bank');
    assert.equal(await balance(data.pounds), 1442.5);
    assert.equal(await row.locator('.bank-reconcile-btn').count(), 0);
});

app.feature('a permission that ran out is given again, and the account stays connected', ['bank.gocardless', 'bank.enablebanking'], async ({ $, page, data, click }) => {
    const find = async (name) => (await app.api.get('/api/bank-sync/connections')).find((c) => c.connection.name === name);
    for (const name of ['My GoCardless', 'My Enable']) {
        const { connection } = await find(name);
        await php(`\\OC::$server->get(\\OCP\\IDBConnection::class)->executeStatement("UPDATE oc_budget_bc SET status = 'expired' WHERE id = ${connection.id}");`);
    }
    await app.open('bank-sync');
    const seen = async (bank) => {
        await $('.bank-institution-tile', { hasText: bank }).click();
        const since = Math.floor(Date.now() / 1000) - 1;
        const tab = page.context().waitForEvent('page');
        await click('#bank-sync-step2-connect');
        await (await tab).close();
        return since;
    };
    const finish = async () => {
        await click('#bank-sync-check-auth');
        assert.match(await app.text('#bank-sync-step3-success'), /1 account\(s\) found/);
        await click('#bank-sync-check-auth');
    };

    await card('My GoCardless').locator('.bank-reauth-btn').click();
    await $('#bank-sync-secret-id').fill('id');
    await $('#bank-sync-secret-key').fill('key');
    await click('#bank-sync-step1-next');
    await $('#bank-sync-country').selectOption('FR');
    await seen('Fake Bank FR');
    await finish();

    await card('My Enable').locator('.bank-reauth-btn').click();
    const since = await seen('Fake Bank DE');
    const sent = JSON.parse((await fakeRequests(since)).findLast((r) => r.host === 'api.enablebanking.com' && r.path === '/auth').body);
    const back = await approveAtBank('https://bank.example/');
    await back.goto(`${sent.redirect_url}?code=eb-code&state=${sent.state}`);
    await back.close();
    await finish();

    for (const [name, account] of [['My GoCardless', data.pounds], ['My Enable', data.euros]]) {
        const { connection, mappings } = await find(name);
        assert.equal(connection.status, 'active', name);
        assert.deepEqual(mappings.map((m) => m.budgetAccountId), [account.id], `${name} keeps its account`);
        await card(name).locator('.bank-sync-btn').click();
        assert.match(await app.toast('Sync complete'), /0 imported/);
    }
});

app.feature('disconnect each bank; its transactions stay', ['bank.disconnect'], async ({ view, data }) => {
    await view('bank-sync');
    for (const name of ['My SimpleFIN', 'My GoCardless', 'My Enable']) if (await card(name).count()) await disconnect(name);
    assert.deepEqual(await app.api.get('/api/bank-sync/connections'), []);
    assert.equal((await saved(data.pounds)).length, 4);
    await app.api.del('/api/bank-sync/enablebanking/settings');
    await app.api.put('/api/admin/settings', { bankSyncEnabled: false });
});

app.feature('only outside addresses can be added as SimpleFIN services', ['settings.admin'], async ({ $, view }) => {
    await view('settings');
    const box = $('#setting-simplefin-hosts');
    app.expectHttp(400, '/api/admin/settings');
    await box.fill('192.168.1.10');
    await box.blur();
    await app.toast(/./);
    assert.deepEqual((await app.api.get('/api/admin/settings')).simplefinHosts, []);
    await box.fill('finance.example.org, example.com');
    await box.blur();
    await app.toast(/./);
    await app.open('settings');
    assert.equal(await box.inputValue(), 'finance.example.org, example.com');
    await app.api.put('/api/admin/settings', { simplefinHosts: '' });
});
