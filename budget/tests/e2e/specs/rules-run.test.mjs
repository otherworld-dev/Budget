/** Rules at work: every action on existing transactions, one rule, a group, all of them, and on an import. */
import { assert, browserTests, dates } from '../lib/app.mjs';
import { balance, ledger, wizard } from './import-help.mjs';

const d = (n) => dates.day(-n);
const app = browserTests('rules-run', {
    seed: async (api) => {
        const account = (name) => api.post('/api/accounts', { name, type: 'checking', currency: 'GBP', balance: 100 });
        const category = (name, type = 'expense') => api.post('/api/categories', { name, type });
        return {
            main: await account('Main'), other: await account('Other'), file: await account('From files'),
            food: await category('Food'), fun: await category('Fun'), pay: await category('Pay', 'income'),
            tag: await api.post('/api/tags/global', { name: 'Checked', color: '#336699' }),
        };
    },
});
const it = wizard(app);
const tx = (account, day, amount, description, more = {}) => app.api.post('/api/transactions', {
    accountId: account.id, date: d(day), type: amount < 0 ? 'debit' : 'credit', amount: Math.abs(amount), description, ...more,
});
const get = async (t) => ({ ...await app.api.get(`/api/transactions/${t.id}`) });
const action = (index, part) => app.$(`#rule-modal .action-${part}[data-index="${index}"]`);
/** Build a rule for descriptions holding `word`, and press Run Rule Now */
const runNew = async (name, word, actions) => {
    await app.view('rules');
    await app.click('#rules-add-btn');
    await app.$('#rule-name').fill(name);
    await app.$('#rule-modal .condition-pattern').first().fill(word);
    for (const [index, [type, parts]] of actions.entries()) {
        await app.$('#add-action-type').selectOption(type);
        for (const [part, value] of Object.entries(parts)) {
            const box = action(index, part).first();
            const tag = await box.evaluate((el) => (el.type === 'radio' ? 'RADIO' : el.tagName));
            if (tag === 'RADIO') await app.$(`#rule-modal .action-value[data-index="${index}"][value="${value}"]`).check();
            else if (tag === 'SELECT') await box.selectOption(String(value));
            else await box.fill(value);
        }
    }
};
const runNow = async () => {
    await app.$('#run-rule-now-btn').click();
    const said = await app.toast(/Rule applied|No transactions were updated|Failed/);
    await app.settle();
    return said;
};
const close = () => app.click('#rule-modal .cancel-btn');
const rule = (name, pattern, actions, more = {}) => app.api.post('/api/import-rules', {
    name, schemaVersion: 2, priority: 5, applyOnImport: true, stopProcessing: false, ...more,
    criteria: { version: 2, root: { operator: 'AND', conditions: [{ type: 'condition', field: 'description', matchType: 'contains', pattern, negate: false }] } },
    actions: { version: 2, stopProcessing: more.stopProcessing ?? false, actions: actions.map((a) => ({ behavior: 'always', priority: 50, ...a })) },
});
const clear = async () => { for (const r of await app.api.get('/api/import-rules')) await app.api.del(`/api/import-rules/${r.id}`); };

app.feature('set category, payee, description, notes, tags, reference and forecast', ['rules.create', 'rules.run'], async ({ api, data, text, shot }) => {
    const filled = await tx(data.main, 5, -12, 'ALPHA one', { vendor: 'Kept', notes: 'first', reference: 'old' });
    const empty = await tx(data.main, 4, -13, 'ALPHA two');
    const outside = await tx(data.main, 4, -14, 'BETA');
    await runNew('Alpha', 'alpha', [['set_category', { value: data.food.id }], ['set_vendor', { value: 'Shop', behavior: 'if_empty' }], ['set_description', { value: 'Weekly shop' }],
        ['set_notes', { value: 'second', behavior: 'append', separator: ' / ' }], ['add_tags', { behavior: 'merge' }], ['set_reference', { value: 'NEW' }], ['set_forecast_exclude', { value: 'true' }]]);
    await app.$(`#rule-modal .tag-select[data-tag-id="${data.tag.id}"]`).check();
    assert.match(await runNow(), /Rule applied: 2 transactions updated/);
    assert.equal(await text('#rule-run-success-count'), '2');
    await shot('ran');
    await close();
    const seen = async (t) => { const r = await get(t); return [r.categoryId, r.vendor, r.description, r.notes, r.reference, Boolean(r.excludedFromForecast)]; };
    assert.deepEqual(await seen(filled), [data.food.id, 'Kept', 'Weekly shop', 'first / second', 'NEW', true]);
    assert.deepEqual(await seen(empty), [data.food.id, 'Shop', 'Weekly shop', 'second', 'NEW', true]);
    for (const [t, tags] of [[filled, ['Checked']], [outside, []]]) assert.deepEqual((await api.get(`/api/transactions/${t.id}/tags`)).map((x) => x.name), tags);
    assert.deepEqual((await seen(outside)).slice(0, 3), [null, '', 'BETA'].map((v, i) => (i === 1 ? outside.vendor ?? null : v)));
    await clear();
});

app.feature('regex replace, change case and replace text', ['rules.create', 'rules.run'], async ({ data }) => {
    const t = await tx(data.main, 5, -20, 'CARD PAYMENT TO TESCO STORES 2231 ON 12 SEP', { notes: 'AMZN and AMZN, not Amzn' });
    const other = await tx(data.main, 5, -21, 'CARD REFUND');
    await runNew('Tidy', 'card', [['regex_replace', { field: 'description', target: 'vendor', pattern: '^CARD PAYMENT TO (.+?) \\d+ ON .*$', replacement: '$1' }],
        ['change_case', { field: 'vendor', mode: 'title' }], ['replace_text', { field: 'notes', find: 'AMZN', replace: 'Amazon' }]]);
    await runNow();
    await close();
    const after = await get(t);
    assert.deepEqual([after.vendor, after.notes, after.description], ['Tesco Stores', 'Amazon and Amazon, not Amzn', t.description]);
    assert.equal((await get(other)).vendor || '', '', 'a pattern that does not match leaves the target alone');
    await clear();
});

app.feature('set account and type move the money', ['rules.create', 'rules.run'], async ({ api, data }) => {
    const [a, b] = [await balance(api, data.main), await balance(api, data.other)];
    const t = await tx(data.main, 3, -40, 'GAMMA');
    await runNew('Move', 'gamma', [['set_account', { value: data.other.id }], ['set_type', { value: 'income' }]]);
    await runNow();
    await close();
    const after = await get(t);
    assert.deepEqual([after.accountId, after.type, Number(after.amount)], [data.other.id, 'credit', 40]);
    assert.deepEqual([await balance(api, data.main), await balance(api, data.other)], [a, b + 40]);
    await clear();
});

app.feature('auto-link as transfer finds the other side', ['rules.create', 'rules.run'], async ({ data }) => {
    const out = await tx(data.main, 6, -77.7, 'Pot move');
    const into = await tx(data.other, 5, 77.7, 'From main');
    await runNew('Link', 'pot move', [['link_transfer', {}]]);
    await runNow();
    await close();
    assert.equal((await get(out)).linkedTransactionId, into.id);
    assert.equal((await get(into)).linkedTransactionId, out.id);
    await clear();
});

app.feature('one rule from the list, and a whole group', ['rules.run'], async ({ data, view, $, click, toast, confirm }) => {
    const plain = await tx(data.main, 3, -1, 'DELTA plain');
    const filed = await tx(data.main, 3, -2, 'DELTA filed', { categoryId: data.fun.id });
    await rule('Delta', 'delta', [{ type: 'set_category', value: data.food.id }], { groupName: 'Set' });
    await rule('Delta notes', 'delta', [{ type: 'set_notes', value: 'by group', behavior: 'replace' }], { groupName: 'Set' });
    await app.open('rules');
    await view('rules');
    // The message counts every transaction the rule was applied to
    const run = async (uncategorized, updated) => {
        await $('#rules-list tr.rule-row', { hasText: 'Food' }).locator('.rule-run-btn').click();
        await $('#run-rule-uncategorized-only').setChecked(uncategorized);
        await click('#run-rule-confirm-btn');
        assert.match(await toast(/Rule applied/), new RegExp(`${updated} transaction`));
    };
    await run(true, 1);
    assert.deepEqual([(await get(plain)).categoryId, (await get(filed)).categoryId], [data.food.id, data.fun.id]);
    await run(false, 2);
    assert.equal((await get(filed)).categoryId, data.food.id);
    await $('.group-run-btn').click();
    assert.match(await confirm(), /Run 2 active rules in group "Set"/);
    await toast(/Group applied/);
    assert.equal((await get(plain)).notes, 'by group');
    await clear();
});

app.feature('all rules: higher priority first, only where asked', ['rules.run'], async ({ api, data, view, $, click, setDate, confirm, toast, text, shot }) => {
    const near = await tx(data.main, 2, -5, 'EPSILON near');
    const far = await tx(data.main, 40, -6, 'EPSILON far');
    const elsewhere = await tx(data.other, 2, -7, 'EPSILON elsewhere');
    const split = await tx(data.main, 2, -30, 'EPSILON split');
    await api.post(`/api/transactions/${split.id}/splits`, { splits: [{ amount: 10, categoryId: data.fun.id, description: 'a' }, { amount: 20, categoryId: data.fun.id, description: 'b' }] });
    await rule('Low', 'epsilon', [{ type: 'set_category', value: data.fun.id }, { type: 'set_reference', value: 'low' }], { priority: 1 });
    await rule('High', 'epsilon near', [{ type: 'set_category', value: data.food.id }], { priority: 9 });
    const off = await rule('Off', 'epsilon', [{ type: 'set_vendor', value: 'never' }], { priority: 99 });
    await api.put(`/api/import-rules/${off.id}`, { active: false });
    await app.open('rules');
    await view('rules');
    const all = async () => { await $('#execute-apply-rules-btn').click(); await confirm(); await toast(/Rules applied/); };
    await click('#apply-rules-btn');
    await $('#apply-account-filter').selectOption(String(data.main.id));
    await setDate('#apply-date-start', d(10));
    await setDate('#apply-date-end', d(0));
    await $('#apply-uncategorized-only').uncheck();
    await all();
    assert.ok(Number(await text('#result-success-count')) >= 2);
    await shot('all');
    const seen = async (t) => { const r = await get(t); return [r.categoryId, r.reference ?? '', r.vendor === 'never']; };
    // The lower rule still sets what the higher one left alone
    assert.deepEqual(await seen(near), [data.food.id, 'low', false]);
    assert.deepEqual(await seen(split), [null, 'low', false], 'a split keeps its parts\' categories');
    assert.deepEqual(await seen(far), [null, '', false]);
    assert.deepEqual(await seen(elsewhere), [null, '', false]);
    assert.deepEqual((await api.get(`/api/transactions/${split.id}/splits`)).map((s) => s.categoryId), [data.fun.id, data.fun.id]);
    await click('#apply-rules-modal .cancel-btn');
    await clear();
});

app.feature('stop after this rule', ['rules.run', 'rules.on-import'], async ({ api, data }) => {
    await rule('First', 'zeta', [{ type: 'set_vendor', value: 'One' }], { priority: 9, stopProcessing: true });
    await rule('Then', 'zeta', [{ type: 'set_reference', value: 'two' }], { priority: 1 });
    await it.import('zeta.csv', `Date,Description,Amount\n${d(20)},Zeta shop,-1.00\n`, 'From files');
    assert.deepEqual(await ledger(api, data.file, (t) => `${t.vendor}|${t.reference ?? ''}`), [`${d(20)} -1.00 One|`]);
    await clear();
});

app.feature('rules run on an import, and only those that should', ['rules.on-import'], async ({ api, data, $ }) => {
    const before = await ledger(api, data.file);
    await rule('Filed', 'tesco', [{ type: 'set_category', value: data.food.id }, { type: 'set_description', value: 'Groceries' }]);
    await rule('Not on import', 'tesco', [{ type: 'set_notes', value: 'manual only', behavior: 'replace' }], { applyOnImport: false });
    const off = await rule('Off', 'tesco', [{ type: 'set_vendor', value: 'never' }]);
    await api.put(`/api/import-rules/${off.id}`, { active: false });
    await api.post('/api/import-rules', {
        name: 'By source', schemaVersion: 2, priority: 5, applyOnImport: true, stopProcessing: false,
        criteria: { version: 2, root: { operator: 'AND', conditions: [{ type: 'condition', field: 'source', matchType: 'equals', pattern: 'CSV Import', negate: false }] } },
        actions: { version: 2, stopProcessing: false, actions: [{ type: 'set_reference', value: 'csv', behavior: 'always', priority: 50 }] },
    });
    const file = `Date,Description,Amount\n${d(8)},TESCO 1,-10.00\n${d(7)},TESCO 2,-20.00\n${d(6)},Bus,-3.00\n`;
    const show = (t) => `${t.description}|${t.categoryId === data.food.id ? 'Food' : ''}|${t.vendor ?? ''}|${t.notes ?? ''}|${t.reference ?? ''}`;
    const fresh = async () => (await ledger(api, data.file, show)).filter((r) => !before.includes(r) && !r.includes('|One|'));
    const open = async (name, on) => { await it.choose(name, file); await $('#apply-rules').setChecked(on); await it.next(); await it.into('From files'); };

    await open('t.csv', false);
    assert.deepEqual((await it.counts())[3], 0, 'unticked, nothing is filed');
    await app.click('#cancel-import-btn');
    await open('t.csv', true);
    assert.deepEqual(await it.counts(), [3, 3, 0, 2]);
    assert.deepEqual((await it.preview()).map((r) => [r[1], r.at(-2)]), [['Groceries', 'Food'], ['Groceries', 'Food'], ['Bus', 'Uncategorized']]);
    await it.run();
    const filed = [`${d(8)} -10.00 Groceries|Food|||csv`, `${d(7)} -20.00 Groceries|Food|||csv`, `${d(6)} -3.00 Bus||||csv`];
    assert.deepEqual(await fresh(), filed);

    // The rules changed the text, the file is still known
    await open('t.csv', true);
    assert.deepEqual(await it.counts(), [3, 0, 3, 0].map((n, i, all) => (i === 3 ? 2 : all[i])));
    await it.run();
    assert.deepEqual(await fresh(), filed);
    await clear();
});
