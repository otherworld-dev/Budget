/**
 * Money from a report is shown in the currency the report is in. A report on
 * a euro account had the right amounts with the default currency's symbol, on
 * the Reports page and on the dashboard tiles set to one account.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('@nextcloud/l10n', () => ({
    translate: (_app, text, params = {}) =>
        String(text).replace(/\{(\w+)\}/g, (m, k) => (k in params ? params[k] : m)),
    translatePlural: (_app, singular, plural, count) => (count === 1 ? singular : plural),
}));

const charts = vi.hoisted(() => []);
vi.mock('../../src/utils/chart.js', () => ({
    default: class {
        constructor(_ctx, config) {
            charts.push(config);
        }
        static register() {}
        destroy() {}
    },
}));

import ReportsModule from '../../src/modules/reports/ReportsModule.js';
import DashboardModule from '../../src/modules/dashboard/DashboardModule.js';
import { sharedCurrency } from '../../src/utils/accounts.js';

let responses;

beforeEach(() => {
    charts.length = 0;
    HTMLCanvasElement.prototype.getContext = () => ({});
    global.OC = { generateUrl: (u) => u, requestToken: 'tok' };
    global.fetch = vi.fn(async (url) => ({
        ok: true,
        json: async () => responses[Object.keys(responses).find(k => String(url).includes(k))],
    }));
});

afterEach(() => {
    delete global.OC;
    delete global.fetch;
    document.body.innerHTML = '';
});

function makeReports(accounts = []) {
    const mod = Object.create(ReportsModule.prototype);
    mod.app = { accounts, settings: { default_currency: 'GBP' }, categories: [], openTransactionsForCategory: vi.fn() };
    mod.reportCharts = {};
    return mod;
}

function makeDashboard() {
    const mod = Object.create(DashboardModule.prototype);
    mod.app = {
        settings: { default_currency: 'GBP' },
        accounts: [],
        categories: [],
        charts: {},
        dashboardConfig: { widgets: { tileSettings: {} } },
        widgetData: {},
        widgetDataLoaded: {},
        getPrimaryCurrency: () => 'GBP',
    };
    return mod;
}

/** What every tooltip and money axis of the last chart prints for 77. */
function chartMoney() {
    const { options } = charts.at(-1);
    const texts = [options.plugins.tooltip.callbacks.label({ raw: 77, label: 'x', dataset: { label: 'x' } })];
    const tick = options.scales?.y?.ticks?.callback;
    if (tick) texts.push(tick(77));
    return texts.join(' ');
}

const text = (id) => document.getElementById(id).textContent;

describe('Reports page', () => {
    it.each([['EUR', '€', '£'], [null, '£', '€']])('shows the summary in %s as %s', async (currency, symbol, other) => {
        document.body.innerHTML = '<span id="report-total-income"></span><span id="report-total-expenses"></span>'
            + '<span id="report-net-income"></span><canvas id="report-trend-chart"></canvas>';
        responses = { 'summary-comparison': {
            currency,
            baseCurrency: 'GBP',
            totals: { totalIncome: 100, totalExpenses: 77, netIncome: 23 },
            trends: { labels: ['Jan 2026'], income: [100], expenses: [77] },
        } };

        await makeReports().generateSummaryReport(new URLSearchParams());

        const shown = text('report-total-income') + text('report-total-expenses') + text('report-net-income') + chartMoney();
        expect(shown).toContain(symbol);
        expect(shown).not.toContain(other);
    });

    it('shows spending, its chart and its legend in the report currency', async () => {
        document.body.innerHTML = '<canvas id="report-spending-chart"></canvas><div id="report-spending-legend"></div>'
            + '<table id="report-categories-table"><tbody></tbody></table><table id="report-vendors-table"><tbody></tbody></table>';
        responses = {
            'groupBy=category': { currency: 'EUR', data: [{ id: 1, name: 'Food', total: 77, count: 1 }], totals: { amount: 77 } },
            'groupBy=vendor': { currency: 'EUR', data: [{ name: 'Shop', total: 77, count: 1 }] },
        };

        await makeReports().generateSpendingReport(new URLSearchParams());

        const shown = document.body.textContent + chartMoney();
        expect(text('report-spending-legend')).toContain('€77');
        expect(chartMoney()).toContain('€77');
        expect(shown).not.toContain('£');
    });

    it('shows the category matrix in the report currency, not the base one', () => {
        document.body.innerHTML = '<div id="category-monthly-table"></div>';
        makeReports().renderCategoryMonthlyMatrix({
            currency: 'EUR',
            baseCurrency: 'GBP',
            period: { months: ['2026-01'] },
            rows: [{ id: 1, name: 'Food', depth: 0, monthly: { '2026-01': -77 }, total: -77 }],
            totals: { monthly: { '2026-01': -77 }, total: -77 },
        });

        expect(text('category-monthly-table')).toContain('€77');
        expect(text('category-monthly-table')).not.toContain('£');
    });
});

describe('dashboard tiles', () => {
    it('shows a category tile set to a euro account in euros', async () => {
        document.body.innerHTML = '<div id="top-categories-list"></div>';
        responses = { 'reports/spending': { currency: 'EUR', data: [{ id: 1, name: 'Food', total: 77 }] } };

        await makeDashboard().refreshTopCategoriesWidget();

        expect(text('top-categories-list')).toContain('€77');
    });

    it('shows the trend and spending charts in euros', async () => {
        document.body.innerHTML = '<canvas id="trend-chart"></canvas><canvas id="spending-chart"></canvas><div id="spending-chart-legend"></div>';
        responses = {
            'reports/summary': { currency: 'EUR', trends: { labels: ['Jan 2026'], income: [1], expenses: [77] } },
            'reports/spending': { currency: 'EUR', data: [{ id: 1, name: 'Food', total: 77 }] },
        };
        const dash = makeDashboard();

        await dash.refreshTrendChart(6, 5);
        expect(chartMoney()).toContain('€77');
        expect(chartMoney()).not.toContain('£');

        await dash.refreshSpendingChart('spendingChart', 5);
        expect(chartMoney()).toContain('€77');
        expect(text('spending-chart-legend')).toContain('€77');
        expect(text('spending-chart-legend')).not.toContain('£');
    });

    it('shows each transaction in its account currency', () => {
        document.body.innerHTML = '<div id="large-transactions-list"></div>';
        const dash = makeDashboard();
        dash.app.widgetData.largeTransactions = [{ id: 1, amount: 77, type: 'debit', date: '2026-01-05', description: 'x', accountCurrency: 'EUR' }];

        dash.updateLargeTransactionsWidget();

        expect(text('large-transactions-list')).toContain('€77');
    });

    it('keeps net worth in the base currency once pensions are in it', () => {
        document.body.innerHTML = '<span id="hero-net-worth-value"></span><span id="hero-income-value"></span>';
        const dash = makeDashboard();
        dash.updateConversionIndicator = vi.fn();
        const summary = { currency: 'EUR', baseCurrency: 'GBP', totals: { currentBalance: 50, totalIncome: 77 } };

        dash.updateDashboardHero(summary);
        expect(text('hero-net-worth-value')).toContain('€50');
        expect(text('hero-income-value')).toContain('€77');

        dash.updateDashboardHero(summary, { totalPensionWorth: 10 });
        expect(text('hero-net-worth-value')).toContain('£60');
    });
});

describe('sharedCurrency', () => {
    const accounts = [
        { id: 1, currency: 'EUR' },
        { id: 2, currency: 'EUR' },
        { id: 3, currency: 'GBP', _shared: true },
        { id: 4, currency: 'JPY', excludedFromReports: true },
    ];

    it('is the one currency the reported accounts hold, else null', () => {
        expect(sharedCurrency(accounts, { excludeShared: true })).toBe('EUR');
        expect(sharedCurrency(accounts)).toBeNull();
        expect(sharedCurrency([])).toBeNull();
    });
});
