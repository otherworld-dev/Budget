/**
 * Share expense dialog: one transaction split between several people (#391).
 *
 * The dialog used to split with one contact at a time, 50/50 or a typed
 * amount, and reopening it on a split transaction only offered to add
 * another. It now lists everyone, works out each share, reopens on the
 * splits already saved, and saves them all together in one request.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('@nextcloud/l10n', () => ({
    translate: (_app, text, params = {}) =>
        String(text).replace(/\{(\w+)\}/g, (m, k) => (k in params ? params[k] : m)),
    translatePlural: (_app, singular, plural, count) => (count === 1 ? singular : plural),
}));

vi.mock('../../src/utils/notifications.js', () => ({
    showSuccess: vi.fn(),
    showError: vi.fn(),
    showWarning: vi.fn(),
    showInfo: vi.fn(),
}));

vi.mock('../../src/utils/dialogs.js', () => ({
    confirmDialog: vi.fn(async () => true),
}));

import SharedExpensesModule from '../../src/modules/shared-expenses/SharedExpensesModule.js';
import { confirmDialog } from '../../src/utils/dialogs.js';
import { showWarning } from '../../src/utils/notifications.js';

const CONTACTS = [
    { id: 1, name: 'Alice' },
    { id: 2, name: 'Bob' },
    { id: 3, name: 'Carol' },
];

const transaction = (overrides = {}) => ({
    id: 10,
    accountId: 1,
    date: '2026-09-01',
    description: 'Tiles',
    amount: 90,
    type: 'debit',
    ...overrides,
});

function mountDialog() {
    document.body.innerHTML = `
        <div id="share-expense-modal" style="display: none;">
            <h3 id="share-expense-modal-title"></h3>
            <form id="share-expense-form">
                <input type="hidden" id="share-transaction-id">
                <div id="share-transaction-info">
                    <span id="share-transaction-date"></span>
                    <span id="share-transaction-desc"></span>
                    <span id="share-transaction-amount"></span>
                </div>
                <div id="share-expense-fields">
                    <input type="text" id="share-expense-description">
                    <input type="date" id="share-expense-date">
                    <input type="text" id="share-expense-amount">
                    <select id="share-expense-currency"></select>
                </div>
                <div id="share-paid-by-group">
                    <select id="share-paid-by"></select>
                    <small id="share-paid-by-hint"></small>
                </div>
                <select id="share-split-type">
                    <option value="equal">Equally</option>
                    <option value="percent">By percentage</option>
                    <option value="amount">By amount</option>
                </select>
                <div id="share-people"></div>
                <small id="share-settled-note" style="display: none;"></small>
                <p id="share-summary"></p>
                <input type="text" id="share-notes">
                <button type="submit">Save Split</button>
                <button type="button" id="share-remove-btn"></button>
                <button type="button" class="cancel-btn">Cancel</button>
            </form>
        </div>
        <table id="transactions-table"><tbody></tbody></table>`;
}

/** Answer the dialog's GET with $shares and record every PUT */
function serveShares(shares) {
    global.fetch = vi.fn(async (url, options = {}) => ({
        ok: true,
        json: async () => (options.method === 'PUT' ? [] : shares),
    }));
}

const putBody = () => {
    const call = global.fetch.mock.calls.find(([, options]) => options?.method === 'PUT');
    return call ? JSON.parse(call[1].body) : null;
};

const row = (person) => document.querySelector(`.share-person-row[data-person="${person}"]`);
const amountOf = (person) => row(person).querySelector('.share-person-amount').textContent;

function tick(person, checked = true) {
    const box = row(person).querySelector('.share-person-check');
    box.checked = checked;
    box.dispatchEvent(new Event('change', { bubbles: true }));
}

function type(person, value) {
    const input = row(person).querySelector('.share-person-value');
    input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
}

function chooseMethod(method) {
    const select = document.getElementById('share-split-type');
    select.value = method;
    select.dispatchEvent(new Event('change'));
}

async function save(mod) {
    await mod.saveShareExpense();
}

function makeModule() {
    return new SharedExpensesModule({
        settings: {},
        contacts: CONTACTS,
        accounts: [{ id: 1, currency: 'GBP' }, { id: 2, currency: 'BTC' }],
        options: { currencies: [{ code: 'GBP', name: 'Pound' }, { code: 'EUR', name: 'Euro' }] },
        loadSharedTransactionIds: vi.fn(),
        renderEnhancedTransactionsTable: vi.fn(),
    });
}

describe('share expense dialog', () => {
    let mod;

    beforeEach(() => {
        global.OC = { generateUrl: (u) => u, requestToken: 'tok' };
        mountDialog();
        mod = makeModule();
        vi.clearAllMocks();
    });

    afterEach(() => {
        delete global.OC;
        delete global.fetch;
    });

    it('splits a new expense equally with everyone ticked, you included', async () => {
        serveShares([]);
        await mod.showShareExpenseModal(transaction());

        expect(document.getElementById('share-split-type').value).toBe('equal');
        tick(1);
        tick(2);

        expect(amountOf(1)).toBe('£30.00');
        expect(amountOf('me')).toBe('£30.00');
        expect(document.getElementById('share-summary').textContent)
            .toBe('The others owe you £60.00. Your share is £30.00.');

        await save(mod);

        expect(global.fetch).toHaveBeenCalledWith('/apps/budget/api/shared/transactions/10/shares',
            expect.objectContaining({ method: 'PUT' }));
        expect(putBody()).toEqual({
            splits: [{ contactId: 1, amount: '30.00' }, { contactId: 2, amount: '30.00' }],
            notes: null,
        });
    });

    it('leaves you out when your own row is unticked', async () => {
        serveShares([]);
        await mod.showShareExpenseModal(transaction());
        tick(1);
        tick(2);
        tick('me', false);

        await save(mod);

        expect(putBody().splits.map(s => s.amount)).toEqual(['45.00', '45.00']);
    });

    it('splits money coming in the other way round', async () => {
        serveShares([]);
        await mod.showShareExpenseModal(transaction({ amount: 200, type: 'credit' }));
        tick(1);

        expect(document.getElementById('share-summary').textContent)
            .toBe('You owe the others £100.00. Your part is £100.00.');
        await save(mod);

        expect(putBody().splits).toEqual([{ contactId: 1, amount: '-100.00' }]);
    });

    it('spreads percentages evenly until one is typed, then holds them to 100%', async () => {
        serveShares([]);
        await mod.showShareExpenseModal(transaction());
        chooseMethod('percent');
        tick(1);
        tick(2);

        expect(row('me').querySelector('.share-person-value').value).toBe('33.34');
        expect(row(1).querySelector('.share-person-value').value).toBe('33.33');

        type('me', '50');
        type(1, '30');
        type(2, '10');
        expect(document.getElementById('share-summary').textContent)
            .toBe('The percentages add up to 90% and need to add up to 100%.');

        await save(mod);
        expect(showWarning).toHaveBeenCalled();
        expect(putBody()).toBeNull();

        type(2, '20');
        await save(mod);
        expect(putBody().splits).toEqual([
            { contactId: 1, amount: '27.00' },
            { contactId: 2, amount: '18.00' },
        ]);
    });

    it('carries the amounts over when switching to By amount', async () => {
        serveShares([]);
        await mod.showShareExpenseModal(transaction());
        tick(1);
        tick(2);
        chooseMethod('amount');

        expect(row(1).querySelector('.share-person-value').value).toBe('30.00');
        expect(amountOf('me')).toBe('£30.00');

        type(2, '50');
        expect(amountOf('me')).toBe('£10.00');
    });

    it('reopens on the saved splits, with settled ones locked and left out of the total', async () => {
        serveShares([
            { id: 5, contactId: 1, amount: 45, isSettled: false, notes: 'Bathroom' },
            { id: 6, contactId: 3, amount: 30, isSettled: true, notes: null },
        ]);
        await mod.showShareExpenseModal(transaction());

        expect(document.getElementById('share-split-type').value).toBe('amount');
        expect(document.getElementById('share-notes').value).toBe('Bathroom');
        expect(row(1).querySelector('.share-person-check').checked).toBe(true);
        expect(row(1).querySelector('.share-person-value').value).toBe('45.00');

        // Only people in the split get a box to type in
        expect(row(2).querySelector('.share-person-value')).toBeNull();

        const settled = row(3);
        expect(settled.classList.contains('settled')).toBe(true);
        expect(settled.querySelector('.share-person-check').disabled).toBe(true);
        expect(settled.querySelector('.share-person-value')).toBeNull();
        expect(document.getElementById('share-settled-note').textContent)
            .toBe('£30.00 of this has already been settled, so it is left out of the split.');

        // £90 less the £30 settled leaves £60, of which Alice owes £45
        expect(amountOf('me')).toBe('£15.00');

        type(1, '61');
        expect(document.getElementById('share-summary').textContent)
            .toBe('The amounts add up to £1.00 more than there is to split.');
    });

    it('removes the split once everyone is unticked, after asking', async () => {
        serveShares([{ id: 5, contactId: 1, amount: 45, isSettled: false, notes: null }]);
        await mod.showShareExpenseModal(transaction());
        tick(1, false);

        expect(document.getElementById('share-summary').textContent)
            .toBe('Nobody is ticked, so saving removes this split.');

        await save(mod);

        expect(confirmDialog).toHaveBeenCalled();
        expect(putBody()).toEqual({ splits: [], notes: null });
    });

    it('does not save a new split with nobody ticked', async () => {
        serveShares([]);
        await mod.showShareExpenseModal(transaction());

        await save(mod);

        expect(showWarning).toHaveBeenCalledWith('Tick at least one person to split with.');
        expect(putBody()).toBeNull();
    });

    const choosePayer = (id) => {
        const select = document.getElementById('share-paid-by');
        select.value = String(id);
        select.dispatchEvent(new Event('change'));
    };
    const summary = () => document.getElementById('share-summary').textContent;

    describe('paid by a contact (#477, #489)', () => {
        it('is paid by you unless you say otherwise, and is not offered for money in', async () => {
            serveShares([]);
            await mod.showShareExpenseModal(transaction());
            expect(document.getElementById('share-paid-by').selectedOptions[0].textContent).toBe('You');

            await mod.showShareExpenseModal(transaction({ type: 'credit' }));
            expect(document.getElementById('share-paid-by-group').style.display).toBe('none');
        });

        it('has the others owe you and you owe the payer the rest', async () => {
            serveShares([]);
            await mod.showShareExpenseModal(transaction({ amount: 90 }));
            choosePayer(1);
            [1, 2, 3].forEach(id => tick(id));
            tick('me', false);

            expect(summary()).toBe('You owe Alice £60.00, and the others owe you £60.00. Your share is £0.00.');
            await save(mod);

            expect(putBody()).toEqual({
                splits: [1, 2, 3].map(contactId => ({ contactId, amount: '30.00' })),
                notes: null,
                payerContactId: 1,
            });
        });

        it('can be all yours: a personal expense from the joint account', async () => {
            serveShares([]);
            await mod.showShareExpenseModal(transaction({ amount: 25 }));
            choosePayer(2);

            expect(summary()).toBe('You owe Bob £25.00. Your share is £25.00.');
            await save(mod);

            expect(putBody()).toEqual({ splits: [], notes: null, payerContactId: 2 });
        });

        it('needs someone besides the payer', async () => {
            serveShares([]);
            await mod.showShareExpenseModal(transaction());
            choosePayer(1);
            tick(1);
            tick('me', false);

            expect(summary()).toBe('Tick someone besides Alice, or nobody owes anything.');
            await save(mod);
            expect(putBody()).toBeNull();
        });

        it('reopens with the payer and the part that was their own', async () => {
            serveShares([
                { id: 1, contactId: 1, amount: -60, payerShare: 30, isSettled: false },
                { id: 2, contactId: 2, amount: 30, payerShare: null, isSettled: false },
            ]);
            await mod.showShareExpenseModal(transaction());

            expect(document.getElementById('share-paid-by').value).toBe('1');
            expect(row(1).querySelector('.share-person-value').value).toBe('30.00');
            expect(row(1).textContent).toContain('paid');
            expect(summary()).toBe('You owe Alice £60.00, and the others owe you £30.00. Your share is £30.00.');
            expect(document.getElementById('share-remove-btn').style.display).toBe('');
        });

        it('still owes the payer everything they fronted once someone else has settled', async () => {
            serveShares([
                { id: 1, contactId: 1, amount: -90, payerShare: 0, isSettled: false },
                { id: 2, contactId: 2, amount: 30, payerShare: null, isSettled: true },
            ]);
            await mod.showShareExpenseModal(transaction());

            // The payer took no part, so has no box ticked
            expect(row(1).querySelector('.share-person-check').checked).toBe(false);
            expect(summary()).toBe('You owe Alice £90.00. Your share is £60.00.');
            // Bob has paid his part, so he can't become the payer
            expect([...document.getElementById('share-paid-by').options].map(o => o.value)).toEqual(['', '1', '3']);
        });

        it('locks the payer once they have been paid back, and leaves out only their own part', async () => {
            serveShares([
                { id: 1, contactId: 1, amount: -60, payerShare: 30, isSettled: true },
                { id: 2, contactId: 2, amount: 30, payerShare: null, isSettled: false },
            ]);
            await mod.showShareExpenseModal(transaction());

            expect(document.getElementById('share-paid-by').disabled).toBe(true);
            expect(document.getElementById('share-settled-note').textContent).toContain('£30.00');
            expect(summary()).toBe('The others owe you £30.00. Your share is £30.00.');
        });

        it('explains the rule about recording once when the payer is a linked user', async () => {
            mod.app.contacts = [{ id: 1, name: 'B&Q <b>', nextcloudUserId: 'alice' }, CONTACTS[1]];
            serveShares([]);
            await mod.showShareExpenseModal(transaction());
            const hint = document.getElementById('share-paid-by-hint');
            choosePayer(2);
            expect(hint.textContent).not.toContain('Record each expense once');
            choosePayer(1);
            expect(hint.textContent).toContain('if B&Q <b> has already split it with you');
        });

        it('asks before counting an expense a linked contact already recorded', async () => {
            const bodies = [];
            serveShares([]);
            await mod.showShareExpenseModal(transaction());
            choosePayer(1);
            global.fetch = vi.fn(async (url, options) => {
                const body = JSON.parse(options.body);
                bodies.push(body);
                const ok = body.allowDuplicate === true;
                const data = ok ? [] : { error: 'x', duplicate: { name: 'Alice', description: 'Tiles', date: '2026-09-01' } };
                return { ok, status: ok ? 200 : 409, statusText: '', headers: { get: () => 'application/json' }, json: async () => data, text: async () => JSON.stringify(data) };
            });

            confirmDialog.mockResolvedValueOnce(false);
            await save(mod);
            expect(bodies).toHaveLength(1);
            expect(confirmDialog.mock.calls[0][0]).toContain('Alice has already recorded');

            await save(mod);
            expect(bodies).toHaveLength(3);
            expect(bodies[2].allowDuplicate).toBe(true);
        });

        it('splits crypto to its own decimals', async () => {
            serveShares([]);
            await mod.showShareExpenseModal(transaction({ accountId: 2, amount: 0.005 }));
            tick(1);
            await save(mod);
            expect(putBody().splits).toEqual([{ contactId: 1, amount: '0.00250000' }]);
        });
    });

    describe('an expense without a transaction (#477)', () => {
        const fill = (id, value, event = 'input') => {
            const el = document.getElementById(id);
            el.value = value;
            el.dispatchEvent(new Event(event, { bubbles: true }));
        };

        beforeEach(() => {
            mod.loadBalanceSummary = vi.fn();
            mod.showContactDetails = vi.fn();
        });

        it('is added with its own date, amount and currency', async () => {
            global.fetch = vi.fn(async () => ({ ok: true, json: async () => ({}) }));
            await mod.showPaidExpenseModal();
            expect(summary()).toBe('Enter the amount to see who owes what.');

            fill('share-expense-description', 'Rehearsal room');
            fill('share-expense-date', '2026-12-01');
            fill('share-expense-amount', '100');
            fill('share-expense-currency', 'EUR', 'change');
            expect(summary()).toBe('Choose who paid');
            choosePayer(1);
            tick(1);
            tick(2);
            tick(3);
            tick('me', false);
            chooseMethod('amount');
            type(1, '25');
            type(2, '25');
            type(3, '25');
            expect(summary()).toBe('You owe Alice €75.00, and the others owe you €50.00. Your share is €25.00.');
            await save(mod);

            const [url, options] = global.fetch.mock.calls[0];
            expect(url).toBe('/apps/budget/api/shared/expenses');
            expect(options.method).toBe('POST');
            expect(JSON.parse(options.body)).toEqual({
                description: 'Rehearsal room',
                date: '2026-12-01',
                amount: '100.00',
                currency: 'EUR',
                splits: [1, 2, 3].map(contactId => ({ contactId, amount: '25.00' })),
                notes: null,
                payerContactId: 1,
            });
            // No transaction changed, so only the balances are read again
            expect(mod.loadBalanceSummary).toHaveBeenCalled();
            expect(mod.app.loadSharedTransactionIds).not.toHaveBeenCalled();
        });

        it('is not saved without a payer, an amount or a description', async () => {
            global.fetch = vi.fn();
            await mod.showPaidExpenseModal();
            await save(mod);
            fill('share-expense-description', 'Room');
            await save(mod);
            fill('share-expense-amount', '10');
            await save(mod);
            expect(showWarning.mock.calls.map(c => c[0])).toEqual([
                'Description is required', 'Enter an amount above zero', 'Choose who paid',
            ]);
            expect(global.fetch).not.toHaveBeenCalled();
        });

        it('is edited and deleted from the contact it was opened from', async () => {
            global.fetch = vi.fn(async () => ({
                ok: true,
                json: async () => ({
                    expense: { id: 7, description: 'Room', date: '2026-12-01', amount: 100, currency: 'EUR', notes: 'Paid cash' },
                    shares: [{ id: 1, contactId: 1, amount: -100, payerShare: 0, isSettled: true }],
                }),
            }));
            await mod.showPaidExpenseModal(7, 1);

            expect(document.getElementById('share-notes').value).toBe('Paid cash');
            expect(document.getElementById('share-expense-amount').value).toBe('100.00');
            expect(document.getElementById('share-expense-amount').disabled).toBe(true);
            expect(document.getElementById('share-expense-currency').disabled).toBe(true);

            await mod.removeShareExpense();
            expect(global.fetch).toHaveBeenLastCalledWith('/apps/budget/api/shared/expenses/7', expect.objectContaining({ method: 'DELETE' }));
            expect(mod.showContactDetails).toHaveBeenCalledWith(1);
        });
    });
});
