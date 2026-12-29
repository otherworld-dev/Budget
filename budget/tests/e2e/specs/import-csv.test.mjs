/** CSV statements through the import wizard: what lands in the account, exactly. */
import { assert, browserTests, dates } from '../lib/app.mjs';
import { as, balance, ledger, wizard } from './import-help.mjs';

const app = browserTests('import-csv', {
    seed: async (api) => {
        const account = (name, start = 0) => api.post('/api/accounts', { name, type: 'checking', currency: 'GBP', balance: start });
        return {
            plain: await account('Plain', 1000), euro: await account('Euro style'), dual: await account('Two columns'), typed: await account('Typed'),
            broken: await account('Broken'), twins: await account('Twins'), twice: await account('Twice'), undo: await account('Undo', 50), latin: await account('Latin'),
        };
    },
});
const it = wizard(app);
const csv = (...lines) => lines.join('\n') + '\n';
const d = (n) => dates.day(-n);

app.feature('a plain statement: preview, then exactly those rows', ['import.csv'], async ({ api, data, text, view, $, shot }) => {
    await it.choose('statement.csv', csv('Date,Description,Amount,Reference,Notes',
        `${d(10)},"Shop, corner",-12.30,R1,weekly`, `${d(9)},Salary,2000.00,R2,`, `${d(8)},Café "Uno",-0.99,R3,`));
    assert.deepEqual([await it.mapped('date'), await it.mapped('amount'), await it.mapped('description'), await it.mapped('reference'), await it.mapped('notes')],
        ['Date', 'Amount', 'Description', 'Reference', 'Notes']);
    assert.match(await text('#mapping-preview-table'), /Shop, corner -12\.30/);
    await shot('mapping');
    await it.next();
    await it.into('Plain');
    assert.deepEqual(await it.counts(), [3, 3, 0, 0]);
    assert.equal(await text('#preview-info'), 'Showing 3 of 3');
    assert.deepEqual((await it.preview()).map((r) => r.join('|')), [
        `${d(10)}|Shop, corner|weekly|-£12.30|Uncategorized|NEW`, `${d(9)}|Salary||£2,000.00|Uncategorized|NEW`, `${d(8)}|Café "Uno"||-£0.99|Uncategorized|NEW`]);
    await shot('preview');
    assert.match(await it.run(), /Successfully imported 3 transactions/);
    assert.deepEqual(await ledger(api, data.plain, (t) => `${t.description}/${t.reference}/${t.notes ?? ''}`),
        [`${d(10)} -12.30 Shop, corner/R1/weekly`, `${d(9)} 2000.00 Salary/R2/`, `${d(8)} -0.99 Café "Uno"/R3/`]);
    // 1000 - 12.30 + 2000 - 0.99
    assert.equal(await balance(api, data.plain), 2986.71);
    await view('transactions');
    assert.match(await text('#transactions-table'), /Shop, corner/);
    assert.equal(await $('#transactions-table tbody tr', { hasText: 'Salary' }).count(), 1);
});

app.feature('European numbers and dates, and every way to write a minus', ['import.csv'], async ({ api, data, $ }) => {
    const last = dates.inMonth(-1, 25);
    const early = dates.inMonth(-1, 3);
    const lines = [['Miete', '-1.234,56'], ['Lohn', '2.345.678,90'], ['Bonus', '1.234'], ['Nachgestellt', '45,00-'], ['Klammern', '(12,50)'],
        ['Strich', '\u22127,99'], ['Haben', '100,10 CR'], ['Soll', '3,20 DR'], ['Zeichen', '\u20AC 5,5'], ['Leer', '-1 000,25']];
    await it.choose('konto.csv', csv('Date;Description;Amount', ...lines.map(([name, amount], i) => `${as('DD.MM.YYYY', i ? last : early)};${name};${amount}`)));
    assert.equal(await $('#csv-delimiter').inputValue(), ';', 'the semicolon was noticed');
    await it.next();
    await it.into('Euro style');
    assert.deepEqual((await it.preview()).map((r) => r[2]),
        ['-£1,234.56', '£2,345,678.90', '£1,234.00', '-£45.00', '-£12.50', '-£7.99', '£100.10', '-£3.20', '£5.50', '-£1,000.25']);
    await it.run();
    assert.deepEqual(await ledger(api, data.euro), [
        `${early} -1234.56 Miete`,
        ...['-1000.25 Leer', '-12.50 Klammern', '-3.20 Soll', '-45.00 Nachgestellt', '-7.99 Strich', '100.10 Haben', '1234.00 Bonus', '2345678.90 Lohn', '5.50 Zeichen'].map((r) => `${last} ${r}`),
    ].sort());
});

app.feature('day and month the British way round, told by the rest of the file', ['import.csv'], async ({ api, data }) => {
    const [a, b] = [dates.inMonth(-1, 3), dates.inMonth(-1, 28)];
    await it.import('uk.csv', csv('Date,Description,Amount', `${as('DD/MM/YYYY', a)},UK early,-1.00`, `${as('DD/MM/YYYY', b)},UK late,-2.00`), 'Typed');
    assert.deepEqual(await ledger(api, data.typed), [`${a} -1.00 UK early`, `${b} -2.00 UK late`]);
});

app.feature('separate columns for money in and out', ['import.csv'], async ({ api, data, $ }) => {
    await it.choose('dual.csv', csv('Date\tDetails\tPaid in\tPaid out\tBalance', `${d(5)}\tWages\t1500.50\t\t1500.50`, `${d(4)}\tRent\t\t700.25\t800.25`, `${d(3)}\tFee\t0.00\t3.00\t797.25`));
    assert.equal(await $('#csv-delimiter').inputValue(), '\t');
    assert.equal(await $('#next-step-btn').isDisabled(), true, 'nothing says what the amount is yet');
    await $('#map-income').selectOption({ label: 'Paid in' });
    await $('#map-expense').selectOption({ label: 'Paid out' });
    assert.equal(await $('#next-step-btn').isDisabled(), false);
    // An amount as well as the two is refused
    await $('#map-amount').selectOption({ label: 'Balance' });
    assert.equal(await $('#next-step-btn').isDisabled(), true);
    await $('#map-amount').selectOption('');
    await it.next();
    await it.into('Two columns');
    assert.match(await it.run(), /imported 3/);
    assert.deepEqual(await ledger(api, data.dual), [`${d(5)} 1500.50 Wages`, `${d(4)} -700.25 Rent`, `${d(3)} -3.00 Fee`]);
    assert.equal(await balance(api, data.dual), 797.25);
});

app.feature('a type column decides the direction, a path makes categories', ['import.csv'], async ({ api, data, $ }) => {
    const before = await ledger(api, data.typed);
    await it.choose('typed.csv', csv('Date,Description,Extra,Payee,Amount,Type,Category', `${d(7)},Lunch,with Sam,Cafe,8.40,debit,Food > Out`,
        `${d(6)},Refund,,Shop,20.00,credit,Food`, `${d(5)},Gym,,Club,30.00,expense,Health`));
    assert.equal(await it.mapped('type'), 'Type');
    await it.tick('description', ['Description', 'Extra']);
    await it.next();
    await it.into('Typed');
    assert.deepEqual((await it.preview()).map((r) => r.slice(1, 5)), [['Lunch, with Sam', 'Cafe', '-£8.40', 'Food > Out'], ['Refund', 'Shop', '£20.00', 'Food'], ['Gym', 'Club', '-£30.00', 'Health']]);
    assert.deepEqual(await it.counts(), [3, 3, 0, 3]);
    await it.run();
    const categories = await api.get('/api/categories');
    const named = (id) => categories.find((c) => c.id === id);
    const now = await ledger(api, data.typed, (t) => `${t.description}|${t.vendor}|${named(t.categoryId)?.name}`);
    assert.deepEqual(now.filter((r) => r.includes('|') && !r.includes('UK')),
        [`${d(7)} -8.40 Lunch, with Sam|Cafe|Out`, `${d(6)} 20.00 Refund|Shop|Food`, `${d(5)} -30.00 Gym|Club|Health`]);
    assert.equal(before.length + 3, now.length);
    assert.equal(named(categories.find((c) => c.name === 'Out').parentId).name, 'Food');
    assert.equal(await $('#import-step-1.active').count(), 1, 'ready for the next file');
});

app.feature('an account column sends each row to its account', ['import.csv'], async ({ api, data, $, text }) => {
    const before = await ledger(api, data.dual);
    await it.choose('many.csv', csv('Date,Description,Amount,Account,Currency', `${d(6)},To known,-5.00,Two columns,GBP`, `${d(5)},To new,-6.00,Fresh pot,EUR`, `${d(4)},To nowhere,-7.00,,GBP`));
    await it.next();
    assert.match(await text('#accounts-to-create'), /Accounts to create: Fresh pot \(checking, EUR\) Existing accounts matched: Two columns/);
    // The row without an account needs one chosen; the last import's is still picked
    await $('#import-account').selectOption('');
    await app.settle();
    assert.match(await text('#import-skipped-rows'), /1 of 3 rows will not be imported/);
    await it.into('Broken');
    assert.equal(await text('#import-skipped-rows').catch(() => ''), '');
    await it.run();
    assert.deepEqual((await ledger(api, data.dual)).filter((r) => !before.includes(r)), [`${d(6)} -5.00 To known`]);
    const fresh = (await api.get('/api/accounts')).find((a) => a.name === 'Fresh pot');
    assert.equal(fresh.currency, 'EUR');
    assert.equal(Number(fresh.balance), -6);
    assert.deepEqual(await ledger(api, fresh), [`${d(5)} -6.00 To new`]);
    assert.deepEqual(await ledger(api, data.broken), [`${d(4)} -7.00 To nowhere`]);
});

app.feature('rows that cannot be read are named and left out', ['import.csv'], async ({ api, data, text, $ }) => {
    const before = await ledger(api, data.broken);
    await it.choose('broken.csv', csv('Date,Description,Amount', `${d(3)},Good,-1.00`, 'not a date,Bad date,-2.00', `${d(2)},,-4.00`));
    await it.next();
    await it.into('Broken');
    assert.match(await text('#import-skipped-rows'), /1 of 3 rows will not be imported/);
    assert.match(await text('#import-blank-descriptions'), /1 of 2 rows have no description/);
    assert.deepEqual(await it.counts(), [3, 2, 0, 0]);
    await it.run();
    const box = $('#import-errors-modal');
    assert.match(await box.innerText(), /1 row was not imported/);
    await box.locator('.confirm-btn').click();
    assert.deepEqual((await ledger(api, data.broken)).filter((r) => !before.includes(r)), [`${d(3)} -1.00 Good`, `${d(2)} -4.00`]);
});

app.feature('an amount that is no number is left out and named', ['import.csv'], async ({ api, data, text, click }) => {
    const before = await ledger(api, data.broken);
    await it.choose('words.csv', csv('Date,Description,Amount', `${d(1)},Fine,-1.50`, `${d(1)},No number,see note`));
    await it.next();
    await it.into('Broken');
    const warned = await text('.import-summary');
    await it.run();
    assert.deepEqual((await ledger(api, data.broken)).filter((r) => !before.includes(r)), [`${d(1)} -1.50 Fine`]);
    assert.match(warned, /1 of 2 rows will not be imported/);
    await click('#import-errors-modal .confirm-btn');
});

app.feature('without a header row the first line is a transaction', ['import.csv'], async ({ api, data, $ }) => {
    await it.choose('bare.csv', csv(`${d(9)},First line,-1.10`, `${d(8)},Second line,-2.20`));
    await $('#skip-first-row').uncheck();
    await app.settle();
    await $('#map-date').selectOption({ index: 1 });
    await $('#map-amount').selectOption({ index: 3 });
    const names = (await $('#map-description .custom-multiselect-option').allTextContents()).map((s) => s.trim());
    await it.tick('description', [names[1]]);
    await it.next();
    await it.into('Latin');
    await it.run();
    assert.deepEqual(await ledger(api, data.latin), [`${d(9)} -1.10 First line`, `${d(8)} -2.20 Second line`]);
});

app.feature('letters of another alphabet, once the encoding is set', ['import.csv'], async ({ api, data, $, text }) => {
    const before = await ledger(api, data.latin);
    // "Хлеб" in Windows-1251
    await it.choose('cyr.csv', Buffer.concat([Buffer.from(`Date,Description,Amount\n${d(7)},`), Buffer.from([0xd5, 0xeb, 0xe5, 0xe1]), Buffer.from(',-3.30\n')]));
    const option = $('#import-encoding option', { hasText: '1251' });
    await $('#import-encoding').selectOption(await option.getAttribute('value'));
    await app.settle();
    assert.match(await text('#mapping-preview-table'), /Хлеб/);
    await it.next();
    await it.into('Latin');
    await it.run();
    assert.deepEqual((await ledger(api, data.latin)).filter((r) => !before.includes(r)), [`${d(7)} -3.30 Хлеб`]);
});

app.feature('two equal rows in one file are two payments', ['import.duplicates'], async ({ api, data }) => {
    const file = csv('Date,Description,Amount', `${d(5)},Bus,-2.50`, `${d(5)},Bus,-2.50`, `${d(4)},Tram,-3.00`);
    assert.match(await it.import('bus.csv', file, 'Twins'), /imported 3/);
    const once = [`${d(5)} -2.50 Bus`, `${d(5)} -2.50 Bus`, `${d(4)} -3.00 Tram`];
    assert.deepEqual(await ledger(api, data.twins), once);
    await it.import('bus.csv', file, 'Twins');
    assert.deepEqual(await ledger(api, data.twins), once);
});

app.feature('the same file again adds nothing, unless asked to', ['import.duplicates'], async ({ api, data, $, text }) => {
    const lines = [`${d(6)},Water,-20.00`, `${d(5)},Power,-30.00`];
    const file = csv('Date,Description,Amount', ...lines);
    await it.import('bills.csv', file, 'Twice');
    const once = await ledger(api, data.twice);
    assert.deepEqual(once, [`${d(6)} -20.00 Water`, `${d(5)} -30.00 Power`]);

    // Another file name, the notes column used differently, one new row: only that is new
    await it.choose('bills-again.csv', csv('Date,Description,Amount', ...lines, `${d(1)},Gas,-40.00`));
    await it.next();
    await it.into('Twice');
    assert.deepEqual(await it.counts(), [3, 1, 2, 0]);
    assert.deepEqual((await it.preview()).map((r) => [r[1], r.at(-1)]), [['Water', 'DUPLICATE'], ['Power', 'DUPLICATE'], ['Gas', 'NEW']]);
    await $('#show-duplicates').uncheck();
    assert.deepEqual((await it.preview()).map((r) => r[1]), ['Gas']);
    assert.equal(await text('#preview-info'), 'Showing 1 of 3');
    assert.match(await it.run(), /imported 1 transaction.*2/);
    const twice = [...once, `${d(1)} -40.00 Gas`];
    assert.deepEqual(await ledger(api, data.twice), twice);
    assert.equal(await balance(api, data.twice), -90);

    await it.choose('bills.csv', file);
    await it.next();
    await it.into('Twice');
    await $('#import-duplicates').check();
    assert.match(await it.run(), /imported 2/);
    assert.deepEqual(await ledger(api, data.twice), [...twice, ...once].sort());
});

app.feature('history lists an import, and it can be taken out again', ['import.history'], async ({ api, data, view, open, click, $, confirm, setDate, shot }) => {
    // Enough rows that they don't fit on one page
    const rows = Array.from({ length: 60 }, (_, i) => `${d(80 - i)},Old ${i},-1.00`);
    await api.post('/api/transactions', { accountId: data.undo.id, date: d(1), amount: 5, type: 'credit', description: 'Typed by hand' });
    await it.import('undo.csv', csv('Date,Description,Amount', ...rows), 'Undo');
    assert.equal(await balance(api, data.undo), -5);
    await view('import');
    await click('.import-tab-btn[data-tab="history"]');
    const row = $('#history-table tbody tr', { hasText: 'Undo' });
    assert.deepEqual((await row.locator('td').allInnerTexts()).map((s) => s.trim()), [dates.today(), 'Undo', '60', `${d(80)} to ${d(21)}`]);
    await shot('history');

    // The way the guide says: filter by account and dates, select all, delete
    await open('transactions');
    if (!await $('#filter-account').isVisible()) await click('#toggle-filters-btn');
    await $('#filter-account').selectOption(String(data.undo.id));
    await setDate('#filter-date-from', d(80));
    await setDate('#filter-date-to', d(21));
    const apply = $('#apply-filters-btn');
    if (await apply.count()) await apply.click();
    await app.settle();
    await $('#select-all-transactions').check();
    await click('#select-all-matching-btn');
    await click('#bulk-actions-btn');
    await $('#bulk-delete-btn').click();
    assert.match(await confirm(), /60/);
    assert.deepEqual(await ledger(api, data.undo), [`${d(1)} 5.00 Typed by hand`]);
    assert.equal(await balance(api, data.undo), 55);

    await view('import');
    await click('.import-tab-btn[data-tab="history"]');
    assert.equal(await row.count(), 0, 'and it left the history');
    // Taken out, it can come in again
    await click('.import-tab-btn[data-tab="wizard"]');
    assert.match(await it.import('undo.csv', csv('Date,Description,Amount', ...rows), 'Undo'), /imported 60/);
});

app.feature('files it cannot read are refused with a reason', ['import.csv'], async ({ view, $, toast, expectHttp, settle }) => {
    await view('import');
    expectHttp(400, '/import/upload');
    await $('#import-file-input').setInputFiles({ name: 'photo.csv', mimeType: 'text/csv', buffer: Buffer.alloc(0) });
    assert.ok(await toast(/empty|fail/i));
    await settle();
    assert.equal(await $('#import-step-1.active').count(), 1);
    assert.equal(await $('#next-step-btn').isDisabled(), true);
});
