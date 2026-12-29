import { assert, browserTests, dates } from '../lib/app.mjs';
import { BASE } from '../lib/server.mjs';

const app = browserTests('pensions', {
    seed: async (api) => {
        const bank = await api.post('/api/accounts', { name: 'Everyday', type: 'checking', currency: 'GBP', balance: 5000 });
        return { bank };
    },
});

const card = (name) => app.$('.pension-card', { hasText: name });
const pension = async (name) => (await app.api.get('/api/pensions')).find((p) => p.name === name);
const pot = async (name) => Number((await pension(name)).currentBalance);
const bank = async () => Number((await app.api.get('/api/accounts')).find((a) => a.id === app.data.bank.id).balance);
const pounds = (n) => `£${n.toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const activity = async () => (await app.$('#pension-activity-list .activity-item').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').replace('LINKED', 'linked').trim());
const chart = (name, set = 0) => app.page.evaluate(([n, s]) => { const { labels, datasets } = window.budgetApp.charts[n].data; return { labels: [...labels], data: [...datasets[s].data] }; }, [name, set]);

/** What a pot grows to, month by month: the interest, then the payment. */
function grow(value, monthly, yearly, years) {
    for (let m = 0; m < years * 12; m++) value += value * yearly / 12 + monthly;
    return value;
}

async function add(fields) {
    await app.click(await app.$('#empty-pensions-add-btn').isVisible() ? '#empty-pensions-add-btn' : '#add-pension-btn');
    await fill(fields);
    await app.click('#save-pension-btn');
    await app.toast('Pension added');
}

async function fill({ type, currency, ...rest }) {
    if (type) await app.$('#pension-type').selectOption(type);
    if (currency) await app.$('#pension-currency').selectOption(currency);
    for (const [key, value] of Object.entries(rest)) await app.$(`#pension-${key}`).fill(String(value));
}

async function openPension(name) {
    await app.open('pensions');
    await card(name).locator('.pension-view-btn').click();
    await app.$('#pension-detail-panel').waitFor();
    await app.settle();
}

/** Fill in one of the small boxes of the details and save it. */
async function record(box, button, said, values) {
    await app.click(button);
    for (const [id, value] of Object.entries(values)) {
        const el = app.$(`#${box} #${id}`);
        const kind = await el.evaluate((e) => (e.tagName === 'SELECT' ? 'select' : e.id.endsWith('-date') ? 'date' : 'text'));
        if (kind === 'select') await el.selectOption(value);
        else if (kind === 'date') await app.setDate(`#${id}`, value);
        else await el.fill(String(value));
    }
    await app.click(`#${box} [type=submit]`);
    await app.toast(said);
    await app.settle();
}

app.feature('a pension of each type is added and totalled', ['pensions.manage'], async ({ $, view, click, text, api, shot }) => {
    await view('pensions');
    await click('#empty-pensions-add-btn');
    await click('#save-pension-btn');
    assert.ok(await $('#pension-modal').isVisible(), 'a name is needed');
    await click('#pension-modal .cancel-btn');
    await add({ name: 'Works pension', type: 'workplace', provider: 'Aviva', currency: 'GBP', balance: '100000', monthly: '500', return: '6', 'retirement-age': '50', target: '300000' });
    await add({ name: 'My own', type: 'personal', currency: 'GBP', balance: '20000', return: '0' });
    await add({ name: 'Self run', type: 'sipp', currency: 'GBP', balance: '5000.50' });
    await add({ name: 'Old employer', type: 'defined_benefit', currency: 'GBP', income: '12000', transfer: '50000' });
    await add({ name: 'State', type: 'state', currency: 'GBP', income: '11500' });

    assert.equal((await api.get('/api/pensions')).length, 5);
    // 100,000 + 20,000 + 5,000.50 + the 50,000 transfer value
    assert.equal(await text('#pensions-total-worth'), '£175,000.50');
    assert.equal(await text('#pensions-count'), '5');
    const works = await card('Works pension').innerText();
    for (const part of ['Workplace', '£100,000.00', 'Aviva', '£500.00/month']) assert.ok(works.toLowerCase().includes(part.toLowerCase()), `${part} in ${works}`);
    assert.ok((await card('Old employer').innerText()).includes('£12,000.00/year'));
    assert.ok((await card('State').innerText()).includes('£11,500.00/year'));
    await shot('list');
});

app.feature('without a date of birth the plan runs 25 years, and it says so', ['pensions.forecast'], async ({ text, api }) => {
    await app.open('pensions');
    assert.ok((await text('#pensions-age-hint')).includes('Set your date of birth'));
    const { id } = await pension('My own');
    const plan = await api.get(`/api/pensions/${id}/projection`);
    assert.deepEqual([plan.yearsToRetirement, plan.projectedValue], [25, 20000], 'no return and no payments: it stays as it is');
});

app.feature('the projection follows from age, payments and return', ['pensions.forecast'], async ({ api, text, $, settle, shot }) => {
    // Turned 40 yesterday, so ten years to the retirement age of 50
    const born = new Date(); born.setDate(born.getDate() - 1); born.setFullYear(born.getFullYear() - 40);
    const birthdate = `${born.getFullYear()}-${String(born.getMonth() + 1).padStart(2, '0')}-${String(born.getDate()).padStart(2, '0')}`;
    const saved = await fetch(`${BASE}/ocs/v2.php/cloud/users/${api.user}`, {
        method: 'PUT', body: JSON.stringify({ key: 'birthdate', value: birthdate }),
        headers: { Authorization: `Basic ${Buffer.from(`${api.user}:${api.password}`).toString('base64')}`, 'OCS-APIRequest': 'true', 'Content-Type': 'application/json', Accept: 'application/json' },
    });
    assert.equal(saved.status, 200);

    await openPension('Works pension');
    const end = grow(100000, 500, 0.06, 10);
    assert.equal(end.toFixed(0), '263879');
    assert.equal(await text('#pension-projection-target-summary'), `Projected ${pounds(end)} of £300,000.00 target (${(end / 3000).toFixed(1).replace(/\.0$/, '')}% there)`);
    const nominal = await chart('pensionProjection');
    const year = new Date().getFullYear();
    assert.deepEqual(nominal.labels.map(Number), Array.from({ length: 11 }, (_, i) => year + i));
    nominal.data.forEach((v, i) => assert.ok(Math.abs(v - grow(100000, 500, 0.06, i)) < 0.01, `year ${i}: ${v}`));
    assert.deepEqual((await chart('pensionProjection', 1)).data, Array(11).fill(300000), 'the target line');
    // Today's money, at 2.5% a year
    await $('#pension-projection-realterms').check();
    await settle();
    const real = await chart('pensionProjection');
    real.data.forEach((v, i) => assert.ok(Math.abs(v - grow(100000, 500, 0.06, i) / 1.025 ** i) < 0.01, `year ${i} in today's money: ${v}`));
    await shot('details');

    const { id } = await pension('Works pension');
    const plan = await api.get(`/api/pensions/${id}/projection`);
    // Paying this much instead reaches the target
    assert.ok(Math.abs(grow(100000, plan.requiredMonthlyForTarget, 0.06, 10) - 300000) < 2);
});

app.feature('all pensions together', ['pensions.forecast'], async ({ text, $ }) => {
    await app.open('pensions');
    // The other two run to 65, so 25 years; 5% when no return was given
    const values = [grow(100000, 500, 0.06, 10), 20000, grow(5000.5, 0, 0.05, 25)];
    const total = values.reduce((a, b) => a + b);
    const near = async (selector, amount) => { const shown = Number((await text(selector)).replace(/[£,]/g, '')); assert.ok(Math.abs(shown - amount) < 0.02, `${selector}: ${shown}, not ${amount}`); };
    await near('#pensions-projected-value', total);
    // 4% of the pots and the two incomes
    await near('#pensions-projected-income', total * 0.04 + 12000 + 11500);
    assert.ok(!await $('#pensions-age-hint').isVisible());
});

app.feature('the details fill every line they show', ['pensions.manage'], async ({ $ }) => {
    await openPension('Works pension');
    const lines = await $('#pension-detail-panel .detail-item').evaluateAll((all) => all.filter((e) => e.checkVisibility()).map((e) => e.innerText.replace(/\s+/g, ' ').trim()));
    assert.deepEqual(lines.filter((l) => l.endsWith('--')), []);
});

app.feature('a defined benefit pension keeps its own retirement age', ['pensions.manage'], async ({ view, $, click, toast }) => {
    await view('pensions');
    await card('Old employer').locator('.pension-edit-btn').click();
    await $('#pension-db-retirement-age').fill('60');
    await click('#save-pension-btn');
    await toast('Pension updated');
    assert.equal((await pension('Old employer')).retirementAge, 60);
});

app.feature('balance updates, contributions and withdrawals move the pot and the bank', ['pensions.activity'], async ({ $, click, confirm, toast, text, api, data }) => {
    const balance = (value, date) => record('pension-balance-modal', '#update-balance-btn', 'Balance updated', { 'snapshot-balance': value, 'snapshot-date': date });
    await openPension('Works pension');
    await balance('90000', dates.day(-40));
    assert.equal(await text('#pension-detail-value'), '£100,000.00', 'an older balance is history');
    assert.deepEqual((await chart('pensionBalance')).data, [90000, 100000]);
    await $('#pension-activity-list .activity-item', { hasText: '£100,000.00' }).locator('.activity-delete-btn').click();
    await confirm();
    await toast('Deleted');
    assert.equal(await text('#pension-detail-value'), '£90,000.00');

    const contribution = (values) => record('pension-contribution-modal', '#add-contribution-btn', 'Contribution logged', values);
    await contribution({ 'contribution-amount': '500', 'contribution-date': dates.day(-10), 'contribution-source-account': String(data.bank.id), 'contribution-note': 'Bonus' });
    await contribution({ 'contribution-amount': '100', 'contribution-date': dates.day(-60) });
    await record('pension-withdrawal-modal', '#record-withdrawal-btn', 'Withdrawal recorded', { 'withdrawal-amount': '200', 'withdrawal-date': dates.day(-5), 'withdrawal-dest-account': String(data.bank.id) });
    // The 100 was before the last balance, which already had it
    assert.equal(await text('#pension-detail-value'), '£90,300.00');
    assert.equal(await bank(), 5000 - 500 + 200);
    assert.deepEqual(await activity(), [
        `Withdrawal to Everyday linked ${dates.day(-5)} −£200.00`,
        `Contribution from Everyday linked ${dates.day(-10)} Bonus +£500.00`,
        `Balance Update ${dates.day(-40)} £90,000.00`,
        `Contribution ${dates.day(-60)} +£100.00`,
    ]);
    const { totals } = await api.get(`/api/reports/summary?accountId=${data.bank.id}&startDate=${dates.day(-90)}&endDate=${dates.today()}`);
    assert.deepEqual([Number(totals.totalIncome), Number(totals.totalExpenses)], [0, 0], 'neither spending nor income');

    await $('#pension-activity-list .activity-item', { hasText: 'Bonus' }).locator('.activity-delete-btn').click();
    await confirm();
    await toast('Deleted');
    assert.equal(await text('#pension-detail-value'), '£89,800.00');
    assert.equal(await bank(), 5200, 'its bank row went with it');
    const { id } = await pension('Works pension');
    assert.equal((await api.get(`/api/pensions/${id}/contributions`)).length, 2);
    assert.equal((await api.get(`/api/pensions/${id}/snapshots`)).length, 1);
    await click('#pension-close-btn');
    assert.ok(!await $('#pension-detail-panel').isVisible());
});

app.feature('a linked contribution wears the Pension badge on the transactions page', ['pensions.activity'], async ({ $ }) => {
    await app.open('transactions');
    assert.ok((await $('#transactions-table tr, .transaction-row', { hasText: 'Pension withdrawal: Works pension' }).first().innerText()).includes('Pension'));
    assert.ok(await $('#transactions-view .pension-indicator').first().isVisible());
});

app.feature('scheduled contributions are added, recorded, undone and deleted', ['pensions.recurring'], async ({ $, page, click, confirm, toast, text, settle, data, shot }) => {
    await openPension('Works pension');
    assert.ok((await text('#pension-recurring-list')).includes('No scheduled contributions'));
    const due = dates.inMonth(-1, 15);
    await record('pension-recurring-modal', '#add-recurring-btn', 'Recurring contribution saved', { 'recurring-amount': '250', 'recurring-frequency': 'monthly', 'recurring-next-date': due, 'recurring-source-account': String(data.bank.id) });
    const row = () => text('#pension-recurring-list .recurring-item');
    assert.equal((await row()).toLowerCase(), `£250.00 · monthly · from everyday manual overdue next: ${due}`);
    await shot('schedule');
    const [pots, money] = [await pot('Works pension'), await bank()];

    await click('.recurring-post-btn');
    await confirm(false);
    assert.equal(await bank(), money);
    await click('.recurring-post-btn');
    assert.ok((await confirm()).includes(`Post the ${due} contribution of £250.00 from Everyday now?`));
    await page.locator('.undo-notification', { hasText: 'Contribution posted' }).waitFor();
    assert.ok((await row()).includes(`Next: ${dates.inMonth(0, 15)}`));
    assert.deepEqual([await pot('Works pension'), await bank()], [pots + 250, money - 250]);
    assert.ok((await activity())[0].startsWith(`Contribution from Everyday linked ${dates.today()}`), 'recorded with today\'s date');
    await page.locator('.undo-notification .undo-btn').click();
    await toast('Contribution undone');
    await settle();
    assert.ok((await row()).includes(`Next: ${due}`));
    assert.deepEqual([await pot('Works pension'), await bank()], [pots, money]);

    await click('.recurring-delete-btn');
    await confirm();
    await toast('Deleted');
    assert.ok((await text('#pension-recurring-list')).includes('No scheduled contributions'));
    assert.ok(await $('#add-recurring-btn').isVisible());
});

app.feature('a scheduled contribution is changed on the page', ['pensions.recurring'], async ({ $, page, click, toast, text, settle, api, data, shot }) => {
    await openPension('Works pension');
    const due = dates.day(12);
    await record('pension-recurring-modal', '#add-recurring-btn', 'Recurring contribution saved', { 'recurring-amount': '250', 'recurring-frequency': 'monthly', 'recurring-next-date': due, 'recurring-source-account': String(data.bank.id), 'recurring-note': 'Standing order' });
    const { id: pensionId } = await pension('Works pension');
    const only = async () => { const all = await api.get(`/api/pensions/${pensionId}/recurring`); assert.equal(all.length, 1); return all[0]; };
    const first = await only();

    await click('.recurring-edit-btn');
    assert.deepEqual(await page.evaluate(() => ['recurring-amount', 'recurring-frequency', 'recurring-next-date', 'recurring-source-account', 'recurring-note'].map((id) => document.getElementById(id).value)),
        ['250', 'monthly', due, String(data.bank.id), 'Standing order']);
    await shot('edit-schedule');
    await page.fill('#recurring-amount', '275.50');
    await page.check('#pension-recurring-form [name="autoPostEnabled"]');
    await click('#pension-recurring-modal [type=submit]');
    await toast('Recurring contribution saved');
    await settle();
    const second = await only();
    assert.deepEqual([second.id, Number(second.amount), second.nextDueDate, second.sourceAccountId, second.autoPostEnabled, second.note], [first.id, 275.5, due, data.bank.id, true, 'Standing order']);

    await click('.recurring-edit-btn');
    assert.ok(await page.isChecked('#pension-recurring-form [name="autoPostEnabled"]'));
    await page.selectOption('#recurring-source-account', '');
    await page.fill('#recurring-note', '');
    await app.setDate('#recurring-next-date', dates.day(20));
    await click('#pension-recurring-modal [type=submit]');
    await toast('Recurring contribution saved');
    await settle();
    const third = await only();
    assert.deepEqual([third.nextDueDate, third.sourceAccountId, third.note || null], [dates.day(20), null, null]);
    assert.ok((await text('#pension-recurring-list')).includes(`Next: ${dates.day(20)}`));

    // A new one starts empty, not from the one just changed
    await click('#add-recurring-btn');
    assert.deepEqual([await $('#recurring-amount').inputValue(), await $('#recurring-id').inputValue()], ['', '']);
    await click('#pension-recurring-modal .modal-actions .cancel-btn');
    await api.del(`/api/pensions/recurring/${first.id}`);
});

app.feature('a schedule changed through the API shows', ['pensions.recurring'], async ({ api, text }) => {
    const { id } = await pension('My own');
    const start = dates.inMonth(1, 28);
    const made = await api.post(`/api/pensions/${id}/recurring`, { amount: 80, frequency: 'monthly', nextDueDate: start, autoPostEnabled: false });
    await api.put(`/api/pensions/recurring/${made.id}`, { amount: 95, frequency: 'yearly', autoPostEnabled: true });
    await openPension('My own');
    assert.equal((await text('#pension-recurring-list .recurring-item')).toLowerCase(), `£95.00 · yearly auto next: ${start}`);
});

app.feature('a changed schedule is checked like a new one', ['pensions.recurring'], async ({ api }) => {
    const { id } = await pension('My own');
    const made = await api.post(`/api/pensions/${id}/recurring`, { amount: 10, frequency: 'monthly', nextDueDate: dates.inMonth(1, 5), autoPostEnabled: false });
    const refused = await api.put(`/api/pensions/recurring/${made.id}`, { amount: -5 }, { raw: true });
    assert.equal(refused.status, 400, 'a negative amount is refused, as it is for a new one');
});

app.feature('a pension is edited', ['pensions.manage'], async ({ $, view, click, toast, confirm, text }) => {
    await view('pensions');
    await card('Self run').locator('.pension-edit-btn').click();
    await fill({ name: 'SIPP at Vanguard', provider: 'Vanguard', monthly: '75', return: '7', 'retirement-age': '67', target: '90000' });
    await click('#save-pension-btn');
    await toast('Pension updated');
    assert.ok((await card('SIPP at Vanguard').innerText()).includes('£75.00/month'));
    await card('SIPP at Vanguard').locator('.pension-delete-btn').click();
    await confirm(false);
    assert.ok(await pension('SIPP at Vanguard'));
    assert.equal(await text('#pensions-count'), '5');
});

app.feature('boxes of a pension can be emptied again', ['pensions.manage'], async ({ $, view, click, toast }) => {
    await view('pensions');
    await card('SIPP at Vanguard').locator('.pension-edit-btn').click();
    assert.equal(await $('#pension-target').inputValue(), '90000');
    await fill({ provider: '', monthly: '', target: '' });
    await click('#save-pension-btn');
    await toast('Pension updated');
    const saved = await pension('SIPP at Vanguard');
    assert.deepEqual([saved.provider || '', Number(saved.monthlyContribution || 0), saved.projectionTarget], ['', 0, null]);
});

app.feature('the return rate comes back as it was typed', ['pensions.manage'], async ({ $, view }) => {
    await view('pensions');
    await $('.pension-card', { hasText: /SIPP/ }).locator('.pension-edit-btn').click();
    assert.equal(await $('#pension-return').inputValue(), '7');
    await app.click('#pension-modal .cancel-btn');
});

app.feature('deleting a pension leaves the bank alone', ['pensions.manage'], async ({ view, confirm, toast, text }) => {
    await view('pensions');
    const money = await bank();
    await card('Works pension').locator('.pension-delete-btn').click();
    await confirm();
    await toast('Pension deleted');
    assert.equal(await text('#pensions-count'), '4');
    assert.equal(await bank(), money);
});
