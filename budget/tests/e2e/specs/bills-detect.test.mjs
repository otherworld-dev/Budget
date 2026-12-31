import { assert, browserTests, dates } from '../lib/app.mjs';
import { BASE } from '../lib/server.mjs';

const app = browserTests('bills-detect', {
    seed: async (api) => {
        const account = await api.post('/api/accounts', { name: 'Everyday', type: 'checking', currency: 'GBP', balance: 5000 });
        const home = await api.post('/api/categories', { name: 'Home', type: 'expense' });
        const pay = (date, amount, description, type = 'debit') =>
            api.post('/api/transactions', { accountId: account.id, date, amount, type, description, categoryId: type === 'debit' ? home.id : null });
        for (const n of [-6, -5, -4, -3, -2, -1]) {
            await pay(dates.inMonth(n, 14), 9.99, 'FILMFLIX 88123');
            await pay(dates.inMonth(n, 20), 1500, 'PAYROLL', 'credit');
        }
        for (const n of [-42, -35, -28, -21, -14, -7]) await pay(dates.day(n), 11, 'VEG BOX');
        for (const n of [-4, -3, -2, -1]) await pay(dates.inMonth(n, 3), 40, 'GYM CLUB');
        for (const n of [-40, -33, -9, -8]) await pay(dates.day(n), 3 - n, 'Corner shop');
        return { account, home };
    },
});

const card = (name) => app.page.locator('#bills-list .bill-card').filter({ has: app.page.locator('.bill-name', { hasText: name }) });
const bills = () => app.api.get('/api/bills');
const clear = async () => { for (const b of await bills()) await app.api.del(`/api/bills/${b.id}`); };

app.feature('detect recurring bills', ['bills.detect'], async ({ $, click, toast, api, data, shot }) => {
    await app.view('bills');
    await click('#detect-bills-btn');
    const items = $('#detected-bills-list .detected-bill-item');
    await items.first().waitFor();
    const found = (await items.allInnerTexts()).map((s) => s.replace(/\s+/g, ' '));
    assert.equal(found.length, 3, `what repeats and goes out: ${found}`);
    assert.ok(found.some((s) => /FILMFLIX.*£9\.99.*monthly/i.test(s)) && found.some((s) => /VEG BOX.*£11\.00.*weekly/i.test(s)) && found.some((s) => /GYM CLUB.*£40\.00.*monthly/i.test(s)), String(found));
    await shot('detected');
    for (const box of await items.locator('input').all()) await box.uncheck();
    await click('#add-selected-bills-btn');
    await toast('Please select at least one bill');
    await items.filter({ hasText: 'FILMFLIX' }).locator('input').check();
    await items.filter({ hasText: 'VEG BOX' }).locator('input').check();
    await click('#add-selected-bills-btn');
    await toast('2 bills added successfully');
    const made = await bills();
    const film = made.find((b) => /film/i.test(b.name));
    const veg = made.find((b) => /veg/i.test(b.name));
    assert.deepEqual([film.frequency, film.dueDay, Number(film.amount), film.accountId, film.categoryId], ['monthly', 14, 9.99, data.account.id, data.home.id]);
    assert.equal(film.nextDueDate.slice(8), '14');
    assert.equal(veg.frequency, 'weekly');
    assert.ok([dates.today(), dates.day(7)].includes(veg.nextDueDate), `it goes on in step with the payments so far: ${veg.nextDueDate}`);
    await click('#detect-bills-btn');
    await items.first().waitFor();
    assert.equal(await items.count(), 1, 'what is a bill already is not found again');
    await click('#cancel-detected-btn');
    assert.ok(!await $('#detected-bills-panel').isVisible());
    await clear();
    assert.ok(api);
});

app.feature('suggested bills: create one, dismiss the others', ['bills.detect'], async ({ $, click, text, confirm, toast, shot }) => {
    await app.open('bills');
    const row = (name) => $('#bill-suggestions-list .bill-suggestion-row', { hasText: new RegExp(name, 'i') });
    await row('filmflix').waitFor();
    assert.equal(await text('#bill-suggestions-count'), '3');
    await shot('suggestions');
    await row('filmflix').locator('.bill-suggestion-create').click();
    await toast(/Bill ".*" created/);
    await app.settle();
    assert.equal(await card(/filmflix/i).count(), 1);
    assert.equal(await row('filmflix').count(), 0);
    await row('gym').locator('.bill-suggestion-dismiss').click();
    await app.settle();
    assert.deepEqual([await row('gym').count(), await text('#bill-suggestions-count')], [0, '1']);
    await app.open('bills');
    assert.equal(await row('gym').count(), 0, 'dismissed for good');
    await click('#bill-suggestions-dismiss-all');
    await confirm(false);
    assert.equal(await row('veg').count(), 1);
    await click('#bill-suggestions-dismiss-all');
    await confirm();
    assert.ok(!await $('#bill-suggestions-card').isVisible());
    await clear();
});

app.feature('calendar feed and export', ['bills.calendar-feed'], async ({ $, click, confirm, toast, api, data, shot }) => {
    await clear();
    const make = (name, amount, extra) => api.post('/api/bills', { name, amount, accountId: data.account.id, createTransaction: false, ...extra });
    await make('Rent; flat 2, top', 650, { frequency: 'weekly', startDate: dates.day(6) });
    await make('Tax', 90, { frequency: 'one-time', startDate: dates.day(30) });
    await make('Old', 5, { frequency: 'weekly', startDate: dates.day(2), endDate: dates.day(10) });
    await app.open('bills');
    await click('#bills-calendar-feed-btn');
    await $('#calendar-feed-modal').waitFor();
    const address = await $('#calendar-feed-url').inputValue();
    assert.match(address, /^webcals?:\/\/.*\/feed\/bills\.ics/);
    await shot('feed');
    // Anybody with the address can read it, without signing in
    const read = async (url) => fetch(url.replace(/^webcals?:\/\/[^/]+/, BASE));
    const events = (ics) => ics.replace(/\r?\n[ \t]/g, '').split('BEGIN:VEVENT').slice(1).map((e) => {
        const line = (key) => (e.match(new RegExp(`^${key}[^:]*:(.*)$`, 'm')) || [])[1]?.trim();
        return [line('DTSTART'), line('SUMMARY')];
    });
    const answer = await read(address);
    assert.equal(answer.status, 200);
    assert.match(answer.headers.get('content-type'), /text\/calendar/);
    const all = events(await answer.text());
    const on = (n) => dates.day(n).replaceAll('-', '');
    const rent = all.filter((e) => /Rent/.test(e[1]));
    assert.deepEqual(rent.slice(0, 3).map((e) => e[0]), [on(6), on(13), on(20)]);
    assert.match(rent[0][1], /Rent\\; flat 2\\, top.*650/);
    assert.ok(rent.length >= 51 && rent.length <= 53, `a year of weeks: ${rent.length}`);
    assert.deepEqual(all.filter((e) => /Tax/.test(e[1])).map((e) => e[0]), [on(30)]);
    assert.deepEqual(all.filter((e) => /Old/.test(e[1])).map((e) => e[0]), [on(2), on(9)], 'none after its end');

    // A new address stops the old one
    await click('#calendar-feed-regenerate');
    assert.match(await confirm(false), /will stop updating/);
    assert.equal(await $('#calendar-feed-url').inputValue(), address);
    await click('#calendar-feed-regenerate');
    await confirm();
    await toast('New link generated');
    const fresh = await $('#calendar-feed-url').inputValue();
    assert.notEqual(fresh, address);
    assert.ok((await read(address)).status >= 400, 'the old one is dead');
    assert.equal((await read(fresh)).status, 200);
    await click('#calendar-feed-close');
    await app.open('bills');
    await click('#bills-calendar-feed-btn');
    assert.equal(await $('#calendar-feed-url').inputValue(), fresh);
    await click('#calendar-feed-close');

    // The calendar as a file; the button for it is on the reports page
    const next = new Date().getFullYear() + 1;
    await make('Phone', 20, { frequency: 'monthly', dueDay: 31 });
    const file = await api.post('/api/bills/export-calendar', { format: 'csv', year: next }, { raw: true });
    assert.equal(file.status, 200);
    const lines = (await file.text()).split(/\r?\n/);
    assert.match(lines.find((l) => l.includes('Phone')), /Phone.*(20(\.00)?\D+){12}.*240/);
    const oldRuns = [2, 9].some((n) => dates.day(n).startsWith(String(next)));
    assert.equal(lines.some((l) => /^"?Old/.test(l)), oldRuns, 'a bill that has ended is only in the years it ran');
    const pdf = await api.post('/api/bills/export-calendar', { format: 'pdf', year: next }, { raw: true });
    assert.equal(Buffer.from(await pdf.arrayBuffer()).subarray(0, 5).toString(), '%PDF-');
});
