/**
 * Dashboard tiles that showed nothing, or the wrong thing, whatever the data:
 * a list answer read as an array, figures nested one level deeper, every
 * account in pounds, settings that were offered and not used.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('@nextcloud/l10n', () => ({
    translate: (_app, text, params = {}) =>
        String(text).replace(/\{(\w+)\}/g, (m, k) => (k in params ? params[k] : m)),
    translatePlural: (_app, singular, plural, count) =>
        (count === 1 ? singular : plural).replace('%n', count),
}));

import DashboardModule from '../../src/modules/dashboard/DashboardModule.js';
import { DASHBOARD_WIDGETS } from '../../src/config/dashboardWidgets.js';

let requested;
let answers;

function makeDashboard(tileSettings = {}, app = {}) {
    const mod = Object.create(DashboardModule.prototype);
    mod.app = {
        settings: { default_currency: 'GBP' },
        dashboardConfig: { hero: { visibility: {} }, widgets: { tileSettings, visibility: {} } },
        widgetData: {},
        widgetDataLoaded: {},
        accounts: [],
        categories: [],
        getPrimaryCurrency: () => 'GBP',
        ...app,
    };
    return mod;
}

const text = (id) => document.getElementById(id).textContent.replace(/\s+/g, ' ').trim();

beforeEach(() => {
    requested = [];
    answers = {};
    global.OC = { generateUrl: (u) => u, requestToken: 'tok' };
    global.fetch = vi.fn(async (url) => {
        requested.push(String(url));
        const key = Object.keys(answers).find(k => String(url).includes(k));
        return { ok: true, json: async () => answers[key] ?? [] };
    });
});

afterEach(() => {
    delete global.OC;
    delete global.fetch;
    document.body.innerHTML = '';
});

describe('dashboard tiles', () => {
    it('lists the largest transactions, as many as asked for', async () => {
        document.body.innerHTML = '<div id="large-transactions-list"></div>';
        answers['/transactions?'] = { total: 9, transactions: [100, 300, 200, 50].map((amount, id) => ({ id, amount, type: 'debit', date: '2026-01-05', description: `Shop ${amount}` })) };
        const dash = makeDashboard({ largeTransactions: { rowCount: 3 } });

        await dash.loadWidgetData('largeTransactions', true);
        dash.updateLargeTransactionsWidget();

        expect(requested[0]).toContain('limit=3');
        expect([...document.querySelectorAll('.widget-item-name')].map(e => e.textContent)).toEqual(['Shop 300', 'Shop 200', 'Shop 100']);
    });

    it('works out spending velocity from the summary\'s totals', async () => {
        answers['/reports/summary'] = { totals: { totalExpenses: 550 } };
        const dash = makeDashboard();

        await dash.loadWidgetData('spendingVelocity', true);

        expect(dash.widgetData.spendingVelocity.dailyRate).toBeCloseTo(550 / new Date().getDate());
    });

    it('shows transfers the matcher finds, without the next tile waiting', async () => {
        document.body.innerHTML = '<div id="unmatched-transfers-list">Loading...</div>';
        answers['unmatched-transfers'] = { candidates: [{ transaction: { id: 1, amount: 25, date: '2026-01-05', description: 'To pocket', accountCurrency: 'GBP' }, matches: [{}] }] };
        const dash = makeDashboard();

        await dash.loadWidgetData('unmatchedTransfers', true);
        dash.updateUnmatchedTransfersWidget();
        await vi.waitFor(() => expect(text('unmatched-transfers-list')).toContain('To pocket'));
    });

    it('adds up each kind of account in one currency', () => {
        document.body.innerHTML = '<div id="payment-breakdown-list"></div>';
        makeDashboard().updatePaymentBreakdownWidget([
            { type: 'checking', balance: 50 },
            { type: 'checking', balance: 156.25, currency: 'USD', convertedBalance: 100 },
            { type: 'credit_card', balance: -20 },
        ]);

        expect(text('payment-breakdown-list')).toMatch(/Checking 2 accounts £150\.00 Credit Cards 1 account -£20\.00/);
    });

    it('shows an account\'s performance in its own currency', () => {
        document.body.innerHTML = '<div id="account-performance-list"></div>';
        makeDashboard().updateAccountPerformanceWidget([{ name: 'Dollars', currency: 'USD', balance: 156.25, net: -10 }]);

        expect(text('account-performance-list')).toMatch(/Dollars \$156\.25 ↓ \$10\.00/);
    });

    it('says which accounts were never reconciled, those first', () => {
        document.body.innerHTML = '<div id="reconciliation-status-list"></div>';
        const dash = makeDashboard({}, { accounts: [{ id: 1, lastReconciled: '2026-01-31' }, { id: 2, lastReconciled: null }] });

        dash.updateReconciliationStatusWidget([{ id: 1, name: 'Current' }, { id: 2, name: 'Card' }]);

        expect(text('reconciliation-status-list')).toMatch(/^Card Never reconciled Current .*2026/);
    });

    it('holds category trends to the account and to top-level categories', async () => {
        answers['/categories/spending'] = [{ categoryId: 1, name: 'Food', spent: 10 }, { categoryId: 2, name: 'Groceries', spent: 30 }];
        const dash = makeDashboard({ categoryTrends: { accountId: 5, topLevelOnly: true } }, {
            accounts: [{ id: 5 }],
            categories: [{ id: 1, name: 'Food', type: 'expense' }, { id: 2, name: 'Groceries', type: 'expense', parentId: 1 }],
        });

        await dash.loadWidgetData('categoryTrends', true);

        expect(requested.every(u => u.includes('accountId=5'))).toBe(true);
        expect(dash.widgetData.categoryTrends).toMatchObject([{ name: 'Food', currentTotal: 40, previousTotal: 40 }]);
    });

    it('offers every group of tiles in the Add Tiles menu', () => {
        document.body.innerHTML = '<div id="add-tiles-menu-list"></div>';
        makeDashboard().updateAddTilesMenu();

        const offered = [...document.querySelectorAll('.add-tile-btn:not(.add-another-btn)')].map(b => b.dataset.widgetId);
        expect(offered.sort()).toEqual([...Object.keys(DASHBOARD_WIDGETS.hero), ...Object.keys(DASHBOARD_WIDGETS.widgets)].sort());
    });

    it('offers first the chart type that is drawn when none is chosen', () => {
        expect(DASHBOARD_WIDGETS.widgets.trendChart.settingsSchema.chartType[0]).toBe('line');
    });

    it('keeps the lock and the columns as they were left', () => {
        document.body.innerHTML = '<div id="dashboard-columns-picker"><button class="columns-btn active" data-cols="3"></button><button class="columns-btn" data-cols="4"></button></div>';
        const dash = makeDashboard({}, { settings: { dashboard_locked: 'false', dashboard_grid_columns: '4' }, dashboardLocked: true });

        dash.applySavedLayoutSettings();

        expect(dash.app.dashboardLocked).toBe(false);
        expect(dash.gridColumns).toBe(4);
        expect(document.querySelector('.columns-btn.active').dataset.cols).toBe('4');
    });

    it('shows an added debt tile again on the next load', async () => {
        document.body.innerHTML = '<div data-widget-id="debtChart" data-widget-category="widget" style="display: none"></div>';
        const dash = makeDashboard();
        dash.app.dashboardConfig.widgets.visibility = { debtChart: true };
        dash.app.needsLazyLoad = () => false;

        await dash.applyDashboardVisibility();

        expect(document.querySelector('[data-widget-id="debtChart"]').style.display).toBe('');
    });

    it('fills in Quick Add when the tile is added', async () => {
        const dash = makeDashboard({}, { initQuickAddForm: vi.fn(), needsLazyLoad: () => false, dashboardLocked: true });
        dash.updateAddTilesMenu = vi.fn();
        dash.saveDashboardVisibility = vi.fn();

        await dash.showWidget('quickAdd', 'widget');

        expect(dash.app.initQuickAddForm).toHaveBeenCalledOnce();
    });
});
