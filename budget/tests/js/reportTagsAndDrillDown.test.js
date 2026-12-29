/**
 * What a report counted goes with what is made from it: a file holds the tag
 * filter the page has, and a slice opens the transactions it added up.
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

function makeModule() {
    const mod = Object.create(ReportsModule.prototype);
    mod.app = { accounts: [], settings: { default_currency: 'GBP' }, categories: [], openTransactionsForCategory: vi.fn() };
    mod.reportCharts = {};
    mod.getSelectedReportAccountIds = () => [3, 4];
    return mod;
}

beforeEach(() => {
    charts.length = 0;
    HTMLCanvasElement.prototype.getContext = () => ({});
    global.OC = { generateUrl: (u) => u, requestToken: 'tok' };
    global.fetch = vi.fn(async () => ({
        ok: true,
        json: async () => ({ data: [{ id: null, uncategorized: true, total: 15 }], totals: { amount: 15 } }),
        blob: async () => new Blob([]),
    }));
    document.body.innerHTML = `
        <input id="report-start-date" value="2026-01-01"><input id="report-end-date" value="2026-01-31">
        <input type="checkbox" id="report-include-untagged">
        <canvas id="report-spending-chart"></canvas>
        <span id="total"></span><span id="change"></span>`;
});

afterEach(() => {
    delete global.OC;
    delete global.fetch;
    document.body.innerHTML = '';
});

describe('a report and what is made from it', () => {
    it('sends the chosen tags with the export', async () => {
        const mod = makeModule();
        mod.selectedReportTags = new Set([7]);

        await mod.exportStandardReport('csv', 'summary');

        const body = JSON.parse(global.fetch.mock.calls[0][1].body);
        expect(body.tagIds).toEqual([7]);
        expect(body.includeUntagged).toBe(false);
    });

    it('sends no tag filter when none is chosen', async () => {
        const mod = makeModule();

        await mod.exportStandardReport('csv', 'summary');

        const body = JSON.parse(global.fetch.mock.calls[0][1].body);
        expect(body).not.toHaveProperty('tagIds');
        expect(body).not.toHaveProperty('includeUntagged');
    });

    it('opens what a slice counted', async () => {
        const mod = makeModule();
        const params = new URLSearchParams({ startDate: '2026-01-01', endDate: '2026-01-31' });
        params.append('accountIds[]', '3');
        params.append('accountIds[]', '4');
        params.append('tagIds[]', '7');
        params.append('includeUntagged', 'false');

        await mod.generateSpendingReport(params);
        charts.at(-1).options.onClick({}, [{ index: 0 }]);

        expect(mod.app.openTransactionsForCategory).toHaveBeenCalledWith(null, {
            dateFrom: '2026-01-01',
            dateTo: '2026-01-31',
            accountId: '',
            report: { accountIds: ['3', '4'], excludeShared: false, tagIds: [7], includeUntagged: false },
        });
    });

    it('shows spending more in the colour for worse', () => {
        const mod = makeModule();
        const change = document.getElementById('change');

        mod.updateReportCard('total', 10, 'GBP', 'change', { direction: 'up', percentage: 5 });
        expect(change.className).toContain('positive');
        mod.updateReportCard('total', 10, 'GBP', 'change', { direction: 'up', percentage: 5 }, false);
        expect(change.className).toContain('negative');
        mod.updateReportCard('total', 10, 'GBP', 'change', { direction: 'down', percentage: 5 }, false);
        expect(change.className).toContain('positive');
        mod.updateReportCard('total', 10, 'GBP', 'change', { direction: 'none', percentage: 0 }, false);
        expect(change.className).toBe('summary-change ');
    });
});
