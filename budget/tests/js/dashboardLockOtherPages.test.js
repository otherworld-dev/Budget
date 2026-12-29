/**
 * Locking the dashboard hides the boxes on its own tiles only. It took the
 * Account and Period boxes of the category chart with it, for good.
 */

import { describe, it, expect, afterEach, vi } from 'vitest';

vi.mock('@nextcloud/l10n', () => ({
    translate: (_app, text, params = {}) =>
        String(text).replace(/\{(\w+)\}/g, (m, k) => (k in params ? params[k] : m)),
    translatePlural: (_app, singular, plural, count) => (count === 1 ? singular : plural),
}));

import DashboardModule from '../../src/modules/dashboard/DashboardModule.js';

afterEach(() => { document.body.innerHTML = ''; });

describe('updateDashboardLockUI', () => {
    it.each([true, false])('leaves the category page alone (locked: %s)', (locked) => {
        document.body.innerHTML = `
            <button id="toggle-dashboard-lock-btn"><span id="lock-btn-text"></span></button>
            <div id="dashboard-hint"><span></span><span></span></div>
            <div id="dashboard-view"><select id="trend" class="card-select"></select></div>
            <div id="categories-view"><select id="category-chart-account" class="card-select"></select></div>`;
        const mod = Object.create(DashboardModule.prototype);
        mod.app = { settings: {} };
        Object.defineProperty(mod, 'dashboardLocked', { value: locked });
        mod.addTileControls = vi.fn();
        mod.updateAddTilesMenu = vi.fn();
        mod._compactEmptyTiles = vi.fn();

        mod.updateDashboardLockUI();

        expect(document.getElementById('trend').style.display).toBe('none');
        expect(document.getElementById('category-chart-account').style.display).toBe('');
    });
});
