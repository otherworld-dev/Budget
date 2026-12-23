/**
 * What another user's Budget holds is shown here, so a currency code or date
 * that is really markup must come out as text. The real translation library
 * is used, as it does part of the escaping.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

import SharedExpensesModule from '../../src/modules/shared-expenses/SharedExpensesModule.js';

const EVIL = '<img src=x onerror=alert(1)>';

const share = (overrides = {}) => ({
    share: { id: 1, amount: 5, currency: EVIL, isSettled: false, expenseId: 3, ...overrides },
    transaction: { date: EVIL, description: EVIL },
    notes: EVIL,
    paidByContactId: 1,
    incoming: false,
});
const contact = { id: 1, name: EVIL };

let mod;
const serve = (data) => { global.fetch = vi.fn(async () => ({ ok: true, json: async () => data })); };

beforeEach(() => {
    global.OC = { generateUrl: (u) => u, requestToken: 'tok' };
    document.body.innerHTML = `
        <div id="shared-with-me-section"></div><div id="shared-with-me-list"></div>
        <span id="split-total-owed"></span><span id="split-total-owing"></span><span id="split-net-balance"></span>
        <div id="contacts-list"></div>
        <div id="contact-shares-list"></div><div id="contact-settlements-list"></div>
        <div id="contact-details-modal"></div>
        <div id="settlement-modal">
            <input id="settlement-contact-id"><span id="settlement-contact-name"></span><span id="settlement-balance"></span>
            <div id="settlement-direction-group"><select id="settlement-direction"></select></div>
            <input type="checkbox" id="settlement-select-all"><div id="settlement-shares-list"></div>
            <div id="settlement-total-amount"></div><input id="settlement-date"><input id="settlement-notes">
        </div>`;
    mod = new SharedExpensesModule({ settings: {}, contacts: [contact] });
});

afterEach(() => {
    expect(document.querySelector('img')).toBeNull();
    delete global.fetch;
    delete global.OC;
});

describe('markup in a currency or date is shown, not run', () => {
    it('in what others split with you', async () => {
        serve([5, -5].flatMap(amount => [true, false].map(isSettled => ({
            amount, isSettled, currency: EVIL, transactionDate: EVIL, transactionDescription: EVIL, ownerName: EVIL, paidByMe: true,
        }))));
        await mod.loadSharedWithMe();
        expect(document.querySelectorAll('.shared-with-me-item')).toHaveLength(4);
        expect(document.querySelector('.shared-with-me-amount').textContent).toContain(EVIL);
        expect(document.querySelector('.shared-with-me-meta').textContent).toContain(EVIL);
    });

    it('in the totals and contact cards', async () => {
        serve({
            totalsByCurrency: { [EVIL]: { owed: 5, owing: 0 } },
            contacts: [{ contact, direction: 'owed', balances: [{ currency: EVIL, amount: 5 }] }],
        });
        await mod.loadBalanceSummary();
        expect(document.getElementById('split-net-balance').textContent).toContain(EVIL);
        expect(document.querySelectorAll('.contact-card')).toHaveLength(1);
    });

    it('in a contact\'s splits and payments', () => {
        mod.renderContactShares([share(), { ...share({ amount: -5 }), incoming: true, paidByMe: true }], contact);
        mod.renderContactSettlements([{ date: EVIL, amount: -5, currency: EVIL, notes: EVIL }]);
        expect(document.querySelector('.share-amount').textContent).toContain(EVIL);
        expect(document.querySelector('.settlement-date').textContent).toBe(EVIL);
        expect(document.querySelector('.settlement-amount').textContent).toContain(EVIL);
    });

    it('in the payment dialog', async () => {
        mod.currentContactDetails = { balances: { [EVIL]: 5 } };
        serve({ contact, shares: [share(), share({ id: 2, amount: -3 })] });
        await mod.showSettlementModal(1, EVIL, 5);
        expect(document.querySelectorAll('.settlement-share-item')).toHaveLength(2);
        expect(document.querySelector('.settlement-share-amount').textContent).toContain(EVIL);
    });
});
