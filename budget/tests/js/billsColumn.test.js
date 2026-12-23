/** The Bills column on the Budget page (#507), and its settings. */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@nextcloud/l10n', () => ({
    translate: (_app, text, params = {}) =>
        String(text).replace(/\{(\w+)\}/g, (m, k) => (k in params ? params[k] : m)),
    translatePlural: (_app, singular, plural, count) => (count === 1 ? singular : plural),
    getLanguage: () => 'en',
    getLocale: () => 'en',
}));

import CategoriesModule from '../../src/modules/categories/CategoriesModule.js';
import SettingsModule from '../../src/modules/settings/SettingsModule.js';

const car = { id: 1, name: 'Car', type: 'expense', budgetAmount: 80, budgetPeriod: 'monthly', children: [] };
const food = { id: 2, name: 'Food', type: 'expense', budgetAmount: 0, budgetPeriod: 'monthly', children: [] };
let mod;

beforeEach(() => {
    document.body.innerHTML = `<div id="wrap"><div class="budget-tree-header"><div id="budget-col-bills"></div></div><div id="budget-tree"></div></div>`;
    mod = new CategoriesModule({ settings: {}, categories: [car, food] });
    Object.assign(mod, { categorySpending: { 1: 85 }, budgetType: 'expense', budgetMonth: '2026-08', _budgetTree: [car, food] });
    mod._recurringBudgets = { 1: 10, 2: 25 };
    mod.formatCurrency = (v) => '£' + Number(v).toFixed(2);
});

const row = (id) => document.querySelector(`.budget-category-row[data-category-id="${id}"]`);

describe('the Bills column', () => {
    it('is not there with the setting off', () => {
        mod._effectiveBudgets = { 1: { amount: 80, period: 'monthly', available: 80 } };
        mod.renderBudgetTree();
        expect(document.querySelector('.budget-bills')).toBeNull();
        expect(document.getElementById('wrap').classList.contains('with-bills')).toBe(false);
    });

    it('shows the bills beside the amount typed in, and measures against both', () => {
        mod._effectiveBudgets = {
            1: { amount: 80, period: 'monthly', available: 90, bills: 10 },
            2: { amount: 0, period: 'monthly', available: 25, bills: 25 },
        };
        mod.renderBudgetTree();
        expect(document.getElementById('wrap').classList.contains('with-bills')).toBe(true);
        expect(document.getElementById('budget-col-bills').textContent).toBe('Bills');
        expect(row(1).querySelector('.budget-bills').textContent).toBe('£10.00');
        expect(row(1).querySelector('.budget-input').value).toBe('80');
        expect(row(1).querySelector('.budget-aggregate-hint').textContent).toBe('Total: £90.00');
        expect(row(1).querySelector('.budget-remaining').textContent.trim()).toBe('£5.00');
        // The bills are the budget's, not an "auto" amount standing in for one
        expect(row(2).querySelector('.budget-auto-hint')).toBeNull();
        expect(row(2).querySelector('.budget-remaining').textContent.trim()).toBe('£25.00');
    });
});

describe('its settings', () => {
    it('replace the bills fallback while on', () => {
        document.body.innerHTML = `<input type="checkbox" id="setting-budget-bills-on-top"><input type="checkbox" id="setting-budget-from-bills">
            <div id="budget-bills-counting-item"></div>`;
        const settings = Object.create(SettingsModule.prototype);
        settings.syncBillsOnTopControls();
        expect(document.getElementById('budget-bills-counting-item').style.display).toBe('none');
        document.getElementById('setting-budget-bills-on-top').checked = true;
        settings.syncBillsOnTopControls();
        expect(document.getElementById('setting-budget-from-bills').disabled).toBe(true);
        expect(document.getElementById('budget-bills-counting-item').style.display).toBe('');
    });
});
