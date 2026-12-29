/**
 * The Bills, Income and Transfers lists keep to the tab that is open when
 * they are drawn again. After Mark Paid on the Overdue tab every bill was
 * listed while the tab was still highlighted.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('@nextcloud/l10n', () => ({
    translate: (_app, text, params = {}) =>
        String(text).replace(/\{(\w+)\}/g, (m, k) => (k in params ? params[k] : m)),
    translatePlural: (_app, singular, plural, count) => (count === 1 ? singular : plural),
}));

import BillsModule from '../../src/modules/bills/BillsModule.js';
import IncomeModule from '../../src/modules/income/IncomeModule.js';
import TransfersModule from '../../src/modules/transfers/TransfersModule.js';

const tabs = (cls, open, names) => `<div class="${cls}">${names.map(n =>
    `<button class="tab-button ${n === open ? 'active' : ''}" data-filter="${n}">${n}</button>`).join('')}</div>`;

const day = (n) => {
    const d = new Date();
    d.setDate(d.getDate() + n);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

const shown = (selector) => [...document.querySelectorAll(selector)].filter(c => c.style.display !== 'none').length;

function make(Module, extra = {}) {
    const mod = Object.create(Module.prototype);
    mod.app = { settings: {}, accounts: [], categories: [], ...extra };
    return mod;
}

beforeEach(() => {
    document.body.innerHTML = `
        <div id="bills-view">${tabs('bills-tabs', 'overdue', ['all', 'due', 'overdue', 'paid'])}
            <div id="bills-list"></div><div id="empty-bills"></div></div>
        <div id="transfers-view">${tabs('bills-tabs', 'due', ['all', 'due', 'overdue', 'completed'])}
            <div id="transfers-list"></div><div id="empty-transfers"></div></div>
        <div id="income-view">${tabs('income-tabs', 'expected', ['all', 'expected', 'received'])}
            <div id="income-list"></div><div id="empty-income"></div></div>`;
    global.OC = { generateUrl: (u) => u, requestToken: 'tok' };
});

afterEach(() => {
    document.body.innerHTML = '';
    delete global.OC;
});

const bill = (id, nextDueDate) => ({ id, name: `Bill ${id}`, amount: 1, frequency: 'monthly', nextDueDate, isActive: true });
const income = (id, nextExpectedDate) => ({ id, name: `Income ${id}`, amount: 1, frequency: 'monthly', nextExpectedDate, isActive: true });

describe('a list drawn again', () => {
    it('keeps the open tab on Bills and Transfers, each its own', () => {
        const rows = [bill(1, day(-3)), bill(2, day(2)), bill(3, day(3))];
        const transfers = make(TransfersModule);
        transfers.transfers = rows;
        transfers.renderTransfers();
        expect(shown('#transfers-list .bill-card')).toBe(2);

        make(BillsModule).renderBills(rows);
        expect(shown('#bills-list .bill-card')).toBe(1);
        expect(shown('#transfers-list .bill-card')).toBe(2);
    });

    it('shows only what is due in the next 7 days on Expected Soon', () => {
        make(IncomeModule).renderRecurringIncome([income(1, day(-3)), income(2, day(7)), income(3, day(20))]);

        expect([...document.querySelectorAll('.income-card')].map(c => c.style.display)).toEqual(['none', 'flex', 'none']);
    });
});
