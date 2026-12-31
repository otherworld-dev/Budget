/**
 * What the account page says about an account: its opening date, what a card
 * in credit has to spend, a loan's figures, its health, and that all of it
 * follows a change made there.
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

import AccountsModule from '../../src/modules/accounts/AccountsModule.js';
import { apiFetch } from '../../src/utils/api.js';

const ids = [
    'account-details-title', 'account-type-icon', 'account-institution', 'account-health-indicator', 'account-display-name', 'account-type-label',
    'account-current-balance', 'credit-info', 'account-credit-limit-display',
    'projected-balance-info', 'account-projected-balance', 'account-number', 'routing-number',
    'account-iban', 'sort-code', 'swift-bic', 'account-display-currency', 'account-opened', 'last-reconciled',
    'accrued-interest-info', 'account-accrued-interest', 'total-owing-info', 'account-total-owing',
];

function makeModule() {
    const mod = Object.create(AccountsModule.prototype);
    mod.app = { settings: { default_currency: 'GBP' }, accounts: [], getPrimaryCurrency: () => 'GBP' };
    mod.updateCardPaymentInfo = vi.fn();
    mod.formatDate = (d) => d;
    return mod;
}

const show = (account) => makeModule().populateAccountOverview({ id: 1, name: 'It', currency: 'GBP', ...account });
const text = (id) => document.getElementById(id).textContent;

beforeEach(() => {
    document.body.innerHTML = ids.map(id => `<div id="${id}"></div>`).join('')
        + '<div class="balance-item" id="available"><div id="account-available-balance"></div></div>'
        + '<table><tbody id="account-transactions-body"></tbody></table><table><tbody id="rate-history-body"></tbody></table><button id="add-rate-change-btn"></button>';
});

afterEach(() => {
    vi.clearAllMocks();
    document.body.innerHTML = '';
});

describe('the account page', () => {
    it('says when the account was opened', () => {
        show({ type: 'checking', balance: 5, openingDate: '2026-01-31' });
        expect(text('account-opened')).toBe('2026-01-31');
    });

    it('gives a card what is left of its limit, more when it is in credit', () => {
        show({ type: 'credit_card', balance: -200, creditLimit: 1000 });
        expect(text('account-available-balance')).toBe('£800.00');
        show({ type: 'credit_card', balance: 950, creditLimit: 1000 });
        expect(text('account-available-balance')).toBe('£1,950.00');
        show({ type: 'credit_card', balance: -1100, creditLimit: 1000 });
        expect(text('account-available-balance')).toBe('-£100.00');
        expect(document.getElementById('available').style.display).toBe('');
    });

    it('has nothing available on a loan', () => {
        show({ type: 'loan', balance: -500 });
        expect(document.getElementById('available').style.display).toBe('none');
    });

    it('shows what a loan comes to with interest the way it shows the balance', async () => {
        apiFetch.mockResolvedValue({ accruedInterest: 5, totalOwing: -505, isLiability: true });
        await makeModule().loadInterestDetails(1, 'GBP');
        expect(text('account-total-owing')).toBe('£505.00');
        expect(document.getElementById('account-total-owing').className).toContain('negative');
    });

    it('says an empty register is empty, across the whole table', () => {
        const mod = makeModule();
        mod.accountTransactions = [];
        mod.renderAccountTransactions();
        const cell = document.querySelector('#account-transactions-body td');
        expect(cell.colSpan).toBe(7);
        expect(cell.textContent).toBe('No transactions found');
        expect(cell.className).toBe('empty-state-small');
    });

    it('loads the figures again after a change', async () => {
        const mod = makeModule();
        mod.currentAccount = { id: 4 };
        mod.app.accounts = [{ id: 4, name: 'It', type: 'checking', balance: 1 }];
        mod.loadAccountTransactions = vi.fn();
        mod.loadAccountMetrics = vi.fn();
        await mod.refreshCurrentAccountView();
        expect(mod.loadAccountMetrics).toHaveBeenCalledWith(4);
        expect(mod.loadAccountTransactions).toHaveBeenCalledWith(4);
    });

    it('adds a new rate to the account that is open', () => {
        const mod = makeModule();
        mod.showAddRateChangeModal = vi.fn();
        const rates = [{ id: 1, rate: 5, compoundingFrequency: 'daily', effectiveDate: '2026-01-01' }];
        mod.currentAccount = { id: 1 };
        mod.renderRateHistory(rates, 1);
        mod.currentAccount = { id: 2 };
        mod.renderRateHistory(rates, 2);
        document.getElementById('add-rate-change-btn').click();
        expect(mod.showAddRateChangeModal.mock.calls).toEqual([[2]]);
    });
});

describe('account health and names', () => {
    const health = (account) => makeModule().getAccountHealthStatus(account).tooltip;

    it('tells an overdraft used from one gone past', () => {
        expect(health({ type: 'checking', balance: -300, overdraftLimit: 100 })).toBe('Exceeds overdraft limit');
        expect(health({ type: 'checking', balance: -50, overdraftLimit: 100 })).toBe('Account is in good standing');
        expect(health({ type: 'checking', balance: -50 })).toBe('Negative balance');
    });

    it('counts only what a card owes as used', () => {
        expect(health({ type: 'credit_card', balance: 950, creditLimit: 1000 })).toBe('Account is in good standing');
        expect(health({ type: 'credit_card', balance: -950, creditLimit: 1000 })).toBe('Credit utilization very high');
    });

    it('names mortgages and lines of credit', () => {
        expect(makeModule().getAccountTypeInfo('mortgage').label).toBe('Mortgage');
        expect(makeModule().getAccountTypeInfo('line_of_credit').label).toBe('Line of Credit');
    });
});
