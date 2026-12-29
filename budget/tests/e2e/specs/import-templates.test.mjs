/** Import templates: a mapping or a routing kept for the next statement. */
import { assert, browserTests, dates } from '../lib/app.mjs';
import { as, ledger, wizard } from './import-help.mjs';

const app = browserTests('import-tpl', {
    seed: async (api) => {
        const account = (name) => api.post('/api/accounts', { name, type: 'checking', currency: 'GBP', balance: 0 });
        return { one: await account('First'), two: await account('Second'), other: await account('Third') };
    },
});
const it = wizard(app);
const d = (n) => dates.day(-n);
const statement = (...rows) => ['Posted;What;Who;In;Out', ...rows.map((r) => r.join(';'))].join('\n');
const names = async () => (await app.$('#import-templates-list .import-template-name').allInnerTexts()).map((s) => s.replace(/\s+/g, ' ').trim());
const save = async (name) => {
    await app.$('#import-template-name').fill(name);
    await app.$('#import-save-template-form [type="submit"]').click();
};

app.feature('a mapping is saved, and used for the next statement', ['import.templates'], async ({ api, data, $, click, toast, shot }) => {
    await it.choose('a.csv', statement([as('DD.MM.YYYY', d(9)), 'Rent', 'Landlord', '', '700,50']));
    await click('#save-template-btn');
    await toast(/Map the required columns/);
    await $('#map-date').selectOption({ label: 'Posted' });
    await $('#map-amount').selectOption('');
    await $('#map-income').selectOption({ label: 'In' });
    await $('#map-expense').selectOption({ label: 'Out' });
    await it.tick('description', ['What']);
    await it.tick('vendor', ['Who']);
    await $('#apply-rules').uncheck();
    await click('#save-template-btn');
    await save('  ');
    await toast(/enter a template name/);
    await save('My bank');
    await toast(/Import template saved/);
    await app.settle();
    assert.equal(await $('#import-preset option:checked').textContent(), 'My bank');
    await it.next();
    await it.into('First');
    await it.run();

    // Next month: the same columns in another order
    await it.choose('b.csv', ['Who;Out;In;Posted;What', `Shop;12,30;;${as('DD.MM.YYYY', d(3))};Food`].join('\n'));
    await $('#import-preset').selectOption({ label: 'My bank' });
    await app.settle();
    assert.deepEqual([await it.mapped('date'), await it.mapped('income'), await it.mapped('expense'), await it.mapped('description'), await it.mapped('vendor')], ['Posted', 'In', 'Out', 'What', 'Who']);
    assert.equal(await $('#apply-rules').isChecked(), false);
    await shot('template');
    await it.next();
    await it.into('First');
    await it.run();
    assert.deepEqual(await ledger(api, data.one, (t) => `${t.description}|${t.vendor}`), [`${d(9)} -700.50 Rent|Landlord`, `${d(3)} -12.30 Food|Shop`]);
});

app.feature('a template is renamed and deleted', ['import.templates'], async ({ api, $, click, toast, confirm }) => {
    await it.choose('c.csv', statement([d(1), 'x', 'y', '1', '']));
    await click('#manage-templates-btn');
    assert.deepEqual(await names(), ['CSV My bank']);
    await $('#import-templates-list [data-action="rename"]').click();
    await $('.budget-dialog input').fill('Bank of mine');
    await confirm();
    assert.deepEqual(await names(), ['CSV Bank of mine']);
    await toast(/renamed/);
    await $('#import-templates-list [data-action="delete"]').click();
    await confirm(false);
    assert.deepEqual(await names(), ['CSV Bank of mine']);
    await $('#import-templates-list [data-action="delete"]').click();
    assert.match(await confirm(), /want to delete this import template/);
    await toast(/deleted/);
    assert.deepEqual(await names(), []);
    assert.deepEqual(await api.get('/api/import-templates'), []);
    await app.page.keyboard.press('Escape');
    assert.equal(await $('#import-templates-modal').isVisible(), false);
});

app.feature('two templates cannot share a name, and a template can be changed', ['import.templates'], async ({ api }) => {
    const mapping = { date: 'Posted', amount: 'In', description: ['What'], skipFirstRow: true };
    const made = await api.post('/api/import-templates', { name: 'Twin', format: 'csv', mapping, delimiter: ';' });
    assert.equal((await api.post('/api/import-templates', { name: 'Twin', format: 'csv', mapping }, { raw: true })).status, 400);
    assert.equal((await api.post('/api/import-templates', { name: '', format: 'csv', mapping }, { raw: true })).status, 400);
    await api.put(`/api/import-templates/${made.id}`, { mapping: { ...mapping, amount: 'Out' }, delimiter: ',' });
    const now = await api.get(`/api/import-templates/${made.id}`);
    assert.deepEqual([now.name, now.mapping.amount, now.mapping.date, now.delimiter], ['Twin', 'Out', 'Posted', ',']);
    await api.del(`/api/import-templates/${made.id}`);
    assert.equal((await api.get(`/api/import-templates/${made.id}`, { raw: true })).status, 404);
});

const qif = (day, what) => ['One', 'Two'].map((n) => `!Account\nN${n}\nTBank\n^\n!Type:Bank\nD${as('DD/MM/YYYY', day)}\nT-1.00\nP${what} ${n}\n^\n`).join('');
const target = (source) => app.$(`.destination-account-select[data-source-id="${source}"]`);

app.feature('which file account goes where is saved as a template too', ['import.templates'], async ({ api, data, $, click, toast, settle }) => {
    const day = dates.inMonth(-1, 20);
    await it.choose('r.qif', qif(day, 'First time'));
    await it.next();
    await target('One').selectOption(String(data.two.id));
    await target('Two').selectOption(String(data.other.id));
    await settle();
    await click('#save-routing-template-btn');
    await save('Crossed');
    await toast(/Import template saved/);
    await settle();
    // The other way round this once, so the remembered choice differs
    await target('One').selectOption(String(data.other.id));
    await target('Two').selectOption(String(data.two.id));
    await settle();
    await it.run();
    await it.choose('r2.qif', qif(day, 'Second time'));
    await it.next();
    await $('#import-routing-template').selectOption({ label: 'Crossed' });
    await settle();
    assert.deepEqual([await target('One').inputValue(), await target('Two').inputValue()], [String(data.two.id), String(data.other.id)]);
    await it.run();
    assert.deepEqual(await ledger(api, data.two), [`${day} -1.00 First time Two`, `${day} -1.00 Second time One`]);
    assert.deepEqual(await ledger(api, data.other), [`${day} -1.00 First time One`, `${day} -1.00 Second time Two`]);
});
