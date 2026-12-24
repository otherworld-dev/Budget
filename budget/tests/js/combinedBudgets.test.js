/** Combined budgets on the Budget page (#503). */
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('@nextcloud/l10n', () => ({
    translate: (_app, text, params = {}) =>
        String(text).replace(/\{(\w+)\}/g, (m, k) => (k in params ? params[k] : m)),
    translatePlural: (_app, singular, plural, count) => (count === 1 ? singular : plural).replace('%n', count),
    getLanguage: () => 'en',
    getLocale: () => 'en',
}));
vi.mock('../../src/utils/notifications.js', () => ({ showSuccess: vi.fn(), showError: vi.fn(), showWarning: vi.fn() }));
const apiFetch = vi.fn();
vi.mock('../../src/utils/api.js', () => ({ apiFetch: (...args) => apiFetch(...args), ApiError: class extends Error {} }));

import CombinedBudgets, { expenseRows, topmostOnly } from '../../src/modules/categories/combinedBudgets.js';
import { showError } from '../../src/utils/notifications.js';

const tree = [
    { id: 1, name: 'Food', type: 'expense', children: [{ id: 2, name: 'Snacks', type: 'expense' }] },
    { id: 3, name: '<i>Fun</i>', type: 'expense' },
    { id: 4, name: 'Pay', type: 'income' },
];
const budget = { id: 9, name: 'Going <b>out</b>', amount: 1200, period: 'yearly', categoryIds: [1, 3], accountIds: [5],
    categoryCount: 3, budgeted: 100, spent: 150, remaining: -50, toDate: { startDate: '2026-01-01', endDate: '2026-10-31', spent: 700 } };

let page;
let combined;
const el = (id) => document.getElementById(id);

beforeEach(() => {
    vi.clearAllMocks();
    document.body.innerHTML = `
        <details id="combined-budgets-section" hidden><span id="combined-budgets-count"></span><p id="combined-budgets-empty"></p>
            <table id="combined-budgets-table"><tbody id="combined-budgets-list"></tbody></table><button id="combined-budget-add"></button></details>
        <div id="combined-budget-modal" style="display:none"><h3 id="combined-budget-title"></h3><form id="combined-budget-form">
            <input id="combined-budget-name"><input id="combined-budget-amount">
            <select id="combined-budget-period"><option value="monthly"></option><option value="yearly"></option></select>
            <div id="combined-budget-categories"></div><small id="combined-budget-kept" hidden></small><input type="checkbox" id="combined-budget-some-accounts">
            <div id="combined-budget-accounts"></div>
            <button type="submit"></button><button type="button" class="cancel-btn"></button></form></div>`;
    page = { budgetMonth: '2026-10', budgetType: 'expense', categoryTree: tree, accounts: [{ id: 5, name: 'Joint' }, { id: 6, name: 'Mine' }],
        formatCurrency: (v) => '£' + v.toFixed(2), filterBudgetCategories: (list) => list };
    combined = new CombinedBudgets(page);
    apiFetch.mockResolvedValue([budget]);
});

const box = (list, value) => document.querySelector(`#${list} input[value="${value}"]`);
const toggle = (list, value) => box(list, value).click();
const submit = () => el('combined-budget-form').dispatchEvent(new Event('submit', { cancelable: true }));

describe('combined budgets', () => {
    it('lists expense categories with their depth, and drops ones a parent covers', () => {
        const rows = expenseRows(tree);
        expect(rows.map(r => [r.id, r.depth])).toEqual([[1, 0], [2, 1], [3, 0]]);
        expect(topmostOnly(rows, new Set([1, 2, 3]))).toEqual([1, 3]);
    });

    it('shows each budget, escaped, on the Expenses tab only', async () => {
        await combined.load();
        const html = el('combined-budgets-list').innerHTML;
        expect(html).toContain('Going &lt;b&gt;out&lt;/b&gt;');
        expect(html).toContain('Food, &lt;i&gt;Fun&lt;/i&gt; · Joint');
        expect(html).toContain('£700.00 of £1200.00 this year');
        expect(html).toContain('Over budget');
        expect(el('combined-budgets-section').hidden).toBe(false);
        page.budgetType = 'income';
        combined.render();
        expect(el('combined-budgets-section').hidden).toBe(true);
    });

    it('ticks and locks the subcategories of a chosen category', async () => {
        await combined.load();
        combined.open(null);
        toggle('combined-budget-categories', 1);
        expect(box('combined-budget-categories', 2).checked).toBe(true);
        expect(box('combined-budget-categories', 2).disabled).toBe(true);
        toggle('combined-budget-categories', 1);
        expect(box('combined-budget-categories', 2).checked).toBe(false);
        expect(box('combined-budget-categories', 2).disabled).toBe(false);
    });

    it('saves a new budget over every account, and an edited one over the chosen ones', async () => {
        await combined.load();
        combined.open(null);
        el('combined-budget-name').value = ' Trips ';
        el('combined-budget-amount').value = '80';
        submit();
        expect(showError).toHaveBeenCalledWith('Choose at least one expense category');
        await new Promise(resolve => setTimeout(resolve)); // the first try has let go of the button
        toggle('combined-budget-categories', 1);
        submit();
        await vi.waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/apps/budget/api/combined-budgets', expect.objectContaining({
            method: 'POST', body: { name: 'Trips', amount: 80, period: 'monthly', categoryIds: [1], accountIds: null },
        })));
        await vi.waitFor(() => expect(el('combined-budget-modal').style.display).toBe('none'));

        await new Promise(resolve => setTimeout(resolve));
        combined.open(9);
        expect(el('combined-budget-accounts').hidden).toBe(false);
        submit();
        await vi.waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/apps/budget/api/combined-budgets/9', expect.objectContaining({
            method: 'PUT', body: { name: 'Going <b>out</b>', amount: 1200, period: 'yearly', categoryIds: [1, 3], accountIds: [5] },
        })));
    });

    it('keeps chosen categories the list hides, and says so', async () => {
        page.filterBudgetCategories = (list) => list.filter(cat => cat.id !== 3); // Fun is left out for now
        await combined.load();
        combined.open(9);
        expect(el('combined-budget-kept').hidden).toBe(false);
        expect(el('combined-budget-kept').textContent).toContain('1 more category is chosen');
        submit();
        await vi.waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/apps/budget/api/combined-budgets/9', expect.objectContaining({
            body: expect.objectContaining({ categoryIds: [1, 3] }),
        })));
        await new Promise(resolve => setTimeout(resolve));
        combined.open(null);
        expect(el('combined-budget-kept').hidden).toBe(true);
    });

    it('offers no account left out of reports, and marks one chosen before', async () => {
        page.accounts = [{ id: 5, name: 'Joint', excludedFromReports: true }, { id: 6, name: 'Mine', excludedFromReports: true }, { id: 7, name: 'Shop' }];
        await combined.load();
        expect(el('combined-budgets-list').textContent).toContain('Joint (not counted, left out of reports)');
        combined.open(9);
        expect(box('combined-budget-accounts', 5).checked).toBe(true);
        expect(box('combined-budget-accounts', 5).parentElement.textContent).toContain('not counted');
        expect(box('combined-budget-accounts', 6)).toBeNull();
        expect(box('combined-budget-accounts', 7)).not.toBeNull();
    });
});
