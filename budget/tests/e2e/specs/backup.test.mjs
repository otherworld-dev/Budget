import { assert, browserTests, dates } from '../lib/app.mjs';
import { occ, php } from '../lib/server.mjs';

const app = browserTests('backup', {
    others: ['friend'],
    seed: async (api, ctx) => {
        const said = await occ('budget:seed-demo', '--owner', api.user, '--recipient', ctx.as('friend').user, '--base-currency', 'GBP');
        await api.post('/api/import-rules', { name: 'A rule', pattern: 'shop', field: 'description', matchType: 'contains', priority: 7 });
        await api.post('/api/shared/contacts', { name: 'Sam', email: 'sam@example.org' });
        return { said };
    },
});

/** What the person has, without the ids, which a restore gives anew. */
const everything = async () => {
    const lists = {};
    for (const [name, path, pick] of [
        ['accounts', '/api/accounts', (a) => [a.name, a.type, a.currency, Number(a.balance).toFixed(2)]],
        ['categories', '/api/categories', (c) => [c.name, c.type, c.budgetAmount && Number(c.budgetAmount), c.icon, c.color]],
        ['bills', '/api/bills', (b) => [b.name, Number(b.amount), b.frequency, b.nextDueDate, b.isTransfer]],
        ['income', '/api/recurring-income', (i) => [i.name, Number(i.amount), i.frequency]],
        ['goals', '/api/savings-goals', (g) => [g.name, Number(g.targetAmount), Number(g.currentAmount)]],
        ['rules', '/api/import-rules', (r) => [r.name, r.priority, r.active]],
        ['pensions', '/api/pensions', (p) => [p.name, p.type, Number(p.currentBalance)]],
        ['assets', '/api/assets', (a) => [a.name, a.type, Number(a.currentValue)]],
        ['contacts', '/api/shared/contacts', (c) => [c.name, c.email]],
        ['tags', '/api/tag-sets', (s) => [s.name, (s.tags || []).map((t) => t.name).sort()]],
    ]) {
        const mine = (await app.api.get(path)).filter((row) => !row._shared && !row.isShared && !row.sharedBy);
        lists[name] = mine.map((row) => JSON.stringify(pick(row))).sort();
    }
    const rows = [];
    for (let page = 1; ; page++) {
        const got = await app.api.get(`/api/transactions?limit=100&page=${page}`);
        rows.push(...got.transactions);
        if (rows.length >= got.total || !got.transactions.length) break;
    }
    lists.transactions = rows.map((t) => JSON.stringify([t.date, t.description, Number(t.amount), t.type, t.accountName, t.categoryName, t.status, !!t.isSplit, !!t.linkedTransactionId])).sort();
    return lists;
};

let before;
let zip;

app.feature('seed-demo fills an empty budget', ['occ.commands'], async ({ data }) => {
    before = await everything();
    assert.match(data.said, /./);
    for (const name of ['accounts', 'categories', 'bills', 'income', 'goals', 'pensions', 'assets', 'tags', 'transactions']) assert.ok(before[name].length > 0, `the demo has ${name}`);
    await assert.rejects(occ('budget:seed-demo', '--owner', app.user, '--recipient', app.as('friend').user), 'it does not add to a budget in use');
});

app.feature('export everything', ['settings.backup'], async ({ view }) => {
    await view('settings');
    zip = await app.download('#migration-export-btn');
    assert.match(zip.name, /\.zip$/);
    assert.equal(zip.body.subarray(0, 2).toString(), 'PK');
});

app.feature('factory reset deletes it all, once DELETE is typed', ['settings.factory-reset'], async ({ $, view, click }) => {
    await view('settings');
    await click('#factory-reset-btn');
    await $('#factory-reset-confirm-input').fill('delete');
    assert.ok(await $('#factory-reset-confirm-btn').isDisabled());
    await $('#factory-reset-confirm-input').fill('DELETE');
    await click('#factory-reset-confirm-btn');
    await app.toast('Factory reset completed');
    const after = await everything();
    assert.deepEqual(Object.fromEntries(Object.entries(after).filter(([, list]) => list.length)), {});
    const left = JSON.parse(await php(`
        $db = \\OC::$server->get(\\OCP\\IDBConnection::class); $left = [];
        foreach ($db->executeQuery("SELECT table_name FROM information_schema.columns WHERE column_name = 'user_id' AND table_name LIKE 'oc_budget_%'")->fetchAll() as $t) {
            $n = $db->executeQuery('SELECT COUNT(*) AS n FROM ' . $t['table_name'] . ' WHERE user_id = ?', ['${app.user}'])->fetchOne();
            if ($n > 0) $left[$t['table_name']] = (int)$n;
        }
        echo json_encode((object)$left);`));
    delete left.oc_budget_settings;
    delete left.oc_budget_audit_log;
    assert.deepEqual(left, {}, 'rows a reset left behind');
});

app.feature('a file that is not a backup is refused', ['settings.backup'], async ({ $ }) => {
    await app.open('settings');
    app.expectHttp(400, '/migration/preview');
    await $('#migration-file-input').setInputFiles({ name: 'notes.zip', mimeType: 'application/zip', buffer: Buffer.from('not a zip') });
    await app.toast(/./);
});

app.feature('restore brings everything back the same', ['settings.backup'], async ({ $, click }) => {
    await app.open('settings');
    await $('#migration-file-input').setInputFiles({ name: zip.name, mimeType: 'application/zip', buffer: zip.body });
    await $('#migration-preview').waitFor();
    assert.equal(Number(await app.text('#preview-transactions')), before.transactions.length);
    assert.equal(Number(await app.text('#preview-accounts')), before.accounts.length);
    await click('#migration-confirm-btn');
    if (await $('.budget-dialog').count()) await app.confirm();
    await $('#migration-result').waitFor({ timeout: 60000 });
    assert.deepEqual(await everything(), before);
    await click('#migration-done-btn');
    await app.open('accounts');
    for (const name of before.accounts.map((a) => JSON.parse(a)[0])) assert.match(await app.text('#accounts-view'), new RegExp(name.replace(/[^\w ]/g, '.')));
});

app.feature('recalculate puts a wrong balance right', ['settings.repair'], async ({ view, click }) => {
    const account = (await app.api.get('/api/accounts'))[0];
    await php(`\\OC::$server->get(\\OCP\\IDBConnection::class)->executeStatement('UPDATE oc_budget_accounts SET balance = balance + 77 WHERE id = ?', [${account.id}]);`);
    await view('settings');
    await click('#recalculate-balances-btn');
    await app.toast('Recalculated 1 of');
    assert.equal(Number((await app.api.get(`/api/accounts/${account.id}`)).balance), Number(account.balance));
    await click('#recalculate-balances-btn');
    await app.toast('All account balances are correct');
});

app.feature('repair finds a doubled bill payment; ignore it, bring it back, delete it', ['settings.repair'], async ({ $, view, click }) => {
    const account = (await app.api.get('/api/accounts')).find((a) => a.type === 'checking');
    const bill = await app.api.post('/api/bills', { name: 'Doubled bill', amount: 31.31, frequency: 'monthly', accountId: account.id, dueDay: 1 });
    // Paid in the app, then typed in by hand as well
    await app.api.post(`/api/bills/${bill.id}/paid`, { recordPayment: true });
    const twins = async () => (await app.api.get(`/api/transactions?accountId=${account.id}&search=Doubled&limit=100`)).transactions.filter((t) => t.date <= dates.today());
    const [paid] = await twins();
    await app.api.post('/api/transactions', { accountId: account.id, date: paid.date, amount: 31.31, type: 'debit', description: 'Doubled bill', vendor: 'Doubled bill' });
    assert.equal((await twins()).length, 2);
    const scan = async () => { await view('settings'); await click('#repair-data-btn'); await $('#repair-data-modal').waitFor(); };
    await scan();
    const item = $('#repair-data-modal .repair-item', { hasText: 'Doubled bill' });
    await item.locator('.repair-item-ignore').click();
    await app.settle();
    await app.open('settings');
    await scan();
    assert.equal(await item.locator('.repair-dup-checkbox').count(), 0, 'ignored rows are not offered for deleting');
    await item.locator('.repair-item-unignore').evaluate((e) => { e.closest('details')?.setAttribute('open', ''); e.click(); });
    await app.settle();
    await item.locator('.repair-dup-checkbox').check();
    await $('#repair-data-modal button.primary, #repair-data-modal .primary').first().click();
    if (await $('.budget-dialog').count()) await app.confirm();
    await app.settle();
    assert.equal((await twins()).length, 1);
});
