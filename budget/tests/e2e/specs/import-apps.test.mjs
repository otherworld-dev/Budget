/** Exports from other apps: accounts, categories, tags and transfers made from the file. */
import { readFileSync } from 'node:fs';
import { assert, browserTests, dates } from '../lib/app.mjs';
import { as, ledger, wizard } from './import-help.mjs';

const app = browserTests('import-apps', {
    seed: async (api) => {
        await api.put('/api/settings', { default_currency: 'USD' });
        // One account is there already, in its own currency
        await api.post('/api/accounts', { name: 'Checking', type: 'checking', currency: 'GBP', balance: 0 });
    },
});
const it = wizard(app);
const fixture = (name) => readFileSync(new URL(`../../fixtures/import/${name}`, import.meta.url), 'utf8');

/** Every account the file names as { name: 'type currency balance' }, and its rows; "~" marks a linked transfer. */
const saved = async (names) => {
    const accounts = await app.api.get('/api/accounts');
    const categories = await app.api.get('/api/categories');
    const path = (id) => { const c = categories.find((x) => x.id === id); return c ? (c.parentId ? `${path(c.parentId)}/` : '') + c.name : ''; };
    const show = (t, tags) => [t.description, t.vendor ?? '', path(t.categoryId), tags.map((x) => x.name).sort().join('+')].join('|') + (t.linkedTransactionId ? ' ~' : '');
    const out = {};
    for (const name of names) {
        const found = accounts.filter((a) => a.name === name);
        assert.equal(found.length, 1, `one account called ${name}`);
        out[name] = [`${found[0].type} ${found[0].currency} ${Number(found[0].balance).toFixed(2)}`, ...await ledger(app.api, found[0], show)];
    }
    return out;
};

const check = async (file, content, name, expected, count, picked = false) => {
    const wanted = Object.fromEntries(Object.entries(expected).map(([k, [head, ...rows]]) => [k, [head, ...rows.sort()]]));
    await it.choose(file, content);
    if (await app.$('#import-preset option:checked').textContent() !== name) await app.$('#import-preset').selectOption({ label: name });
    else if (!picked) assert.match(await app.text('#preset-detected'), new RegExp(name));
    assert.equal(await app.$('#map-date').isVisible(), false, 'there is nothing to map');
    await it.next();
    const summary = await app.text('.import-summary');
    assert.match(await it.run(), new RegExp(`imported ${count} `));
    assert.deepEqual(await saved(Object.keys(expected)), wanted);

    await it.choose(file, content);
    await app.$('#import-preset').selectOption({ label: name });
    await it.next();
    assert.deepEqual((await it.counts()).slice(1, 3), [0, count], 'every row is known');
    await it.run();
    assert.deepEqual(await saved(Object.keys(expected)), wanted, 'the second time adds nothing');
    return summary;
};

app.feature('Firefly III, picked from "Switching from another app?"', ['import.apps', 'import.duplicates'], async ({ view, click, $, text, shot }) => {
    await view('import');
    await click('#import-switch-from summary');
    assert.equal(await $('.import-switch-app').count(), 6);
    await click('.import-switch-app[data-preset="firefly-iii"]');
    assert.equal(await $('.import-switch-app[aria-pressed="true"]').count(), 1);
    assert.match(await text('#import-switch-selected'), /Firefly III/);
    await shot('switch');
    const summary = await check('firefly.csv', fixture('firefly-iii-export.csv'), 'Firefly III', {
        'Main account': ['checking EUR 3429.40', '2024-01-01 1500.00 Initial balance for "Main account"|||', '2024-01-05 -42.10 Weekly shop|Supermarket|Groceries|food+weekly',
            '2024-01-25 2500.00 Salary January|Employer Ltd|Salary|', '2024-01-26 -500.00 Savings top-up||| ~', '2024-01-27 -20.00 Paint|DIY Store|Home|',
            '2024-01-27 -5.50 Brushes|DIY Store|Home|', '2024-01-29 -3.00 -5% coffee voucher|Coffee Corner|Eating out|'],
        'Savings account': ['savings EUR 501.25', '2024-01-26 500.00 Savings top-up||| ~', '2024-01-31 1.25 Interest|Bank interest||'],
    }, 9, true);
    assert.match(summary, /Accounts to create: Main account \(checking, EUR\), Savings account \(savings, EUR\)/);
    assert.match(summary, /Categories to create: Groceries, Salary, Home, Eating out/);
});

app.feature('Firefly III: a transfer between two currencies', ['import.apps'], async () => {
    await check('firefly-2.csv', fixture('firefly-iii-export-cross-currency.csv'), 'Firefly III', {
        'Euro account': ['checking EUR 900.00', '2024-02-01 1000.00 Initial balance for "Euro account"|||', '2024-02-03 -100.00 Move to dollars||| ~'],
        'Dollar account': ['checking USD 108.00', '2024-02-03 108.00 Move to dollars||| ~'],
    }, 3);
});

app.feature('YNAB', ['import.apps', 'import.duplicates'], async () => {
    await check('ynab.csv', fixture('ynab-register.csv'), 'YNAB', {
        // 1850 - 23.45 - 1200 - 300 - 12 - 4.50 + 2400 + 5; it keeps its pounds
        Checking: ['checking GBP 2715.05', '2024-01-01 1850.00 Starting Balance|Starting Balance||', '2024-01-03 -23.45 Corner Grocer|Corner Grocer|Everyday Expenses/Groceries|',
            '2024-01-15 -1200.00 Landlord|Landlord|Monthly Bills/Rent|', '2024-01-20 -300.00 Transfer : Savings||| ~', '2024-01-22 -12.00 Hardware Hut|Hardware Hut|Everyday Expenses/Household|',
            '2024-01-22 -4.50 Hardware Hut|Hardware Hut|Everyday Expenses/Groceries|', '2024-01-25 2400.00 Employer Inc|Employer Inc||', '2024-01-28 5.00 Corner Grocer|Corner Grocer|Everyday Expenses/Groceries|'],
        Savings: ['savings USD 4300.00', '2024-01-01 4000.00 Starting Balance|Starting Balance||', '2024-01-20 300.00 Transfer : Checking||| ~'],
    }, 10);
});

app.feature('YNAB 4 with day-first dates, and YNAB with commas and tabs', ['import.apps'], async () => {
    await check('ynab4.csv', fixture('ynab4-register.csv'), 'YNAB', {
        'Current Account': ['checking USD 725.15', '2015-02-03 900.00 Starting Balance|Starting Balance||', '2015-02-14 -54.85 Village Garage|Village Garage|Transport/Car Maintenance|',
            '2015-02-28 -120.00 Transfer : Credit Card||| ~'],
        'Credit Card': ['credit_card USD 0.00', '2015-02-20 -120.00 Village Shop|Village Shop|Everyday/Groceries|', '2015-02-28 120.00 Transfer : Current Account||| ~'],
    }, 5);
    await check('ynab.tsv', fixture('ynab-register-tab.csv'), 'YNAB', {
        Girokonto: ['checking USD 2342.47', '2024-03-02 -3.20 Bäckerei Müller|Bäckerei Müller|Alltag/Lebensmittel|', '2024-03-31 2345.67 Arbeitgeber GmbH|Arbeitgeber GmbH||'],
    }, 2);
});

app.feature('Actual Budget: a split comes in as its parts', ['import.apps', 'import.duplicates'], async () => {
    const summary = await check('actual.csv', fixture('actual-budget-export.csv'), 'Actual Budget', {
        // 2150.75 - 36.20 - 19.40 - 8.50 - 250 - 4.10 + 3100
        'Everyday Checking': ['checking USD 4932.55', '2024-02-01 2150.75 Starting Balance|Starting Balance|Income/Starting Balances|', '2024-02-03 -36.20 Green Market|Green Market|Food/Groceries|',
            '2024-02-10 -19.40 Corner Pharmacy|Corner Pharmacy|Health/Medicine|', '2024-02-10 -8.50 Corner Pharmacy|Corner Pharmacy|Home/Toiletries|', '2024-02-15 -250.00 ||| ~',
            '2024-02-20 -4.10 -Minus Cafe|-Minus Cafe|Food/Eating Out|', '2024-02-28 3100.00 Employer Co|Employer Co|Income/Salary|'],
        'Rainy Day Savings': ['savings USD 250.00', '2024-02-15 250.00 ||| ~'],
    }, 8);
    assert.match(summary, /1 split total rows? will be skipped/);
});

app.feature('Mint: the direction comes from the type column', ['import.apps', 'import.duplicates'], async () => {
    await check('mint.csv', fixture('mint-transactions.csv').replaceAll('Everyday Checking', 'Mint Checking'), 'Mint', {
        'Visa Signature': ['credit_card USD -19.99', '2023-01-03 -4.75 Blue Bottle Coffee|Blue Bottle Coffee|Coffee Shops|',
            '2023-01-20 4.75 Visa Payment|Visa Payment|| ~', '2023-01-28 -19.99 Amazon|Amazon||'],
        // -82.16 + 2450 - 4.75
        'Mint Checking': ['checking USD 2363.09', '2023-01-13 -82.16 Safeway|Safeway|Groceries|Reimbursable', '2023-01-15 2450.00 Paycheck|Paycheck|Paycheck|',
            '2023-01-20 -4.75 Chase Card Payment|Chase Card Payment|| ~'],
    }, 6);
});

app.feature('Monarch Money: two equal rows are both kept', ['import.apps', 'import.duplicates'], async () => {
    await check('monarch.csv', fixture('monarch-transactions.csv'), 'Monarch Money', {
        // -64.12 - 118.40 + 3250 - 500
        'Joint Checking (...1234)': ['checking USD 2567.48', '2024-04-01 -64.12 Whole Foods|Whole Foods|Groceries|', '2024-04-02 -118.40 City Utilities|City Utilities|Gas & Electric|Household+Recurring',
            '2024-04-05 3250.00 Acme Payroll|Acme Payroll|Paychecks|', '2024-04-10 -500.00 Credit Card Payment|Credit Card Payment|| ~'],
        'Amex Gold Card (...9876)': ['credit_card USD -324.60', '2024-04-10 500.00 Payment Received|Payment Received|| ~',
            ...Array(2).fill('2024-04-12 -412.30 Delta Air Lines|Delta Air Lines|Travel & Vacation|Vacation')],
    }, 7);
});

app.feature('Toshl: any language, foreign money converted, transfers left out', ['import.apps', 'import.duplicates'], async () => {
    const day = (n) => as('DD.MM.YY', dates.day(-n));
    const file = ['Datum,Račun,Kategorija,Oznake,Odhodek,Prihodek,Valuta,V glavni valuti,Glavna valuta,Opis',
        `${day(9)},Cash,Food,"lunch, work","1.012,50",0,USD,"1.012,50",USD,Big lunch`, `${day(8)},Old savings,Salary,,0,"2.000,00",USD,"2.000,00",USD,Pay`,
        `${day(7)},Cash,Travel,,"10,00",0,EUR,"11,35",USD,Taxi`, `${day(6)},Cash,Transaction,,"50,00",0,USD,"50,00",USD,To savings`].join('\n') + '\n';
    const summary = await check('toshl.csv', file, 'Toshl Finance', {
        Cash: ['cash USD -1023.85', `${dates.day(-9)} -1012.50 Big lunch||Food|lunch+work`, `${dates.day(-7)} -11.35 Taxi||Travel|`],
        'Old savings': ['savings USD 2000.00', `${dates.day(-8)} 2000.00 Pay||Salary|`],
    }, 3);
    assert.match(summary, /1 transfer rows? will be skipped/);
});
