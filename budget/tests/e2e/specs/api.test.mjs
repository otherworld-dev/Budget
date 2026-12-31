import { deflateSync } from 'node:zlib';
import { apiFor, assert, browserTests, dates } from '../lib/app.mjs';
import { BASE } from '../lib/server.mjs';

const V1 = '/ocs/v2.php/apps/budget/api/v1';
const app = browserTests('api', {
    others: ['stranger'],
    seed: async (api, ctx) => {
        await api.post('/api/setup/initialize');
        await api.put('/api/settings', { default_currency: 'GBP' });
        const make = (body) => api.post('/api/accounts', { currency: 'GBP', ...body });
        const current = await make({ name: 'Current', type: 'checking', balance: 1000 });
        const savings = await make({ name: 'Savings', type: 'savings', balance: 50 });
        const categories = await api.get('/api/categories');
        const food = categories.find((c) => c.name === 'Groceries');
        const fuel = categories.find((c) => c.type === 'expense' && c.id !== food.id && !c.parentId === !food.parentId);
        const tag = await api.post('/api/tags/global', { name: 'Holiday', color: '#336699' });
        await api.post('/api/bills', { name: 'Rent', amount: 400, frequency: 'monthly', dueDay: Number(dates.day(5).slice(8)), accountId: current.id, nextDueDate: dates.day(5) });
        const theirs = await ctx.as('stranger').post('/api/accounts', { name: 'Private', type: 'checking', currency: 'GBP', balance: 9 });
        return { current, savings, food, fuel, tag, theirs };
    },
});

const v1 = async (method, path, body, opts = {}) => {
    const response = await ({ GET: app.api.get, DELETE: app.api.del }[method]
        ? { GET: (p, b, o) => app.api.get(p, o), DELETE: app.api.del }[method](V1 + path, body, { raw: true, ...opts })
        : { POST: app.api.post, PATCH: app.api.patch }[method](V1 + path, body, { raw: true, ...opts }));
    const text = await response.text();
    let data;
    try { data = JSON.parse(text).ocs?.data ?? JSON.parse(text); } catch { data = text; }
    return { status: response.status, data };
};
const ok = async (...args) => {
    const r = await v1(...args);
    assert.ok(r.status < 300, `${args[0]} ${args[1]} answered ${r.status}: ${JSON.stringify(r.data)}`);
    return r.data;
};
const balance = async (id) => (await ok('GET', '/accounts')).find((a) => a.id === id).balance;

/** A real one-colour PNG, so the type check on the bytes passes. */
function png() {
    const table = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
    const crc = (b) => { let c = 0xffffffff; for (const x of b) c = table[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
    const part = (type, data) => {
        const body = Buffer.concat([Buffer.from(type), data]);
        const out = Buffer.alloc(8); out.writeUInt32BE(data.length, 0); out.writeUInt32BE(crc(body), 4);
        return Buffer.concat([out.subarray(0, 4), body, out.subarray(4)]);
    };
    const head = Buffer.alloc(13); head.writeUInt32BE(8, 0); head.writeUInt32BE(8, 4); head.set([8, 2, 0, 0, 0], 8);
    return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), part('IHDR', head), part('IDAT', deflateSync(Buffer.alloc(8 * 25))), part('IEND', Buffer.alloc(0))]);
}
const upload = (field, bytes, name = 'receipt.png') => { const form = new FormData(); form.append(field, new Blob([bytes], { type: 'image/png' }), name); return { form }; };

app.feature('the read calls answer with the right figures', ['api.read'], async ({ data, user }) => {
    const info = await ok('GET', '');
    assert.equal(info.user_id, user);
    assert.equal(info.base_currency, 'GBP');
    assert.deepEqual(await ok('GET', '/'), info);
    const can = await ok('GET', '/capabilities');
    assert.equal(can.currency, 'GBP');
    assert.equal(can.splits_available, true);

    const accounts = await ok('GET', '/accounts');
    assert.deepEqual(accounts.map((a) => [a.name, a.balance, a.shared, a.closed]).sort(), [['Current', '1000.00', false, false], ['Savings', '50.00', false, false]]);
    assert.ok((await ok('GET', '/categories')).some((c) => c.id === data.food.id));
    assert.ok((await ok('GET', '/categories?type=income')).every((c) => c.type === 'income'));
    assert.deepEqual((await ok('GET', '/tags')).map((t) => t.name), ['Holiday']);

    const upcoming = await ok('GET', '/bills/upcoming?days=30');
    assert.deepEqual(upcoming.bills.map((b) => [b.name, b.amount, b.next_due_date, b.overdue]), [['Rent', '400.00', dates.day(5), false]]);

    await app.api.put(`/api/categories/${data.food.id}`, { budgetAmount: 200, budgetPeriod: 'monthly' });
    const spent = await ok('POST', '/transactions', { account_id: data.current.id, date: dates.today(), amount: '30.25', category_id: data.food.id, merchant: 'Grocer' });
    const status = await ok('GET', `/budget/status?month=${dates.month()}`);
    const line = status.categories.find((c) => c.category_id === data.food.id);
    assert.deepEqual([line.budgeted, line.spent, line.remaining], ['200.00', '30.25', '169.75']);
    const runway = await ok('GET', '/runway');
    assert.equal(runway.currency, 'GBP');
    await ok('DELETE', `/transactions/${spent.id}`);
});

app.feature('add, change, tag, reconcile and delete', ['api.write'], async ({ data }) => {
    const { current, food, tag } = data;
    const row = await ok('POST', '/transactions', { account_id: current.id, date: dates.day(-2), amount: '12.34', type: 'debit', merchant: 'Corner shop', category_id: food.id, idempotency_key: 'once-1' });
    assert.equal(row.amount, '12.34');
    assert.equal(await balance(current.id), '987.66');
    const again = await v1('POST', '/transactions', { account_id: current.id, date: dates.day(-2), amount: '12.34', type: 'debit', merchant: 'Corner shop', category_id: food.id, idempotency_key: 'once-1' });
    assert.equal(again.data.id, row.id, 'the same key must not add a second one');
    assert.equal(await balance(current.id), '987.66');

    const changed = await ok('PATCH', `/transactions/${row.id}`, { amount: '20.00', notes: 'Changed', tag_ids: [tag.id] });
    assert.deepEqual([changed.amount, changed.notes, changed.tags.map((t) => t.name)], ['20.00', 'Changed', ['Holiday']]);
    assert.equal(await balance(current.id), '980.00');
    assert.equal((await ok('GET', `/transactions/${row.id}`)).category_id, food.id);
    assert.ok((await ok('GET', '/transactions/recent?limit=5')).some((t) => t.id === row.id));

    const found = async (q) => (await ok('GET', `/transactions?${q}`)).transactions.map((t) => t.id);
    assert.deepEqual(await found(`tagId=${tag.id}`), [row.id]);
    assert.deepEqual(await found('search=corner'), [row.id]);
    assert.deepEqual(await found('amountMin=19.99&amountMax=20.01'), [row.id]);
    assert.deepEqual(await found(`status=cleared&dateFrom=${dates.day(-1)}`), []);
    assert.deepEqual(await found(`uncategorized=true&dateTo=${dates.today()}`), []);

    assert.equal((await ok('POST', `/transactions/${row.id}/reconcile`)).reconciled, true);
    assert.equal((await v1('DELETE', `/transactions/${row.id}`)).status, 409, 'a reconciled one asks first');
    assert.equal((await ok('DELETE', `/transactions/${row.id}/reconcile`)).reconciled, false);
    assert.equal((await ok('DELETE', `/transactions/${row.id}`)).deleted, true);
    assert.equal(await balance(current.id), '1000.00');
});

app.feature('split a transaction and join it again', ['api.write'], async ({ data }) => {
    const { current, food, fuel } = data;
    const row = await ok('POST', '/transactions', { account_id: current.id, date: dates.day(-1), amount: '30.00', merchant: 'Superstore' });
    await ok('POST', `/transactions/${row.id}/splits`, { splits: [{ amount: '10.00', category_id: food.id }, { amount: '20.00', category_id: fuel.id }] });
    const { splits } = await ok('GET', `/transactions/${row.id}/splits`);
    assert.deepEqual(splits.map((s) => [s.category_id, s.amount]), [[food.id, '10.00'], [fuel.id, '20.00']]);
    assert.equal((await v1('POST', `/transactions/${row.id}/splits`, { splits: [{ amount: '10.00' }, { amount: '5.00' }] })).status, 400, 'parts must add up');
    await ok('DELETE', `/transactions/${row.id}/splits?category_id=${food.id}`);
    const joined = await ok('GET', `/transactions/${row.id}`);
    assert.deepEqual([joined.is_split, joined.category_id, joined.amount], [false, food.id, '30.00']);
    await ok('DELETE', `/transactions/${row.id}`);
});

app.feature('a transfer moves money between two accounts', ['api.write'], async ({ data }) => {
    const out = await ok('POST', '/transactions', { account_id: data.current.id, transfer_account_id: data.savings.id, date: dates.today(), amount: '100.00', description: 'To savings' });
    assert.ok(out.linked_transaction_id);
    assert.deepEqual([await balance(data.current.id), await balance(data.savings.id)], ['900.00', '150.00']);
    const other = await ok('GET', `/transactions/${out.linked_transaction_id}`);
    assert.deepEqual([other.account_id, other.type, other.amount], [data.savings.id, 'credit', '100.00']);
    await ok('DELETE', `/transactions/${out.id}`);
    await ok('DELETE', `/transactions/${other.id}`);
    assert.deepEqual([await balance(data.current.id), await balance(data.savings.id)], ['1000.00', '50.00']);
});

app.feature('receipts go up and come back the same', ['api.write'], async ({ data }) => {
    const row = await ok('POST', '/transactions', { account_id: data.current.id, date: dates.today(), amount: '5.00', merchant: 'Cafe' });
    const picture = png();
    const receipt = await ok('POST', `/transactions/${row.id}/receipts`, undefined, upload('file', picture));
    assert.deepEqual((await ok('GET', `/transactions/${row.id}/receipts`)).map((r) => [r.id, r.mime_type, r.missing]), [[receipt.id, 'image/png', false]]);
    const back = await app.api.get(`${V1}/transactions/${row.id}/receipts/${receipt.id}/download`, { raw: true });
    assert.ok(Buffer.from(await back.arrayBuffer()).equals(picture));
    assert.equal((await ok('GET', `/transactions/${row.id}`)).has_receipt, true);
    await ok('DELETE', `/transactions/${row.id}`);
    assert.equal((await v1('POST', '/ocr/extract', undefined, upload('image', picture))).status, 412, 'no receipt reader is set up');
});

app.feature('what it must refuse', ['api.refusals'], async ({ data, api }) => {
    const { current, theirs } = data;
    const out = await fetch(`${BASE}${V1}/accounts`, { headers: { 'OCS-APIRequest': 'true', Accept: 'application/json' } });
    assert.equal(out.status, 401);
    assert.equal((await apiFor(api.user, 'wrong').get(`${V1}/accounts`, { raw: true })).status, 401);
    const post = async (body) => (await v1('POST', '/transactions', { account_id: current.id, date: dates.today(), amount: '1.00', merchant: 'x', ...body })).status;
    assert.equal(await post({ amount: 'lots' }), 400);
    assert.equal(await post({ amount: '-1.00' }), 400);
    assert.equal(await post({ date: '2026-02-31' }), 400);
    assert.ok([403, 404].includes(await post({ account_id: theirs.id })), 'someone else\'s account');
    assert.equal((await v1('GET', '/budget/status?month=soon')).status, 400);
    assert.equal((await v1('GET', '/transactions/999999999')).status, 404);

    const hidden = await app.as('stranger').post('/api/transactions', { accountId: theirs.id, date: dates.today(), amount: 3, type: 'debit', description: 'Hidden' });
    for (const [method, path, body] of [['GET', ''], ['PATCH', '', { amount: '1.00' }], ['DELETE', ''], ['GET', '/splits'], ['GET', '/receipts'], ['POST', '/reconcile', {}]]) {
        assert.equal((await v1(method, `/transactions/${hidden.id}${path}`, body)).status, 404, `${method} ${path} on someone else's transaction`);
    }
    assert.equal((await app.as('stranger').get(`/api/transactions/${hidden.id}`)).amount, 3);
    assert.ok(!(await ok('GET', '/accounts')).some((a) => a.id === theirs.id));
    assert.equal(await balance(current.id), '1000.00');
});
