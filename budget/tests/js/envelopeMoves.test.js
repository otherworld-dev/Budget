/** Moving money between envelopes on the Budget page (#495). */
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

import EnvelopeMoves, { moveTargets, movesTooMuch } from '../../src/modules/categories/envelopeMoves.js';
import { showError } from '../../src/utils/notifications.js';

const envelopes = [
    { categoryId: 1, name: 'Food', owner: 'alice', sharedBy: null, available: 40 },
    { categoryId: 2, name: 'Fun', owner: 'alice', sharedBy: null, available: 10 },
    { categoryId: 3, name: 'House', owner: 'bob', sharedBy: 'Bob', available: 5 },
];
const move = { id: 7, date: '2026-10-04', month: '2026-10', amount: 5, note: '<b>x</b>', sharedBy: null, canDelete: true,
    fromCategoryId: 1, fromName: 'Food', fromHidden: false, fromCounts: true, toCategoryId: null, toName: null, toHidden: false, toCounts: true };

let page;
let moves;

beforeEach(() => {
    vi.clearAllMocks();
    document.body.innerHTML = `
        <details id="envelope-moves-section" hidden><span id="envelope-moves-count"></span>
            <table><tbody id="envelope-moves-list"></tbody></table></details>
        <div id="envelope-move-modal" style="display:none"><form id="envelope-move-form">
            <select id="envelope-move-from"></select><small id="envelope-move-from-available"></small>
            <select id="envelope-move-to"></select><small id="envelope-move-to-available"></small>
            <input id="envelope-move-amount"><small id="envelope-move-warning" hidden></small>
            <input id="envelope-move-note"><p id="envelope-move-month"></p>
            <button type="submit"></button><button type="button" class="cancel-btn"></button></form></div>`;
    page = { budgetMonth: '2026-10', budgetType: 'expense', formatCurrency: (v) => '£' + v.toFixed(2), refreshBudgetFigures: vi.fn() };
    moves = new EnvelopeMoves(page);
    apiFetch.mockResolvedValue({ envelopes, moves: [move] });
});

const type = (value) => {
    const input = document.getElementById('envelope-move-amount');
    input.value = value;
    input.dispatchEvent(new Event('input'));
};
const text = (id) => document.getElementById(id).textContent;

describe('envelope moves', () => {
    it('only offers the other envelopes of the same owner', () => {
        expect(moveTargets(envelopes, 1).map(e => e.categoryId)).toEqual([2]);
        expect(moveTargets(envelopes, 3)).toEqual([]);
    });

    it('counts an overdrawn envelope as having nothing to move', () => {
        expect(movesTooMuch(40, 40)).toBe(false);
        expect(movesTooMuch(40, 40.01)).toBe(true);
        expect(movesTooMuch(-5, 1)).toBe(true);
    });

    it('shows what is available and warns, without refusing, above it', async () => {
        await moves.open(1);
        type('15');
        expect(text('envelope-move-from-available')).toBe('£40.00 available, £25.00 after the move');
        expect(text('envelope-move-to-available')).toBe('£10.00 available, £25.00 after the move');
        expect(document.getElementById('envelope-move-warning').hidden).toBe(true);
        type('60');
        expect(document.getElementById('envelope-move-warning').hidden).toBe(false);

        document.getElementById('envelope-move-form').dispatchEvent(new Event('submit', { cancelable: true }));
        await vi.waitFor(() => expect(page.refreshBudgetFigures).toHaveBeenCalled());
        const [url, options] = apiFetch.mock.calls.at(-1);
        expect(url).toBe('/apps/budget/api/envelope-moves');
        expect(options.body).toEqual({ fromCategoryId: 1, toCategoryId: 2, amount: 60, month: '2026-10', note: null });
    });

    it('says so when there is nowhere to move money to', async () => {
        await moves.open(3);
        expect(showError).toHaveBeenCalled();
        expect(document.getElementById('envelope-move-modal').style.display).toBe('none');
    });

    it('lists the transfers, escaped, on the Expenses tab only', async () => {
        await moves.load();
        const section = document.getElementById('envelope-moves-section');
        expect(section.hidden).toBe(false);
        expect(section.innerHTML).toContain('&lt;b&gt;x&lt;/b&gt;');
        expect(section.textContent).toContain('Deleted category');
        page.budgetType = 'income';
        moves.render();
        expect(section.hidden).toBe(true);
    });

    it('ignores an answer for a month left behind', async () => {
        apiFetch.mockImplementation(async () => { page.budgetMonth = '2026-11'; return { envelopes, moves: [move] }; });
        await moves.load();
        expect(moves.envelopes).toEqual([]);
    });
});
