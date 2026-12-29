/** Statements dropped into a Nextcloud folder: imported by themselves, or held for review. */
import { assert, browserTests, dates } from '../lib/app.mjs';
import { BASE, php, runJob } from '../lib/server.mjs';
import { as, ledger, wizard } from './import-help.mjs';

const app = browserTests('import-folder', {
    seed: async (api) => {
        const account = (name) => api.post('/api/accounts', { name, type: 'checking', currency: 'GBP', balance: 0 });
        await api.post('/api/import-templates', {
            name: 'Semicolons', format: 'csv', delimiter: ';', skipFirstRow: true, mapping: { date: 'Day', amount: 'Sum', description: ['Text'], skipFirstRow: true, applyRules: false },
        });
        return { auto: await account('Automatic'), held: await account('Held'), job: await account('By the job') };
    },
});
const it = wizard(app);
const d = (n) => dates.day(-n);

const dav = (method, path, body, headers = {}) => fetch(`${BASE}/remote.php/dav/files/${app.user}/${path.split('/').map(encodeURIComponent).join('/')}`, {
    method, body, headers: { Authorization: `Basic ${Buffer.from(`${app.user}:${app.api.password}`).toString('base64')}`, ...headers },
});
/** The names in a folder; null when there is no such folder */
const list = async (path) => {
    const answer = await dav('PROPFIND', path, undefined, { Depth: '1' });
    if (answer.status === 404) return null;
    return [...(await answer.text()).matchAll(/<d:href>([^<]+)<\/d:href>/g)].slice(1).map((m) => decodeURIComponent(m[1]).replace(/\/$/, '').split('/').pop()).sort();
};
/** Put a file there as if it had arrived ten minutes ago; `fresh` leaves it just uploaded */
const drop = async (path, content, fresh = false) => {
    const answer = await dav('PUT', path, content);
    assert.ok(answer.ok, `${path}: ${answer.status}`);
    if (fresh) return;
    const id = parseInt(answer.headers.get('oc-fileid'), 10);
    await php(`$db = \\OCP\\Server::get(\\OCP\\IDBConnection::class); $then = time() - 600;
        $db->executeStatement('UPDATE *PREFIX*filecache SET mtime = ?, storage_mtime = ? WHERE fileid = ?', [$then, $then, ${id}]);
        $db->executeStatement('UPDATE *PREFIX*filecache_extended SET upload_time = ? WHERE fileid = ?', [$then, ${id}]);`);
};
const told = async () => (await app.api.get('/ocs/v2.php/apps/notifications/api/v2/notifications?format=json')).ocs.data
    .filter((n) => n.app === 'budget').map((n) => `${n.subject} ${n.message}`.replace(/\s+/g, ' ').trim());
const statement = (...rows) => ['Day;Text;Sum', ...rows.map(([day, text, sum]) => `${as('DD.MM.YYYY', day)};${text};${sum}`)].join('\n');
const add = async (name, account, mode = 'auto', template = 'Semicolons (CSV)') => {
    await app.$('#import-folder-name').fill(name);
    await app.$('#import-folder-account').selectOption({ label: account });
    await app.$('#import-folder-template').selectOption(template && { label: template });
    await app.$('#import-folder-mode').selectOption(mode);
    await app.click('#import-folder-add button[type="submit"]');
};
const checkNow = async () => { await app.click('#import-folders-check'); return app.text('#import-folders-status'); };
const row = (name) => app.$('#import-folders-list tr', { hasText: name });

app.feature('a dropped statement is imported and moved away', ['import.folder'], async ({ api, data, view, text, $, shot }) => {
    await view('settings');
    assert.match(await text('#import-folders-empty'), /No subfolders yet/);
    await add('Bank', 'Automatic');
    assert.deepEqual([await row('Bank').locator('[data-field="mode"]').inputValue(), await row('Bank').locator('[data-field="enabled"]').isChecked()], ['auto', true]);
    assert.deepEqual(await list('Budget/Import'), ['Bank']);
    assert.equal(await checkNow(), 'Nothing to import');

    await drop('Budget/Import/Bank/may.csv', statement([d(6), 'Rent', '-1.200,50'], [d(5), 'Wages', '2.000,00'], ['not-a-day', 'Odd', '1']));
    assert.equal(await checkNow(), '1 file imported');
    await shot('settings');
    const rows = [`${d(6)} -1200.50 Rent`, `${d(5)} 2000.00 Wages`];
    assert.deepEqual(await ledger(api, data.auto), rows);
    assert.deepEqual(await list('Budget/Import/Bank'), ['Imported']);
    assert.deepEqual(await list('Budget/Import/Bank/Imported'), ['may.csv']);
    assert.match((await told())[0], /may\.csv imported into Automatic .*2 .*1/);

    // The same statement again, and one that is still arriving
    await drop('Budget/Import/Bank/may.csv', statement([d(6), 'Rent', '-1.200,50'], [d(5), 'Wages', '2.000,00'], [d(4), 'Gym', '-30,00']));
    await drop('Budget/Import/Bank/late.csv', statement([d(1), 'Too early', '-1,00']), true);
    assert.equal(await checkNow(), '1 file imported, 1 file still uploading or waiting its turn');
    assert.deepEqual(await ledger(api, data.auto), [...rows, `${d(4)} -30.00 Gym`]);
    assert.deepEqual(await list('Budget/Import/Bank'), ['Imported', 'late.csv']);
    assert.equal((await list('Budget/Import/Bank/Imported')).length, 2, 'neither file replaced the other');
    assert.equal(await $('.budget-toast.error').count(), 0);
});

app.feature('a file that cannot be imported goes to Failed, with the reason', ['import.folder'], async ({ api, data }) => {
    const before = await ledger(api, data.auto);
    await dav('DELETE', 'Budget/Import/Bank/late.csv');
    await drop('Budget/Import/Bank/other.csv', `When,What,How much\n${d(1)},Thing,-1`);
    await drop('Budget/Import/Bank/note.pdf', '%PDF-1.4 hello');
    await runJob('ImportFolderJob');
    assert.deepEqual(await list('Budget/Import/Bank/Failed'), ['note.pdf', 'other.csv']);
    const said = await told();
    assert.match(said.find((s) => s.startsWith('other.csv')), /could not be imported.*(Day|Sum|Text).*Failed folder/);
    assert.match(said.find((s) => s.startsWith('note.pdf')), /This type of file cannot be imported/);
    assert.deepEqual(await ledger(api, data.auto), before);
});

app.feature('a file held for review is checked, then imported or skipped', ['import.folder'], async ({ api, data, view, $, confirm, shot }) => {
    await view('settings');
    await add('Card', 'Held', 'review');
    await drop('Budget/Import/Card/one.csv', statement([d(3), 'Cinema', '-12,00'], [d(2), 'Snack', '-4,50']));
    await drop('Budget/Import/Card/two.csv', statement([d(3), 'Never', '-99,00']));
    assert.equal(await checkNow(), '2 files ready to review');
    assert.deepEqual(await ledger(api, data.held), [], 'nothing is imported yet');
    assert.deepEqual(await list('Budget/Import/Card/Review'), ['one.csv', 'two.csv']);
    assert.ok((await told()).some((s) => /one\.csv is ready to review.*Held/.test(s)));

    await view('import');
    const waiting = (name) => $('#import-review-list li', { hasText: name });
    assert.match(await waiting('one.csv').innerText(), /Card, into Held/);
    await shot('review');
    await waiting('one.csv').locator('[data-action="review"]').click();
    await $('#import-step-2.active').waitFor();
    await app.settle();
    assert.equal(await $('#import-preset option:checked').textContent(), 'Semicolons');
    await it.next();
    await app.settle();
    assert.equal(await $('#import-account').inputValue(), String(data.held.id));
    assert.deepEqual((await it.preview()).map((r) => [r[1], r[2]]), [['Cinema', '-£12.00'], ['Snack', '-£4.50']]);
    // Closing the steps leaves it waiting
    await app.click('#cancel-import-btn');
    assert.deepEqual(await list('Budget/Import/Card/Review'), ['one.csv', 'two.csv']);
    await waiting('one.csv').locator('[data-action="review"]').click();
    await $('#import-step-2.active').waitFor();
    await app.settle();
    await it.next();
    await app.settle();
    await it.run();
    assert.deepEqual(await ledger(api, data.held), [`${d(3)} -12.00 Cinema`, `${d(2)} -4.50 Snack`]);
    assert.deepEqual(await list('Budget/Import/Card/Imported'), ['one.csv']);
    assert.equal(await waiting('one.csv').count(), 0);

    await waiting('two.csv').locator('[data-action="skip"]').click();
    assert.match(await confirm(), /Skip two\.csv\?/);
    await app.settle();
    assert.equal(await $('#import-review-queue').isVisible(), false);
    assert.deepEqual(await list('Budget/Import/Card/Skipped'), ['two.csv']);
    assert.equal((await ledger(api, data.held)).length, 2);
});

app.feature('the background job imports, and leaves alone what was there before', ['jobs.import-folder', 'import.folder'], async ({ api, data, view, toast }) => {
    await dav('MKCOL', 'Budget/Import/Later');
    await drop('Budget/Import/Later/old.csv', statement([d(9), 'Old', '-9,00']));
    await view('settings');
    await add('Later', 'By the job');
    assert.match(await toast(/already holds/), /Later already holds a file/);
    await drop('Budget/Import/Later/new.csv', statement([d(2), 'New', '-2,00']));
    await runJob('ImportFolderJob');
    assert.deepEqual(await ledger(api, data.job), [`${d(2)} -2.00 New`]);
    assert.deepEqual(await list('Budget/Import/Later'), ['Imported', 'old.csv']);

    // Switched off, nothing happens
    await row('Later').locator('[data-field="enabled"]').uncheck();
    await app.settle();
    await drop('Budget/Import/Later/off.csv', statement([d(1), 'Off', '-1,00']));
    await runJob('ImportFolderJob');
    assert.equal((await ledger(api, data.job)).length, 1);
    await row('Later').locator('[data-field="enabled"]').check();
    await app.settle();
    await runJob('ImportFolderJob');
    assert.deepEqual(await ledger(api, data.job), [`${d(2)} -2.00 New`, `${d(1)} -1.00 Off`]);
});

app.feature('a subfolder is changed and removed; what cannot be is refused', ['import.folder'], async ({ api, data, view, $, confirm, toast, expectHttp }) => {
    await view('settings');
    expectHttp(400, '/api/import-folders');
    await add('Bank', 'Automatic');
    await toast(/already|exist/i);
    await row('Later').locator('[data-field="accountId"]').selectOption(String(data.held.id));
    await app.settle();
    const saved = async () => (await api.get('/api/import-folders')).folders;
    assert.equal((await saved()).find((f) => f.name === 'Later').accountId, data.held.id);
    assert.equal((await api.put(`/api/accounts/${data.held.id}`, { closed: true }, { raw: true })).status, 400, 'an account a folder posts into stays open');
    await row('Later').locator('button').click();
    assert.match(await confirm(), /Stop importing from Later\? The folder stays/);
    assert.equal(await row('Later').count(), 0);
    assert.deepEqual((await saved()).map((f) => f.name), ['Bank', 'Card']);
    assert.ok((await list('Budget/Import/Later')).includes('old.csv'));
    assert.equal(await $('#import-folders-list tr').count(), 2);
});
