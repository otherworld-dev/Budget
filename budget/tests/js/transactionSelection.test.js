/**
 * What is ticked, and what happens to it: a bulk action must never reach a
 * row the user no longer sees, and nothing stays "selected" after one.
 * Also the last things done just before leaving a form or a session.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('@nextcloud/l10n', () => ({
    translate: (_app, text, params = {}) =>
        String(text).replace(/\{(\w+)\}/g, (m, k) => (k in params ? params[k] : m)),
    translatePlural: (_app, singular, plural, count) => (count === 1 ? singular : plural),
}));

vi.mock('../../src/utils/api.js', () => ({
    apiFetch: vi.fn(),
    ApiError: class ApiError extends Error {},
}));

vi.mock('../../src/utils/notifications.js', () => ({ showSuccess: vi.fn(), showError: vi.fn(), showWarning: vi.fn() }));
vi.mock('../../src/utils/dialogs.js', () => ({ confirmDialog: vi.fn(async () => true), alertDialog: vi.fn() }));

import TransactionsModule from '../../src/modules/transactions/TransactionsModule.js';
import { apiFetch } from '../../src/utils/api.js';
import { confirmDialog } from '../../src/utils/dialogs.js';

const PAGE = `
    <input type="checkbox" id="select-all-transactions" checked>
    <input type="checkbox" class="transaction-checkbox" data-transaction-id="1" checked>
    <input type="checkbox" class="transaction-checkbox" data-transaction-id="2">
    <span id="selected-count">1</span>
    <button id="bulk-delete-btn"></button>
    <input id="filter-search" value="late words">`;

function makeModule() {
    const mod = Object.create(TransactionsModule.prototype);
    mod.app = {
        transactions: [],
        settings: {},
        transactionFilters: {},
        loadTransactions: vi.fn(),
        loadAccounts: vi.fn(),
        renderEnhancedTransactionsTable: vi.fn(),
        applyColumnVisibility: vi.fn(),
    };
    mod.selectedTransactions = new Set([1]);
    mod.selectedFilterTags = new Set();
    mod.allMatchingSelection = null;
    mod.reconcileMode = false;
    mod._maybeCheckReconcileSession = vi.fn();
    return mod;
}

beforeEach(() => { document.body.innerHTML = PAGE; });
afterEach(() => {
    vi.clearAllMocks();
    vi.useRealTimers();
    document.body.innerHTML = '';
});

describe('the selection', () => {
    it('is dropped when the filter changes', () => {
        const mod = makeModule();
        mod.updateFilters();
        expect(mod.selectedTransactions.size).toBe(0);
        expect(document.getElementById('selected-count').textContent).toBe('0');
        expect(document.getElementById('bulk-delete-btn').disabled).toBe(true);
    });

    it('is kept in a reconciliation session, where it is the statement', () => {
        const mod = makeModule();
        mod.reconcileMode = true;
        mod.updateFilters();
        expect([...mod.selectedTransactions]).toEqual([1]);
    });

    it('is empty after a bulk action, and the page says so', async () => {
        apiFetch.mockResolvedValue({ success: 1, failed: 0 });
        const mod = makeModule();
        await mod.bulkUnreconcileTransactions();
        expect(document.getElementById('selected-count').textContent).toBe('0');
        expect(document.getElementById('select-all-transactions').checked).toBe(false);
        expect(document.querySelectorAll('.transaction-checkbox:checked')).toHaveLength(0);
    });
});

describe('what was done a moment before', () => {
    it('Apply Filters uses words typed just now', () => {
        document.body.innerHTML += '<div id="transactions-filters"></div><button id="apply-filters-btn"></button>';
        vi.useFakeTimers();
        const mod = makeModule();
        try { mod.setupTransactionEventListeners(); } catch { /* the rest of the page is not here */ }
        document.getElementById('filter-search').value = 'window';
        document.getElementById('filter-search').dispatchEvent(new Event('input'));
        document.getElementById('apply-filters-btn').click();
        expect(mod.app.transactionFilters.search).toBe('window');
        vi.runAllTimers();
        expect(mod.app.loadTransactions).toHaveBeenCalledTimes(1);
    });

    it('leaving a reconciliation saves the tick first', async () => {
        const mod = makeModule();
        const order = [];
        mod.reconcileMode = true;
        mod.reconcileSession = { session: { accountId: 9 } };
        mod._reconTickQueue = new Set([5]);
        mod._reconUntickQueue = new Set();
        mod.renderReconcileBar = vi.fn();
        mod.exitReconcileMode = vi.fn(() => order.push('exit'));
        apiFetch.mockImplementation(async (url, options) => { order.push(options.body); return { session: { accountId: 9 }, tickedIds: [5] }; });
        await mod.leaveReconcileSession();
        expect(order).toEqual([{ transactionIds: [5], ticked: true }, 'exit']);
    });
});

describe('a reconciled row only the account page has', () => {
    it('is warned about before it is deleted', async () => {
        const mod = makeModule();
        mod.app.accounts = [{ id: 3, currency: 'GBP' }];
        mod.app.accountsModule = { accountTransactions: [{ id: 8, accountId: 3, amount: 5, type: 'debit', reconciled: true }] };
        confirmDialog.mockResolvedValueOnce(false);
        await mod.deleteTransaction(8);
        expect(confirmDialog.mock.calls[0][0]).toMatch(/reconciled against a bank statement/);
    });
});

describe('changing a row in the list', () => {
    const edit = async (field, value) => {
        const mod = makeModule();
        mod.app.transactions = [{ id: 1, amount: 5, type: 'debit', vendor: 'A' }];
        apiFetch.mockResolvedValue({ id: 1 });
        const cell = document.createElement('td');
        cell.dataset.transactionId = '1';
        await mod.saveInlineEdit(cell, field, value);
        return mod;
    };

    it('loads the balances and the total again for a new amount', async () => {
        const mod = await edit('amount', '7');
        expect(mod.app.loadAccounts).toHaveBeenCalled();
        expect(mod.app.loadTransactions).toHaveBeenCalled();
    });

    it('only draws the row again for a new vendor', async () => {
        const mod = await edit('vendor', 'B');
        expect(mod.app.loadTransactions).not.toHaveBeenCalled();
        expect(mod.app.renderEnhancedTransactionsTable).toHaveBeenCalled();
    });
});

describe('Match All', () => {
    beforeEach(() => {
        document.body.innerHTML = `<div id="bulk-match-modal"><div id="bulk-match-config"></div><div id="bulk-match-loading"><p></p></div>
            <div id="bulk-match-results"></div><div id="bulk-match-empty"><p></p></div><button id="confirm-selected-btn"></button><button id="start-scan-btn"></button>
            <div id="auto-matched-section"><h4>Exact Matches</h4><p class="hint">Old</p></div><div id="needs-review-section"><h4>Needs Review</h4></div>
            <div id="auto-matched-list"></div><div id="needs-review-list"></div></div>`;
    });

    it('takes 0 days as the same day, and can be used a second time', async () => {
        const mod = makeModule();
        mod.scanForMatches = vi.fn(async () => ({ stats: { totalCandidates: 0 } }));
        mod.showBulkMatchModal();
        document.getElementById('match-date-window').value = '0';
        await mod.startScan();
        expect(mod.scanForMatches).toHaveBeenCalledWith(0);
        expect(document.getElementById('start-scan-btn').style.display).toBe('none');
        mod.showBulkMatchModal();
        expect(document.getElementById('start-scan-btn').style.display).toBe('');
    });
});

describe('splitting an amount of bitcoin', () => {
    it('leaves the last part the rest to eight places', () => {
        const row = '<div class="split-row"><input class="inline-split-amount"></div>';
        document.body.innerHTML = `<input id="transaction-amount" value="0.00205"><select id="transaction-account"><option value="2" selected></option></select>
            <div id="inline-splits-container">${row}${row}</div><span id="inline-split-remaining"></span>`;
        const mod = makeModule();
        mod.app.accounts = [{ id: 2, currency: 'BTC' }];
        const [first, last] = document.querySelectorAll('.inline-split-amount');
        first.value = '0.0012';
        mod.recomputeRemainderRow();
        expect(last.value).toBe('0.00085000');
        expect(mod.validateInlineSplits()).toEqual({ ok: true });
        first.value = '0.0013';
        expect(mod.validateInlineSplits().ok).toBe(false);
    });
});
