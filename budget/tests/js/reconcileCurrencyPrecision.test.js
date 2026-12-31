/**
 * Reconciling a BTC account (#511). The bar showed every amount in the
 * default currency at 2dp, so a 0.07500000 BTC statement read as 0.08, and
 * its own optimistic check called anything within 0.005 balanced: 0.004 BTC
 * out passed. It now shows the account's currency and uses the server's
 * tolerance, half a unit of that currency's last decimal. Fiat is unchanged.
 */

import { describe, it, expect, afterEach, vi } from 'vitest';

vi.mock('@nextcloud/l10n', () => ({
    translate: (_app, text, vars) => text.replace(/{(\w+)}/g, (m, k) => (vars && k in vars ? String(vars[k]) : m)),
    translatePlural: (_app, singular, plural, count) => (count === 1 ? singular : plural),
}));

vi.mock('../../src/utils/api.js', () => ({
    apiFetch: vi.fn(async () => null),
    ApiError: class ApiError extends Error {},
}));

vi.mock('../../src/utils/notifications.js', () => ({
    showSuccess: vi.fn(),
    showError: vi.fn(),
    showWarning: vi.fn(),
    showInfo: vi.fn(),
}));

import TransactionsModule from '../../src/modules/transactions/TransactionsModule.js';
import AccountsModule from '../../src/modules/accounts/AccountsModule.js';
import { isReconcileBalanced } from '../../src/utils/formatters.js';

function bar({ currency, statementBalance, startingBalance = 0, transactions = [] }) {
    const mod = Object.create(TransactionsModule.prototype);
    mod.app = { settings: { default_currency: 'GBP' }, transactions };
    mod.formatDate = (d) => d;
    mod._reconTickQueue = new Set();
    mod._reconUntickQueue = new Set();
    mod.reconcileSession = {
        session: { accountId: 7, statementBalance, startingBalance, statementDate: '2026-12-01' },
        currency,
        tickedIds: [],
        tickedSum: 0,
        tickedCount: 0,
        untickedCount: transactions.length,
        difference: statementBalance - startingBalance,
        isBalanced: false,
    };
    mod.renderReconcileBar();
    return mod;
}

const shown = (selector) => document.querySelector(`#reconcile-session-bar ${selector}`).textContent;
const finishDisabled = () => document.getElementById('finish-reconcile-btn').disabled;

afterEach(() => {
    document.body.innerHTML = '';
    vi.useRealTimers();
});

describe('the reconciliation bar for a BTC account', () => {
    it('shows the statement balance in BTC at 8 decimals', () => {
        bar({ currency: 'BTC', statementBalance: 0.075 });

        expect(shown('.stat:first-child span')).toBe('0.07500000 BTC');
        expect(shown('.reconcile-difference')).toBe('0.07500000 BTC');
    });

    it('balances when ticking reaches the statement exactly', () => {
        vi.useFakeTimers();
        const mod = bar({
            currency: 'BTC',
            statementBalance: 0.075,
            transactions: [{ id: 1, type: 'credit', amount: '0.07500000' }],
        });

        mod.queueReconcileTick(1, true);

        expect(mod.reconcileSession.isBalanced).toBe(true);
        expect(finishDisabled()).toBe(false);
        expect(shown('.reconcile-difference')).toBe('0.00000000 BTC');
    });

    it('does not balance while 0.004 BTC out', () => {
        vi.useFakeTimers();
        const mod = bar({
            currency: 'BTC',
            statementBalance: 0.075,
            transactions: [{ id: 1, type: 'credit', amount: '0.07100000' }],
        });

        mod.queueReconcileTick(1, true);

        expect(mod.reconcileSession.isBalanced).toBe(false);
        expect(finishDisabled()).toBe(true);
        expect(shown('.reconcile-difference')).toBe('0.00400000 BTC');
    });
});

describe('the reconciliation bar for a GBP account', () => {
    it('works in pence as before', () => {
        vi.useFakeTimers();
        const mod = bar({
            currency: 'GBP',
            statementBalance: 1500,
            startingBalance: 1000,
            transactions: [{ id: 1, type: 'credit', amount: '499.99' }, { id: 2, type: 'credit', amount: '0.01' }],
        });

        mod.queueReconcileTick(1, true);
        expect(mod.reconcileSession.isBalanced).toBe(false);
        expect(shown('.reconcile-difference')).toBe('£0.01');

        mod.queueReconcileTick(2, true);
        expect(mod.reconcileSession.isBalanced).toBe(true);
        expect(finishDisabled()).toBe(false);
    });
});

describe('the balanced tolerance', () => {
    it('is half a unit of the currency’s last decimal, never coarser than 2dp', () => {
        expect(isReconcileBalanced(0.004, 'GBP')).toBe(true);
        expect(isReconcileBalanced(0.006, 'GBP')).toBe(false);
        expect(isReconcileBalanced(0.004, 'JPY')).toBe(true);
        expect(isReconcileBalanced(0.01, 'JPY')).toBe(false);
        expect(isReconcileBalanced(0.004, null)).toBe(true);
        expect(isReconcileBalanced(0.004, 'BTC')).toBe(false);
        expect(isReconcileBalanced(0.00000001, 'BTC')).toBe(false);
        expect(isReconcileBalanced(0.1 + 0.2 - 0.3, 'BTC')).toBe(true);
    });
});

describe('the reconciliation history on a BTC account page', () => {
    it('shows each statement balance in BTC', async () => {
        global.OC = { generateUrl: (p) => p, requestToken: 'tok' };
        const { apiFetch } = await import('../../src/utils/api.js');
        apiFetch.mockResolvedValueOnce([
            { statementDate: '2026-12-01', statementBalance: 0.075, reconciledCount: 3, completedAt: '2026-12-02' },
        ]);
        document.body.innerHTML = `
            <div id="recon-history-section" style="display: none;">
                <table><tbody id="recon-history-body"></tbody></table>
                <button id="recon-history-toggle" aria-expanded="false" style="display: none;"></button>
            </div>`;
        const mod = Object.create(AccountsModule.prototype);
        mod.app = { settings: { default_currency: 'GBP' } };
        mod.formatDate = (v) => String(v);
        mod.currentAccount = { id: 1, currency: 'BTC' };

        await mod.loadReconciliationHistory(1);

        expect(document.querySelector('#recon-history-body tr').cells[1].textContent).toBe('0.07500000 BTC');
        delete global.OC;
    });
});
