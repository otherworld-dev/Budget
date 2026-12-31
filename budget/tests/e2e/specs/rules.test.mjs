/** Building rules: what each criterion matches, the editor, JSON, export and import. */
import { assert, browserTests, dates } from '../lib/app.mjs';

const d = (n) => dates.day(-n);
const app = browserTests('rules', {
    seed: async (api) => {
        const account = (name, type) => api.post('/api/accounts', { name, type, currency: 'GBP', balance: 0 });
        const current = await account('Current', 'checking');
        const card = await account('Card', 'credit_card');
        const tx = (a, day, type, amount, description, more = {}) => api.post('/api/transactions', { accountId: a.id, date: d(day), type, amount, description, ...more });
        await tx(current, 10, 'debit', 10, 'AMZN Marketplace', { vendor: 'Amazon', reference: 'R-100', notes: 'gift' });
        await tx(current, 8, 'debit', 60, 'Prime video', { vendor: 'Amazon' });
        await tx(card, 6, 'debit', 25.5, 'Tesco Stores 2231', { vendor: 'Tesco' });
        await tx(current, 4, 'credit', 2000, 'Salary', { vendor: 'Employer' });
        await tx(card, 2, 'credit', 60, 'Refund for prime');
        return { current, card, food: await api.post('/api/categories', { name: 'Food', type: 'expense' }) };
    },
});

/** A part of the condition at "0" or, in a group, "1,0" */
const inTree = (path) => path.split(',').filter(Boolean).flatMap((i) => ['conditions', i]).join('.');
const at = (path, part) => app.$(`#rule-modal .condition-${part}[data-path="${inTree(path)}"]`);
/** Fill one condition of the builder */
const when = async (path, field, match, pattern, negate = false) => {
    await at(path, 'field').selectOption(field);
    await at(path, 'match-type').selectOption(match);
    const box = at(path, 'pattern');
    if (await box.evaluate((el) => el.tagName) === 'SELECT') await box.selectOption(String(pattern));
    else await box.fill(pattern);
    await at(path, 'negate').setChecked(negate);
};
const preview = async () => {
    await app.click('#preview-rule-btn');
    return app.$('#rule-preview-table tbody tr').evaluateAll((rows) => rows.filter((r) => r.cells.length > 1).map((r) => [...r.cells].map((c) => c.innerText.trim())));
};
const matched = async () => (await preview()).map((r) => r[1]).sort();
const rules = () => app.api.get('/api/import-rules');
const add = async () => { await app.click('#rules-add-btn'); await app.$('#rule-modal').waitFor(); };
const save = () => app.click('#rule-modal button[type="submit"]');
const row = (name) => app.$('#rules-list tr.rule-row', { hasText: name });

app.feature('every criterion matches what it says', ['rules.create', 'rules.preview'], async ({ data, view, click, text, shot }) => {
    await view('rules');
    await add();
    if (!await at('0', 'field').count()) await click('#rule-modal .btn-add-condition');
    const [amzn, prime, tesco, salary, refund] = ['AMZN Marketplace', 'Prime video', 'Tesco Stores 2231', 'Salary', 'Refund for prime'];
    const range = (min, max) => JSON.stringify({ min, max });
    for (const [field, match, pattern, expected, not] of [
        ['description', 'contains', 'prime', [prime, refund]], ['description', 'starts_with', 'prime', [prime]], ['description', 'ends_with', 'PRIME', [refund]],
        ['description', 'equals', 'salary', [salary]], ['description', 'regex', '^tesco|\\d{4}$', [tesco]], ['description', 'regex', '/^prime/', []],
        ['vendor', 'equals', 'Amazon', [amzn, prime]], ['vendor', 'equals', 'Amazon', [refund, salary, tesco], true], ['reference', 'starts_with', 'R-1', [amzn]], ['notes', 'contains', 'gift', [amzn]],
        ['amount', 'equals', '25.50', [tesco]], ['amount', 'greater_than', '60', [salary]], ['amount', 'less_than', '25.50', [amzn]], ['amount', 'between', range(10, 60), [amzn, prime, tesco, refund]], ['amount', 'between', range(0, 10), [amzn]],
        ['type', 'equals', 'credit', [salary, refund]], ['type', 'equals', 'debit', [amzn, prime, tesco]],
        ['date', 'equals', d(6), [tesco]], ['date', 'before', d(8), [amzn]], ['date', 'after', d(4), [refund]], ['date', 'between', range(d(8), d(4)), [prime, tesco, salary]],
        ['account', 'equals', data.card.id, [tesco, refund]], ['account', 'equals', data.card.id, [amzn, prime, salary], true], ['account_type', 'equals', 'credit_card', [tesco, refund]],
        ['source', 'contains', 'OFX Import', []],
    ]) {
        await when('0', field, match, pattern, not);
        assert.deepEqual(await matched(), [...expected].sort(), `${not ? 'not ' : ''}${field} ${match} ${pattern}`);
        assert.equal(await text('#rule-preview-count'), String(expected.length));
    }
    await when('0', 'description', 'contains', 'e');
    await shot('preview');
    await click('#rule-modal .cancel-btn');
    assert.deepEqual(await rules(), [], 'a preview saves nothing');
});

app.feature('the preview shows money out as money out', ['rules.preview'], async ({ view, click }) => {
    await view('rules');
    await add();
    await when('0', 'description', 'regex', 'tesco|salary');
    const seen = (await preview()).map((r) => r.slice(0, 4)).sort((a, b) => (a[1] < b[1] ? -1 : 1));
    await click('#rule-modal .cancel-btn');
    assert.deepEqual(seen, [[d(4), 'Salary', '£2,000.00', 'Uncategorized'], [d(6), 'Tesco Stores 2231', '-£25.50', 'Uncategorized']]);
});

app.feature('AND, OR and groups in one rule, saved and read back', ['rules.create', 'rules.edit'], async ({ data, view, click, text, toast, $, shot }) => {
    await view('rules');
    await add();
    // (vendor Amazon AND amount over 50) OR description has "refund"
    await $(`.group-operator[data-path="${inTree('')}"]`).selectOption('OR');
    await when('0', 'description', 'contains', 'refund');
    await click('#rule-modal .btn-add-group');
    const inner = '1';
    await $(`.group-operator[data-path="${inTree(inner)}"]`).selectOption('AND');
    if (!await at('1,0', 'field').count()) await click(`.btn-add-condition[data-path="${inTree(inner)}"]`);
    await when('1,0', 'vendor', 'equals', 'Amazon');
    await click(`.btn-add-condition[data-path="${inTree(inner)}"]`);
    await when('1,1', 'amount', 'greater_than', '50');
    assert.deepEqual(await matched(), ['Prime video', 'Refund for prime']);
    await shot('builder');
    // A rule needs a name and something to do
    await save();
    assert.equal(await $('#rule-modal').isVisible(), true);
    await $('#rule-name').fill('Big or back');
    await $('#rule-group-name').fill('Shops');
    await $('#rule-priority').fill('7');
    await $('#add-action-type').selectOption('set_category');
    await $('#rule-modal .action-value[data-index="0"]').selectOption(String(data.food.id));
    await save();
    await toast(/saved|created/i);
    const [made] = await rules();
    assert.deepEqual([made.name, made.groupName, made.priority, made.active, made.applyOnImport], ['Big or back', 'Shops', 7, true, true]);
    assert.equal(await text('#rules-total-count'), '1');
    if (!await row('Big or back').isVisible()) await click('.rules-group-header');
    assert.match(await row('Big or back').innerText(), /Food/);
    await shot('list');

    await row('Big or back').locator('.rule-edit-btn').click();
    await app.settle();
    assert.deepEqual([await $(`.group-operator[data-path="${inTree('')}"]`).inputValue(), await at('1,1', 'pattern').inputValue()], ['OR', '50']);
    await $(`.group-operator[data-path="${inTree('')}"]`).selectOption('AND');
    assert.deepEqual(await matched(), []);
    await $('#rule-name').fill('Big and back');
    await $('#rule-group-name').fill('');
    await save();
    await toast(/saved|updated/i);
    assert.deepEqual((await rules()).map((r) => [r.name, r.groupName ?? '', r.criteria.root.operator]), [['Big and back', '', 'AND']]);
});

app.feature('a rule that makes no sense is refused with the reason', ['rules.create'], async ({ view, click, toast, $, expectHttp, data }) => {
    const before = await rules();
    await view('rules');
    await add();
    await $('#rule-name').fill('Broken');
    await when('0', 'description', 'regex', '(unclosed');
    await $('#add-action-type').selectOption('set_category');
    await $('#rule-modal .action-value[data-index="0"]').selectOption(String(data.food.id));
    expectHttp(400, '/api/import-rules');
    await save();
    await toast(/regular expression|regex|pattern/i);
    await click('#rule-modal .cancel-btn');
    assert.deepEqual(await rules(), before);
});

app.feature('a rule is turned off and on', ['rules.edit'], async ({ view, toast }) => {
    await view('rules');
    // The switch is a styled label over the box
    await row('Big and back').locator('.rule-toggle').click();
    await toast(/disabled/);
    assert.equal((await rules())[0].active, false);
    assert.equal(await app.text('#rules-active-count'), '0');
    await row('Big and back').locator('.rule-toggle').click();
    await toast(/enabled/);
    assert.equal((await rules())[0].active, true);
});

app.feature('a rule is edited as JSON', ['rules.edit'], async ({ view, click, toast, $, data }) => {
    await view('rules');
    await row('Big and back').locator('.rule-edit-btn').click();
    await app.settle();
    await click('#rule-view-json-btn');
    const json = JSON.parse(await $('#rule-json-input').inputValue());
    assert.equal(json.name, 'Big and back');
    await $('#rule-json-input').fill('{ not json');
    await click('#rule-view-builder-btn');
    assert.equal(await $('#rule-json-error').isVisible(), true, 'and it stays on the JSON');
    json.name = 'From JSON';
    json.priority = 3;
    json.criteria.root = { operator: 'AND', conditions: [{ type: 'condition', field: 'vendor', matchType: 'contains', pattern: 'tesc', negate: false }] };
    await $('#rule-json-input').fill(JSON.stringify(json));
    await click('#rule-view-builder-btn');
    assert.deepEqual([await $('#rule-name').inputValue(), await at('0', 'pattern').inputValue()], ['From JSON', 'tesc']);
    await click('#rule-view-json-btn');
    await save();
    await toast(/saved|updated/i);
    const [rule] = await rules();
    assert.deepEqual([rule.name, rule.priority, rule.criteria.root.conditions[0].pattern, Number(rule.actions.actions[0].value)], ['From JSON', 3, 'tesc', data.food.id]);
});

app.feature('all rules out to a file and back in', ['rules.exchange'], async ({ api, view, click, toast, download, $, data }) => {
    await api.post('/api/import-rules', {
        name: 'Second', priority: 9, schemaVersion: 2, groupName: 'Kept', applyOnImport: false, stopProcessing: false,
        criteria: { version: 2, root: { operator: 'OR', conditions: [{ type: 'condition', field: 'amount', matchType: 'between', pattern: { min: 0, max: 5 }, negate: true }] } },
        actions: { version: 2, stopProcessing: false, actions: [{ type: 'set_vendor', value: 'V', behavior: 'if_empty', priority: 50 }] },
    });
    const [second] = (await rules()).filter((r) => r.name === 'Second');
    await api.put(`/api/import-rules/${second.id}`, { active: false });
    const shape = (r) => JSON.stringify([r.name, r.groupName ?? '', r.priority, r.active, r.applyOnImport, r.stopProcessing, r.criteria, r.actions]);
    const before = (await rules()).map(shape).sort();
    await view('rules');
    const file = await download('#rules-export-btn');
    assert.match(file.name, /^budget-rules-\d{4}-\d\d-\d\d\.json$/);
    assert.equal(JSON.parse(file.body).rules.length, 2);
    for (const r of await rules()) await api.del(`/api/import-rules/${r.id}`);
    await app.open('rules');
    await $('#rules-import-input').setInputFiles({ name: file.name, mimeType: 'application/json', buffer: file.body });
    await toast(/Imported 2 rules/);
    assert.deepEqual((await rules()).map(shape).sort(), before, 'they come back as they were, switched off or on');

    // One that points at a category that isn't there is refused, the other comes in
    const rest = JSON.parse(file.body).rules;
    rest.find((r) => r.name === 'From JSON').actions.actions[0].value = 99999999;
    app.expectHttp(400, '/api/import-rules');
    await $('#rules-import-input').setInputFiles({ name: 'some.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(rest)) });
    await toast(/Imported 1; 1 could not be imported/);
    assert.deepEqual((await rules()).map((r) => r.name).sort(), ['From JSON', 'Second', 'Second']);
    await $('#rules-import-input').setInputFiles({ name: 'x.json', mimeType: 'application/json', buffer: Buffer.from('nonsense') });
    await toast(/Could not read that file/);
    assert.ok(data.food && click);
});

app.feature('rules are found, sorted and deleted', ['rules.edit'], async ({ view, $, confirm, toast, text }) => {
    await view('rules');
    const names = () => $('#rules-list tr.rule-row:visible .rules-col-name').allInnerTexts();
    if ((await names()).length < 3) await $('.rules-group-header').first().click();
    await $('#rules-search').fill('from');
    await app.settle();
    assert.deepEqual(await names(), ['From JSON']);
    await $('#rules-search').fill('');
    await app.settle();
    await row('From JSON').locator('.rule-delete-btn').click();
    await confirm(false);
    assert.equal((await rules()).length, 3);
    await row('From JSON').locator('.rule-delete-btn').click();
    await confirm();
    await toast(/deleted/);
    assert.deepEqual((await rules()).map((r) => r.name), ['Second', 'Second']);
    assert.equal(await text('#rules-total-count'), '2');
});
