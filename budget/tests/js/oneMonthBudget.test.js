/** A budget for one month only on the Budget page (#507). */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@nextcloud/l10n', () => ({
    translate: (_app, text, params = {}) =>
        String(text).replace(/\{(\w+)\}/g, (m, k) => (k in params ? params[k] : m)),
    translatePlural: (_app, singular, plural, count) => (count === 1 ? singular : plural),
    getLanguage: () => 'en',
    getLocale: () => 'en',
}));
vi.mock('../../src/utils/notifications.js', () => ({ showSuccess: vi.fn(), showError: vi.fn(), showWarning: vi.fn() }));
const apiFetch = vi.fn();
vi.mock('../../src/utils/api.js', () => ({
    apiFetch: (...args) => apiFetch(...args),
    ApiError: class ApiError extends Error {},
}));

import CategoriesModule from '../../src/modules/categories/CategoriesModule.js';

const car = { id: 1, name: 'Car', type: 'expense', budgetAmount: 1200, budgetPeriod: 'yearly', children: [] };
let mod;

function budgets(entry) {
    mod._effectiveBudgets = { 1: { rollover: false, carried: 0, ...entry } };
}

beforeEach(() => {
    vi.clearAllMocks();
    document.body.innerHTML = '<div id="budget-tree"></div>';
    mod = new CategoriesModule({ settings: {}, categories: [car] });
    mod.categorySpending = {};
    mod.budgetType = 'expense';
    mod.budgetMonth = '2026-08';
    mod._budgetTree = [car];
    mod.findCategoryById = () => car;
    mod.formatCurrency = (v) => '£' + Number(v).toFixed(2);
    mod.fetchEffectiveBudgets = vi.fn();
    mod.calculateCategorySpending = vi.fn();
    mod.updateBudgetSummary = vi.fn();
    apiFetch.mockResolvedValue({});
});

const pick = (value) => {
    const select = document.querySelector('.budget-period-select');
    select.value = value;
    select.dispatchEvent(new Event('change'));
};
const url = '/apps/budget/api/categories/1/month-budget/2026-08';

describe('a budget for one month only', () => {
    it('starts from the share of the month the normal budget has', async () => {
        budgets({ amount: 1200, period: 'yearly', available: 1200 });
        mod.renderBudgetTree();
        expect(document.querySelector('.budget-one-month-hint')).toBeNull();
        pick('one-month');
        await vi.waitFor(() => expect(apiFetch).toHaveBeenCalledWith(url, { method: 'PUT', body: { amount: 100 } }));
    });

    it("starts at the currency's own decimals", async () => {
        mod.app.settings.default_currency = 'BTC';
        budgets({ amount: 0.1, period: 'yearly', available: 0.1 });
        mod.renderBudgetTree();
        pick('one-month');
        await vi.waitFor(() => expect(apiFetch).toHaveBeenCalledWith(url, { method: 'PUT', body: { amount: 0.00833333 } }));
    });

    it("counts once in a yearly parent's budget, and bills by their average", () => {
        const child = { id: 1, budgetAmount: 100, budgetPeriod: 'monthly' };
        const home = { id: 2, budgetAmount: 600, budgetPeriod: 'yearly', children: [child] };
        mod._periodSpending = { yearly: { range: {}, spent: {} } };
        budgets({ amount: 150, period: 'monthly', available: 1350, thisMonthOnly: 50, billsOverAverage: 1100 });
        expect(mod._getPeriodToDate(home).budget).toBeCloseTo(600 + 1200 + 1200 + 50, 6);
        expect(mod._getBudgetFor(child, 'monthly')).toBe(1350);
    });

    it('is marked on the row, edited in place and taken off again', async () => {
        budgets({ amount: 140, period: 'monthly', available: 140, oneMonth: true, normal: { amount: 1200, period: 'yearly' } });
        mod.renderBudgetTree();
        expect(document.querySelector('.budget-period-select').value).toBe('one-month');
        expect(document.querySelector('.budget-one-month-hint').textContent).toContain('Normally £1200.00 a year');

        await mod.saveCategoryBudget('1', { budgetAmount: '90' });
        expect(apiFetch).toHaveBeenLastCalledWith(url, { method: 'PUT', body: { amount: 90 } });
        expect(apiFetch).toHaveBeenCalledTimes(1);

        document.querySelector('.budget-one-month-clear').click();
        await vi.waitFor(() => expect(apiFetch).toHaveBeenLastCalledWith(url, { method: 'PUT', body: { amount: null } }));
    });

    it('gives way to the normal budget when its period is picked, without changing that budget', async () => {
        budgets({ amount: 140, period: 'monthly', available: 140, oneMonth: true, normal: { amount: 1200, period: 'yearly' } });
        mod.fetchEffectiveBudgets = vi.fn(() => budgets({ amount: 1200, period: 'yearly', available: 1200 }));
        mod.renderBudgetTree();
        pick('yearly');
        await vi.waitFor(() => expect(mod.updateBudgetSummary).toHaveBeenCalled());
        expect(apiFetch).toHaveBeenCalledTimes(1);
        expect(apiFetch).toHaveBeenCalledWith(url, { method: 'PUT', body: { amount: null } });
    });
});
