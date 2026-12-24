/**
 * The reconciliation bar keeps the last rows of the list clickable (#516).
 *
 * The bar is fixed over the foot of the window, and in a narrower window
 * it wraps onto a second line. Nothing under the list made room for it, so
 * with the list scrolled to its end the last row sat under the bar and
 * could not be ticked. While a session is open the page now keeps the
 * bar's height free at its foot, follows it when the window is resized,
 * and gives it back when the session is left.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('@nextcloud/l10n', () => ({
    translate: (_app, text, vars) => text.replace(/{(\w+)}/g, (m, k) => (vars && k in vars ? String(vars[k]) : m)),
    translatePlural: (_app, singular, plural, count) => (count === 1 ? singular : plural),
}));

vi.mock('../../src/utils/api.js', () => ({
    apiFetch: vi.fn(),
    ApiError: class ApiError extends Error {},
}));

vi.mock('../../src/utils/notifications.js', () => ({
    showSuccess: vi.fn(),
    showError: vi.fn(),
    showWarning: vi.fn(),
}));

import TransactionsModule from '../../src/modules/transactions/TransactionsModule.js';
import { cascadedDeclarations, resolve } from './helpers/cascade.js';

// jsdom lays nothing out, so the bar's height is whatever this says
let barHeight = 111;
// Every test leaves its session in afterEach, so no resize listener outlives it
let session = null;

function startSession() {
    const mod = Object.create(TransactionsModule.prototype);
    mod.formatCurrency = (v) => Number(v).toFixed(2);
    mod.formatDate = (d) => d;
    mod.app = { loadTransactions: vi.fn() };
    mod.reconcileMode = true;
    mod.reconcileSession = {
        session: { accountId: 7, statementBalance: 130, startingBalance: 150, statementDate: '2026-04-30' },
        tickedIds: [],
        tickedSum: 0,
        tickedCount: 0,
        untickedCount: 12,
        difference: -20,
        isBalanced: false,
    };
    mod.renderReconcileBar();
    session = mod;
    return mod;
}

/** The bar's height the page is keeping free, as set on <body> */
const reserved = () => document.body.style.getPropertyValue('--reconcile-bar-height');

/** The bottom padding style.css gives the page's content, with `vars` filled in */
function contentPaddingBottom(vars) {
    const wrapper = document.getElementById('app-content-wrapper');
    return resolve(cascadedDeclarations(wrapper, 'light')['padding-bottom'], vars);
}

beforeEach(() => {
    barHeight = 111;
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function () {
        return this.id === 'reconcile-session-bar' ? barHeight : 0;
    });
    document.body.innerHTML = `
        <div id="app-content"><div id="app-content-wrapper"></div></div>
        <div id="reconcile-panel"></div>
        <button id="reconcile-mode-btn"></button>
    `;
});

afterEach(() => {
    session?.exitReconcileMode();
    session = null;
    vi.restoreAllMocks();
    document.body.innerHTML = '';
});

describe('the room under the list during a reconciliation session', () => {
    it('is as high as the bar once the bar is shown', () => {
        startSession();

        expect(document.getElementById('reconcile-session-bar')).not.toBeNull();
        expect(reserved()).toBe('111px');
        expect(contentPaddingBottom({ '--reconcile-bar-height': reserved() })).toBe('calc(8px + 111px)');
    });

    it('follows the bar when a resize makes it wrap differently', () => {
        startSession();

        barHeight = 64;
        window.dispatchEvent(new Event('resize'));
        expect(reserved()).toBe('64px');
    });

    it('is given back when the session is left', () => {
        const mod = startSession();

        mod.exitReconcileMode();

        expect(document.getElementById('reconcile-session-bar')).toBeNull();
        expect(reserved()).toBe('');
        expect(contentPaddingBottom({})).toBe('calc(8px + 0px)');
        // and a later resize does not bring it back
        window.dispatchEvent(new Event('resize'));
        expect(reserved()).toBe('');
    });
});
