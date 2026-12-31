import { assert, browserTests, dates } from '../lib/app.mjs';

const app = browserTests('accounts', {
    seed: async (api) => {
        const add = (name, type, balance, extra = {}) => api.post('/api/accounts', { name, type, balance, currency: 'GBP', ...extra });
        const current = await add('Current', 'checking', 1000, { institution: 'Northbank' });
        const savings = await add('Savings pot', 'savings', 2500.5, { institution: 'Aldbank' });
        const card = await add('Blue card', 'credit_card', 200, { creditLimit: 1000 });
        return { current, savings, card };
    },
});

const card = (name) => app.page.locator('.account-card').filter({ has: app.page.locator(`.account-name:text-is("${name}")`) });
const saved = async (name) => (await app.api.get('/api/accounts')).find((a) => a.name === name);
const balance = async (name) => (await card(name).locator('.balance-amount').innerText()).trim();
const submit = () => app.click('#account-form [type="submit"]');
/** The accounts page, as cards. */
const cards = async () => { await app.open('accounts'); await app.click('#accounts-view-toggle [data-view="grid"]'); };
const pickType = async (type) => { await app.page.selectOption('#account-type', type); await app.settle(); };
/** Open the new account form; its boxes for the type settle a moment after it opens. */
const newAccount = async () => { await app.click('#add-account-btn'); await app.page.waitForTimeout(150); };
const edit = async (name) => {
    await card(name).hover();
    await card(name).locator('.edit-account-btn').click();
    await app.page.waitForFunction(() => document.getElementById('account-name').value !== '' && !document.querySelector('#account-form .modal-scroll')?.hasAttribute('inert'));
    await app.settle();
};
/** Add through the form, and see it saved. */
const create = async (name, type, amount, extra = async () => {}) => {
    await newAccount();
    await app.page.fill('#account-name', name);
    await pickType(type);
    await app.page.selectOption('#account-currency', 'GBP');
    await app.page.fill('#account-balance', String(amount));
    await extra();
    await submit();
    await app.toast('Account saved successfully');
    return saved(name);
};

app.feature('add an account of every type, and see the totals', ['accounts.create'], async ({ page, $, view, click, text, toast, shot }) => {
    await view('accounts');
    await newAccount();
    await submit();
    assert.ok(await $('#account-modal').isVisible(), 'an empty form stays open');
    assert.equal((await app.api.get('/api/accounts')).length, 3);
    await page.fill('#account-name', 'Holding');
    await shot('form');
    await click('#account-modal .cancel-btn');

    const own = { savings: 100.25, investment: 300, cash: 40, checking: -50.5 };
    for (const [type, amount] of Object.entries(own)) {
        assert.equal((await create(`New ${type}`, type, amount)).balance, amount);
    }
    const owed = { loan: 5000, mortgage: 90000, line_of_credit: 750.75, credit_card: 12.34 };
    for (const [type, amount] of Object.entries(owed)) {
        const account = await create(`New ${type}`, type, amount);
        assert.equal(account.balance, -amount, `${type} is stored as owed`);
        assert.equal(account.type, type);
    }

    await app.open('accounts');
    assert.equal(await balance('New savings'), '£100.25');
    assert.equal(await balance('New checking'), '-£50.50');
    assert.equal(await balance('New mortgage'), '£90,000.00');
    // 1000 + 2500.50 + 100.25 + 300 + 40, with the overdrawn 50.50 taken off either side
    const [assets, debts, net] = [await text('#summary-total-assets'), await text('#summary-total-liabilities'), await text('#summary-net-worth')]
        .map((s) => Number(s.replace(/[^\d.-]/g, '')));
    assert.equal(net, -92072.84);
    assert.equal(Number((assets - Math.abs(debts)).toFixed(2)), net, 'the three figures agree');
    await shot('grid');
});

app.feature('every kind of account says what kind it is', ['accounts.create', 'accounts.views'], async ({ api, open }) => {
    const names = {
        checking: 'Checking', savings: 'Savings', credit_card: 'Credit Card', investment: 'Investment', loan: 'Loan',
        mortgage: 'Mortgage', line_of_credit: 'Line of Credit', cash: 'Cash',
    };
    const wrong = {};
    for (const type of Object.keys(names)) await api.post('/api/accounts', { name: `Kind ${type}`, type, balance: 0, currency: 'GBP' });
    await cards();
    for (const [type, label] of Object.entries(names)) {
        const shown = (await card(`Kind ${type}`).locator('.account-type-badge').innerText()).trim();
        if (!shown.toLowerCase().startsWith(label.toLowerCase().split(' ')[0])) wrong[type] = shown;
    }
    for (const account of await api.get('/api/accounts')) if (account.name.startsWith('Kind ')) await api.del(`/api/accounts/${account.id}`);
    assert.deepEqual(wrong, {});
});

app.feature('a crypto account keeps its small amounts and its wallet', ['accounts.create'], async ({ page, api }) => {
    await cards();
    await newAccount();
    await page.fill('#account-name', 'Cold wallet');
    await pickType('cryptocurrency');
    await page.selectOption('#account-currency', 'BTC');
    await page.fill('#account-balance', '0.00054321');
    await app.settle();
    await page.fill('#form-wallet-address', 'bc1qexampleexampleexample');
    await submit();
    await app.toast('Account saved successfully');
    const wallet = await saved('Cold wallet');
    assert.equal(wallet.balance, 0.00054321);
    assert.equal(wallet.currency, 'BTC');
    assert.match(await balance('Cold wallet'), /0\.00054321/);
    await api.del(`/api/accounts/${wallet.id}`);
});

app.feature('change an account and keep its balance', ['accounts.edit'], async ({ page, open, toast, text, data, api }) => {
    await cards();
    await edit('Current');
    await page.fill('#account-name', '  ');
    await submit();
    assert.ok(await page.locator('#account-modal').isVisible(), 'a blank name is not saved');
    await page.fill('#account-name', 'Everyday');
    await page.fill('#form-institution', 'Southbank');
    await page.fill('#account-holder-name', 'A Holder');
    await app.setDate('#account-opening-date', dates.inMonth(-14, 9));
    await page.fill('#account-overdraft-limit', '250');
    await submit();
    await toast('Account saved successfully');
    const now = await api.get(`/api/accounts/${data.current.id}`);
    assert.deepEqual([now.name, now.institution, now.accountHolderName, now.openingDate, now.overdraftLimit, now.balance],
        ['Everyday', 'Southbank', 'A Holder', dates.inMonth(-14, 9), 250, 1000]);
    assert.equal(await balance('Everyday'), '£1,000.00');

    // Moving the opening balance moves the balance by as much
    await api.post('/api/transactions', { accountId: data.current.id, date: dates.day(-1), description: 'Shop', amount: 30, type: 'debit' });
    await cards();
    await edit('Everyday');
    await page.fill('#account-opening-balance', '1100');
    await submit();
    await toast('Account saved successfully');
    assert.equal(await balance('Everyday'), '£1,070.00');

    // A foreign holding shows its own money, and does not change by renaming
    await edit('Savings pot');
    await page.fill('#account-name', 'Rainy day');
    await submit();
    await toast('Account saved successfully');
    assert.equal(await balance('Rainy day'), '£2,500.50');
    assert.ok(await text('#summary-net-worth'));
});

app.feature('a debt is stored as owed unless it is ticked as in credit', ['accounts.debt-sign'], async ({ page, open, toast, $, api, text }) => {
    await cards();
    await newAccount();
    await pickType('credit_card');
    assert.match(await text('#account-balance-label'), /Amount owed/);
    await page.fill('#account-name', 'Green card');
    await page.selectOption('#account-currency', 'GBP');
    await page.fill('#account-balance', '-80');
    await submit();
    assert.ok(await $('#account-modal').isVisible(), 'a minus amount owed is not saved');
    await page.locator('.budget-toast').first().waitFor({ timeout: 2000 }).catch(() => {});
    await page.fill('#account-balance', '80');
    await submit();
    await toast('Account saved successfully');
    assert.equal((await saved('Green card')).balance, -80);
    assert.equal(await balance('Green card'), '£80.00');
    assert.equal((await card('Green card').locator('.balance-label').innerText()).trim().toUpperCase(), 'OWED');

    // Renaming it changes nothing
    await edit('Green card');
    await page.fill('#account-name', 'Teal card');
    await submit();
    await toast('Account saved successfully');
    assert.equal((await saved('Teal card')).balance, -80);

    // The amount can be corrected, and the balance shown while typing follows
    await edit('Teal card');
    await page.fill('#account-opening-balance', '95');
    assert.equal(Number(await $('#account-balance').inputValue()), -95);
    await submit();
    await toast('Account saved successfully');
    assert.equal((await saved('Teal card')).balance, -95);

    // One that starts in credit: the lender owes you, until you spend it
    const refund = await create('Overpaid card', 'credit_card', 15, async () => $('#account-liability-in-credit').check());
    assert.equal(refund.balance, 15);
    const label = async () => (await card('Overpaid card').locator('.balance-label').innerText()).trim().toUpperCase();
    assert.deepEqual([await balance('Overpaid card'), await label()], ['£15.00', 'CREDIT']);
    await api.post('/api/transactions', { accountId: refund.id, date: dates.today(), description: 'Fuel', amount: 100, type: 'debit' });
    await cards();
    assert.equal((await saved('Overpaid card')).balance, -85);
    assert.deepEqual([await balance('Overpaid card'), await label()], ['£85.00', 'OWED']);
});

app.feature('ticking that a debt is in credit turns its balance around', ['accounts.debt-sign'], async ({ $, toast, api }) => {
    await api.post('/api/accounts', { name: 'Store card', type: 'credit_card', balance: 60, currency: 'GBP' });
    await cards();
    await edit('Store card');
    await $('#account-liability-in-credit').check();
    assert.equal(Number(await $('#account-balance').inputValue()), 60, 'the form shows what it will become');
    await submit();
    await toast('Account saved successfully');
    assert.equal((await saved('Store card')).balance, 60);
    assert.equal((await card('Store card').locator('.balance-label').innerText()).trim().toUpperCase(), 'CREDIT');
});

app.feature('changing a debt in credit into a savings account keeps the money', ['accounts.debt-sign', 'accounts.edit'], async ({ toast, api }) => {
    await api.post('/api/accounts', { name: 'Odd card', type: 'credit_card', balance: 60, liabilityInCredit: true, currency: 'GBP' });
    assert.equal((await saved('Odd card')).balance, 60);
    await cards();
    await edit('Odd card');
    await pickType('savings');
    await submit();
    await toast('Account saved successfully');
    assert.equal((await saved('Odd card')).balance, 60);
});

app.feature('bank details are checked as they are typed', ['accounts.bank-fields'], async ({ page, open, $, text, api, toast, settle }) => {
    await cards();
    await newAccount();
    await page.fill('#account-name', 'Details');
    await pickType('checking');
    const check = async (currency, field, bad, good, stored) => {
        await page.selectOption('#account-currency', currency);
        await settle();
        const box = $(`#form-${field}`);
        await box.scrollIntoViewIfNeeded();
        await box.fill(bad);
        await box.blur();
        await settle();
        const said = await text(`#form-${field}-feedback`);
        assert.notEqual(said, '', `${field} says what is wrong with ${bad}`);
        await box.fill(good);
        await box.blur();
        await settle();
        assert.notEqual(await text(`#form-${field}-feedback`), said, `${field} accepts ${good}`);
        await box.fill('');
        return stored;
    };
    await check('USD', 'routing-number', '123456789', '021000021');
    await check('GBP', 'sort-code', '12-3', '12-34-56');
    await check('EUR', 'iban', 'GB00WEST12345698765432', 'GB82WEST12345698765432');
    await check('EUR', 'swift-bic', 'DEUT1', 'DEUTDEFF');
    await page.locator('#account-modal .cancel-btn').click();
    assert.equal((await (await api.post('/api/accounts', { name: 'Bad', type: 'checking', currency: 'EUR', iban: 'GB00WEST12345698765432' }, { raw: true })).json()).error !== undefined, true);
    assert.equal(await saved('Bad'), undefined);
});

app.feature('bank details stay hidden', ['accounts.bank-fields'], async ({ page, open, $, api, toast, text }) => {
    await cards();
    await create('Private', 'checking', 10, async () => {
        await page.fill('#form-account-number', '12345678');
        await page.fill('#form-sort-code', '123456');
    });
    const { id } = await saved('Private');
    const listed = JSON.stringify(await api.get('/api/accounts'));
    assert.ok(!listed.includes('12345678'), 'the list never carries the number');
    await card('Private').locator('.account-name').click();
    await app.settle();
    const shown = await text('#account-number');
    assert.ok(!shown.includes('12345678') && shown.endsWith('5678'), `masked, was "${shown}"`);
    const locked = await api.get(`/api/accounts/${id}/reveal`, { raw: true });
    assert.equal(locked.status, 403, 'the full number needs the password first');

    // Saving without typing them keeps them
    await app.click('#edit-account-btn');
    await page.waitForFunction(() => document.getElementById('account-name').value === 'Private' && !document.querySelector('#account-form .modal-scroll')?.hasAttribute('inert'));
    assert.equal(await $('#form-account-number').inputValue(), '');
    await page.fill('#account-name', 'Private too');
    await submit();
    await toast('Account saved successfully');
    assert.equal(await text('#account-number'), shown);
});

app.feature('the full bank details after the password', ['accounts.bank-fields'], async ({ page, $, text, shot, api }) => {
    await cards();
    await card('Private too').locator('.account-name').click();
    await app.settle();
    const masked = await text('#account-number');
    // Nextcloud asks again once half an hour has gone by since the sign-in
    await page.evaluate(() => { window.nc_lastLogin = 0; });
    await app.click('#reveal-bank-details-btn');
    const box = page.getByRole('textbox', { name: 'Password', exact: true });
    await box.waitFor();
    await page.locator('[role="dialog"]').filter({ has: box }).getByRole('button', { name: 'Close' }).click();
    await box.waitFor({ state: 'detached' });
    assert.equal(await text('#account-number'), masked, 'nothing shows without it');

    await app.click('#reveal-bank-details-btn');
    await box.fill(api.password);
    await box.press('Enter');
    await page.waitForFunction(() => document.getElementById('account-number').textContent === '12345678');
    await shot('bank-details');
    assert.equal(await text('#reveal-bank-details-btn'), 'Hide full details');
    await app.click('#reveal-bank-details-btn');
    assert.equal(await text('#account-number'), masked);

    // Not carried over to another account, nor offered where there is none
    await app.click('#reveal-bank-details-btn');
    await page.waitForFunction(() => document.getElementById('account-number').textContent === '12345678');
    await cards();
    await card('Everyday').locator('.account-name').click();
    await app.settle();
    assert.equal(await text('#account-number'), 'Not provided');
    assert.ok(!await $('#reveal-bank-details-btn').isVisible());
});

app.feature('the grid, the list, what they show and their order', ['accounts.views'], async ({ page, $, open, click, shot, settle }) => {
    await cards();
    await click('#accounts-view-toggle [data-view="list"]');
    const row = page.locator('.account-row').filter({ hasText: 'Blue card' });
    assert.match(await row.locator('.account-row-balance').innerText(), /£200\.00/);
    assert.equal(await page.locator('.account-card').count(), 0);
    await shot('list');
    await open('accounts');
    assert.ok(await page.locator('.account-row').count() > 0, 'the choice is remembered');

    await click('#accounts-config-btn');
    await $('.account-attr-toggle[data-attr="institution"]').uncheck();
    await settle();
    assert.equal(await page.locator('.account-row').filter({ hasText: 'Southbank' }).filter({ visible: true }).count(), 0);
    await page.selectOption('#accounts-sort-field', 'balance');
    await settle();
    const shown = () => page.locator('#accounts-assets-grid .account-row-balance').allInnerTexts();
    const inOrder = (texts) => texts.map((s) => Number(s.replace(/[^\d.-]/g, '')));
    const first = inOrder(await shown());
    assert.ok(first.length > 2);
    assert.deepEqual(first, [...first].sort((a, b) => a - b));
    await page.selectOption('#accounts-sort-direction', 'desc');
    await settle();
    assert.deepEqual(inOrder(await shown()), [...first].reverse());
    await shot('list-configured');
    await click('#accounts-config-reset');
    await click('#accounts-view-toggle [data-view="grid"]');
    await open('accounts');
    assert.ok(await card('Blue card').isVisible());
    assert.equal(await card('Everyday').getByText('Southbank').isVisible(), true, 'reset brings everything back');
});

app.feature('close an empty account and open it again', ['accounts.close'], async ({ page, $, open, toast, text, api, click, expectHttp, shot }) => {
    await cards();
    await create('Old account', 'savings', 25);
    const { id } = await saved('Old account');
    await edit('Old account');
    assert.match(await text('#account-closed-hint'), /£25\.00.*must be zero/);
    await $('#account-closed').check();
    expectHttp(400, `/api/accounts/${id}`);
    await submit();
    await toast('still has a balance');
    assert.ok(await $('#account-modal').isVisible());
    await click('#account-modal .cancel-btn');
    assert.equal(!!(await saved('Old account')).closed, false);

    await api.post('/api/transactions', { accountId: id, date: dates.day(-1), description: 'Emptied', amount: 25, type: 'debit' });
    await cards();
    await edit('Old account');
    await $('#account-closed').check();
    await submit();
    await toast('Account saved successfully');
    assert.match(await text('#accounts-closed-title'), /Closed accounts \(1\)/i);
    if (!await card('Old account').isVisible()) await click('#accounts-closed-title');
    assert.ok(await card('Old account').isVisible());
    await shot('closed');

    await open('transactions');
    await click('#add-transaction-btn');
    const offered = await $('#transaction-account').innerText();
    assert.ok(!offered.includes('Old account') && offered.includes('Everyday'), 'a closed account takes no new transactions');
    await click('#transaction-modal .cancel-btn');

    await cards();
    if (!await card('Old account').isVisible()) await click('#accounts-closed-title');
    await edit('Old account');
    await $('#account-closed').uncheck();
    await submit();
    await toast('Account saved successfully');
    assert.equal(!!(await saved('Old account')).closed, false);
    assert.equal(await $('#accounts-closed-section').isVisible(), false);
});

app.feature('leave an account out of reports, and out of the budget', ['accounts.exclude'], async ({ $, open, toast, api, data }) => {
    const spent = async () => {
        const s = await api.get(`/api/reports/summary?startDate=${dates.inMonth(0, 1)}&endDate=${dates.inMonth(1, 0)}`);
        return Number(s.totals.totalExpenses);
    };
    const { id } = data.savings;
    const { id: category } = await api.post('/api/categories', { name: 'Treats', type: 'expense', color: '#118833', budgetAmount: 100, budgetPeriod: 'monthly' });
    await api.post('/api/transactions', { accountId: id, date: dates.today(), description: 'Treat', amount: 40, type: 'debit', categoryId: category });
    const before = await spent();
    await cards();
    await edit((await api.get(`/api/accounts/${id}`)).name);
    await $('#account-excluded-from-reports').check();
    await submit();
    await toast('Account saved successfully');
    const name = (await api.get(`/api/accounts/${id}`)).name;
    assert.ok(await card(name).locator('.account-excluded-badge').first().isVisible());
    assert.equal(Number((before - await spent()).toFixed(2)), 40);

    const budgeted = async () => {
        const all = await api.get(`/api/categories/spending?startDate=${dates.inMonth(0, 1)}&endDate=${dates.inMonth(1, 0)}&transactionType=debit&forBudget=1`);
        return Number(all.find((c) => c.categoryId === category || c.id === category)?.spent ?? 0);
    };
    await edit(name);
    await $('#account-excluded-from-reports').uncheck();
    await submit();
    await toast('Account saved successfully');
    assert.equal(await spent(), before);
    assert.equal(await budgeted(), 40);
    await edit(name);
    await $('#account-excluded-from-budget').check();
    await submit();
    await toast('Account saved successfully');
    assert.equal(await budgeted(), 0, 'the budget leaves it out');
    assert.equal(await spent(), before, 'the reports still count it');
    await app.open('budget');
    assert.match(await app.text('#budget-view'), /Treats/);
    await app.shot('budget-excluded');
});

app.feature('delete one account, and several at once', ['accounts.delete'], async ({ page, $, open, confirm, toast, api, text }) => {
    const ids = {};
    for (const name of ['One', 'Two', 'Three', 'Four']) ids[name] = (await api.post('/api/accounts', { name, type: 'cash', balance: 5, currency: 'GBP' })).id;
    await api.post('/api/transactions', { accountId: ids.One, date: dates.today(), description: 'Bus', amount: 2, type: 'debit' });
    await api.post('/api/transactions', { accountId: ids.Three, date: dates.today(), description: 'Tram', amount: 3, type: 'debit' });
    await cards();
    const del = async (name, held) => { if (held) app.expectHttp(409, `/api/accounts/${ids[name]}`); await card(name).hover(); await card(name).locator('.delete-account-btn').click(); };
    await del('One');
    await confirm(false);
    assert.ok(await saved('One'), 'saying no keeps it');
    await del('One', true);
    await confirm();
    assert.match(await confirm(false), /still has 1 transaction/);
    assert.ok(await saved('One'));
    await del('One');
    await confirm();
    await confirm();
    await toast('Account and its 1 transaction(s) deleted');
    assert.equal(await saved('One'), undefined);
    assert.equal(await card('One').count(), 0);

    for (const name of ['Two', 'Three']) { await card(name).hover(); await card(name).locator('.account-select-checkbox').check(); }
    assert.match(await text('#accounts-bulk-count'), /2/);
    await app.shot('bulk');
    await app.click('#accounts-bulk-delete-btn');
    assert.match(await confirm(), /Delete 2 accounts/);
    assert.match(await confirm(), /1 account still has transactions: Three/);
    await toast('2 accounts and 1 transaction(s) deleted');
    assert.deepEqual([await saved('Two'), await saved('Three')], [undefined, undefined]);
    assert.ok(await saved('Four'), 'one that was not ticked stays');
    assert.equal(await $('#accounts-bulk-toolbar').isVisible(), false);
});

app.feature('a debt with a promotional rate', ['accounts.promo'], async ({ page, $, open, toast, text, api, shot, click }) => {
    await cards();
    await edit('Blue card');
    await page.fill('#account-interest-rate', '24.9');
    await $('#account-promo-rate').scrollIntoViewIfNeeded();
    await page.fill('#account-promo-rate', '0');
    await submit();
    await toast('Please enter the date the promotional rate ends');
    await app.setDate('#account-promo-start', dates.day(20));
    await app.setDate('#account-promo-end', dates.day(10));
    await submit();
    await toast('must start before it ends');
    await app.setDate('#account-promo-start', dates.day(-10));
    await app.setDate('#account-promo-end', dates.day(100));
    await submit();
    await toast('Account saved successfully');
    const now = await saved('Blue card');
    assert.deepEqual([now.promoRate, now.promoStart, now.promoEnd, now.interestRate, now.balance], [0, dates.day(-10), dates.day(100), 24.9, -200]);
    await card('Blue card').locator('.account-name').click();
    await app.settle();
    assert.match(await text('#account-promo-display'), /0(\.00)?\s?%/);
    await shot('promo');
    await click('#edit-account-btn');
    await page.waitForFunction(() => document.getElementById('account-name').value === 'Blue card' && !document.querySelector('#account-form .modal-scroll')?.hasAttribute('inert'));
    await click('#account-promo-clear');
    await submit();
    await toast('Account saved successfully');
    assert.equal((await api.get(`/api/accounts/${now.id}`)).promoRate, null);
    assert.equal(await $('#account-promo-display').isVisible(), false);
});
