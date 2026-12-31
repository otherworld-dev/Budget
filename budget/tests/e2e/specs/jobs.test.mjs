import { assert, browserTests, dates } from '../lib/app.mjs';
import { MAIL, inServer, occ, php, runJob, runQueued } from '../lib/server.mjs';

// Jobs act on every user, so these run after the other files. admin: true
const app = browserTests('jobs', {
    seed: async (api) => {
        await api.post('/api/setup/initialize');
        await api.put('/api/settings', { default_currency: 'GBP' });
        const main = await api.post('/api/accounts', { name: 'Main', type: 'checking', currency: 'GBP', balance: 1000 });
        const savings = await api.post('/api/accounts', { name: 'Pot', type: 'savings', currency: 'GBP', balance: 5000 });
        const food = (await api.get('/api/categories')).find((c) => c.name === 'Groceries');
        return { main, savings, food };
    },
});

const messages = async () => (await app.api.get('/ocs/v2.php/apps/notifications/api/v2/notifications?format=json')).ocs.data.filter((n) => n.app === 'budget');
const told = async (pattern) => (await messages()).filter((n) => pattern.test(`${n.subject} ${n.message}`));
const mails = async () => {
    const found = (await (await fetch(`${MAIL}/api/v1/search?query=${encodeURIComponent(`to:${app.user}@example.org`)}`)).json()).messages;
    return Promise.all(found.map(async (m) => (await fetch(`${MAIL}/api/v1/message/${m.ID}`)).json()));
};
const balance = async (id) => Number((await app.api.get(`/api/accounts/${id}`)).balance);
/** Change stored rows directly: only time itself can otherwise make them old. */
const sql = (query, ...values) => php(`\\OCP\\Server::get(\\OCP\\IDBConnection::class)->executeStatement(${JSON.stringify(query).replaceAll('$', '\\$')}, json_decode(base64_decode('${Buffer.from(JSON.stringify(values)).toString('base64')}'), true));`);

app.feature('a reminder and an overdue notice are sent, once each', ['jobs.bill-reminder'], async ({ api, data }) => {
    const base = { accountId: data.main.id, frequency: 'monthly', reminderDays: 3, createTransaction: false };
    await api.post('/api/bills', { ...base, name: 'Water due soon', amount: 21.5, startDate: dates.day(2), dueDay: Number(dates.day(2).slice(8)) });
    await api.post('/api/bills', { ...base, name: 'Gas not yet', amount: 33, startDate: dates.day(12), dueDay: Number(dates.day(12).slice(8)) });
    const late = await api.post('/api/bills', { ...base, name: 'Phone is late', amount: 9, startDate: dates.day(5), dueDay: Number(dates.day(5).slice(8)) });
    await sql('UPDATE *PREFIX*budget_bills SET next_due_date = ? WHERE id = ?', dates.day(-2), late.id);
    await runJob('BillReminderJob');
    await runJob('BillReminderJob');
    assert.equal((await told(/Water due soon/)).length, 1);
    assert.match(JSON.stringify(await told(/Water due soon/)), /21\.50/);
    assert.equal((await told(/Phone is late/)).length, 1);
    assert.match(JSON.stringify(await told(/Phone is late/)), /overdue/i);
    assert.equal((await told(/Gas not yet/)).length, 0);
});

app.feature('auto-pay pays a due bill once and says so', ['jobs.scheduled'], async ({ api, data }) => {
    const before = await balance(data.main.id);
    const bill = await api.post('/api/bills', { name: 'Paid by itself', amount: 40, accountId: data.main.id, frequency: 'monthly', autoPayEnabled: true,
        startDate: dates.today(), dueDay: Number(dates.today().slice(8)) });
    await runJob('BillReminderJob');
    await runJob('BillReminderJob');
    assert.equal(await balance(data.main.id), before - 40);
    assert.ok((await api.get(`/api/bills/${bill.id}`)).nextDueDate > dates.today());
    assert.equal((await told(/Paid by itself/)).length, 1);
});

app.feature('income is recorded by itself on its day', ['jobs.scheduled'], async ({ api, data }) => {
    const before = await balance(data.main.id);
    await api.post('/api/recurring-income', { name: 'Wages', amount: 700, accountId: data.main.id, frequency: 'monthly', autoCreateEnabled: true,
        startDate: dates.today(), expectedDay: Number(dates.today().slice(8)), nextExpectedDate: dates.today() });
    await runJob('BillReminderJob');
    await runJob('BillReminderJob');
    assert.equal(await balance(data.main.id), before + 700);
    assert.equal((await told(/Wages/)).length, 1);
});

app.feature('a scheduled transaction counts once its day comes', ['jobs.scheduled'], async ({ api, data }) => {
    const before = await balance(data.main.id);
    const row = await api.post('/api/transactions', { accountId: data.main.id, date: dates.day(4), amount: 60, type: 'debit', description: 'Later' });
    assert.equal(row.status, 'scheduled');
    await runJob('ScheduledTransactionJob');
    assert.equal(await balance(data.main.id), before);
    await sql('UPDATE *PREFIX*budget_transactions SET date = ? WHERE id = ?', dates.today(), row.id);
    await runJob('ScheduledTransactionJob');
    assert.equal(await balance(data.main.id), before - 60);
    assert.equal((await api.get(`/api/transactions/${row.id}`)).status, 'cleared');
});

app.feature('the summary comes as a notification and an email, once a week', ['jobs.digest'], async ({ api, data }) => {
    await api.put('/api/settings', { digest_enabled: 'true', digest_frequency: 'weekly', digest_email_enabled: 'true' });
    await api.post('/api/transactions', { accountId: data.main.id, date: dates.day(-7), amount: 12.34, type: 'debit', description: 'Lunch', categoryId: data.food.id });
    for (let i = 0; i < 2; i++) { await runJob('DigestJob'); await runQueued('UserDigestJob', app.user); }
    assert.equal((await told(/digest/i)).length, 1);
    const sent = (await mails()).filter((m) => /digest/i.test(m.Subject));
    assert.equal(sent.length, 1);
    assert.match(sent[0].Text, /£/);
    assert.match(sent[0].HTML, /12\.34|Groceries/);
});

app.feature('going over a budget is told about, unless switched off', ['jobs.digest', 'settings.notifications'], async ({ api, data }) => {
    await api.put('/api/settings', { notification_budget_alert: 'false', digest_enabled: 'false' });
    await api.post(`/api/categories/${data.food.id}/budget`, { amount: 50 }).catch(() => api.put(`/api/categories/${data.food.id}`, { budgetAmount: 50, budgetPeriod: 'monthly' }));
    await api.post('/api/transactions', { accountId: data.main.id, date: dates.today(), amount: 80, type: 'debit', description: 'Feast', categoryId: data.food.id });
    await runJob('DigestJob');
    await runQueued('UserDigestJob', app.user);
    assert.equal((await told(/Groceries/)).length, 0);
    await api.put('/api/settings', { notification_budget_alert: 'true' });
    await runJob('DigestJob');
    await runQueued('UserDigestJob', app.user);
    assert.equal((await told(/Groceries/)).length, 1);
});

app.feature('last month\'s report is filed and emailed, once', ['jobs.scheduled-report'], async ({ api, data }) => {
    await api.post('/api/transactions', { accountId: data.main.id, date: dates.inMonth(-1, 10), amount: 25, type: 'debit', description: 'Old lunch', categoryId: data.food.id });
    await api.put('/api/settings', { report_files_enabled: 'true', report_email_enabled: 'true' });
    await runJob('ScheduledReportJob');
    await runJob('ScheduledReportJob');
    const files = (await inServer(['find', `/var/www/html/data/${app.user}/files`, '-name', '*.pdf'])).trim().split('\n').filter(Boolean);
    assert.equal(files.length, 1);
    assert.ok(files[0].includes(dates.month(-1)), files[0]);
    assert.equal((await inServer(['head', '-c', '5', files[0]])), '%PDF-');
    const sent = (await mails()).filter((m) => m.Attachments?.length);
    assert.equal(sent.length, 1);
    assert.match(sent[0].Attachments[0].FileName, /\.pdf$/);
});

app.feature('net worth is noted and interest brought up to date', ['jobs.snapshots'], async ({ api, data }) => {
    await runJob('NetWorthSnapshotJob');
    await runJob('NetWorthSnapshotJob');
    const list = await api.get('/api/net-worth/snapshots');
    const today = (Array.isArray(list) ? list : list.snapshots).filter((s) => s.date === dates.today());
    assert.equal(today.length, 1, 'one a day');
    assert.equal(Number(today[0].netWorth), await balance(data.main.id) + await balance(data.savings.id));
    await api.put(`/api/accounts/${data.savings.id}`, { interestEnabled: true, interestRate: 3.65, compoundingFrequency: 'simple' });
    await sql('UPDATE *PREFIX*budget_interest_rates SET effective_date = ? WHERE account_id = ?', dates.day(-100), data.savings.id);
    await runJob('InterestAccrualJob');
    const stored = await php(`echo \\OCP\\Server::get(\\OCP\\IDBConnection::class)->executeQuery('SELECT accrued_interest FROM *PREFIX*budget_accounts WHERE id = ${data.savings.id}')->fetchOne();`);
    const shown = await api.get(`/api/accounts/${data.savings.id}/interest`);
    assert.equal(Number(stored), Number(shown.accruedInterest));
});

app.feature('exchange rates are fetched', ['jobs.rates'], async ({ api }) => {
    await runJob('ExchangeRateUpdateJob');
    assert.match(JSON.stringify(await api.get('/api/exchange-rates')), /"USD":\{"ratePerEur"/);
});

app.feature('old uploads and old log lines go, new ones stay', ['jobs.cleanup'], async () => {
    const dir = (await inServer(['bash', '-c', 'd=$(ls -d /var/www/html/data/appdata_*)/budget/imports; mkdir -p "$d"; echo a > "$d/e2e-old.csv"; echo b > "$d/e2e-new.csv"; echo "$d"'])).trim();
    await occ('files:scan-app-data', 'budget');
    await sql('UPDATE *PREFIX*filecache SET mtime = ? WHERE name = ?', Math.floor(Date.now() / 1000) - 25 * 3600, 'e2e-old.csv');
    await inServer(['touch', '-d', '25 hours ago', `${dir}/e2e-old.csv`]);
    await runJob('CleanupImportFilesJob');
    const left = await inServer(['ls', dir]);
    assert.ok(!left.includes('e2e-old.csv') && left.includes('e2e-new.csv'), left);

    const count = async (action) => Number(await php(`echo \\OCP\\Server::get(\\OCP\\IDBConnection::class)->executeQuery("SELECT COUNT(*) FROM *PREFIX*budget_audit_log WHERE action = '${action}' AND user_id = '${app.user}'")->fetchOne();`));
    for (const [action, days] of [['e2e_old', 91], ['e2e_new', 89]]) {
        await sql('INSERT INTO *PREFIX*budget_audit_log (user_id, action, created_at) VALUES (?, ?, ?)', app.user, action, `${dates.day(-days)} 12:00:00`);
    }
    await runJob('CleanupAuditLogsJob');
    assert.deepEqual([await count('e2e_old'), await count('e2e_new')], [0, 1]);
});

app.feature('data of a deleted user is listed, then removed only with --force', ['jobs.cleanup'], async ({ api }) => {
    const id = `${app.user}-gone`;
    await sql('INSERT INTO *PREFIX*budget_settings (user_id, "key", value, created_at, updated_at) VALUES (?, ?, ?, ?, ?)', id, 'date_format', 'Y-m-d', `${dates.today()} 00:00:00`, `${dates.today()} 00:00:00`);
    assert.match(await occ('budget:purge-deleted-users', '--user', id), /Nothing was changed/);
    assert.match(await occ('budget:purge-deleted-users', '--user', app.user, '--force'), /user exists/);
    assert.match(await occ('budget:purge-deleted-users', '--user', id, '--force'), /Removed the Budget data/);
    assert.match(await occ('budget:purge-deleted-users', '--user', id), /No Budget data/);
    assert.ok((await api.get('/api/accounts')).length >= 2);
});
