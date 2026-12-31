/**
 * Rules changing parts of split transactions (#506): the preview and the
 * result of a run show which rows are parts, and how many changed.
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('@nextcloud/l10n', () => ({
    translate: (_app, text, params = {}) =>
        String(text).replace(/\{(\w+)\}/g, (m, k) => (k in params ? params[k] : m)),
    translatePlural: (_app, singular, plural, count) => (count === 1 ? singular : plural).replace('%n', count),
}));

const { showSuccess } = vi.hoisted(() => ({ showSuccess: vi.fn() }));
vi.mock('../../src/utils/notifications.js', () => ({
    showSuccess, showError: vi.fn(), showWarning: vi.fn(), showInfo: vi.fn(),
}));

import RulesModule from '../../src/modules/rules/RulesModule.js';

const WHOLE = { id: 1, date: '2026-12-01', description: 'TESCO', amount: 60, categoryId: null, isSplit: true };
const PART = { id: 1, splitId: 9, date: '2026-12-01', description: 'TESCO', partDescription: 'milk & <b>', amount: 40, categoryId: 5, isSplit: false };

function makeModule() {
    document.body.innerHTML = `
        <div id="rule-preview-section"><span id="rule-preview-count"></span><span id="rule-preview-limit-note"></span>
            <table id="rule-preview-table"><thead><tr></tr></thead><tbody></tbody></table></div>
        <div id="rule-run-results"><span id="rule-run-success-count"></span><span id="rule-run-skipped-count"></span>
            <span id="rule-run-failed-count"></span><p id="rule-run-split-parts"></p></div>
    `;
    const mod = Object.create(RulesModule.prototype);
    mod.app = { categories: [{ id: 5, name: 'Food' }], formatDate: d => d, formatCurrency: a => String(a) };
    mod.formatDate = d => d;
    mod.formatCurrency = a => String(a);
    return mod;
}

const cells = () => [...document.querySelectorAll('tbody tr')]
    .map(row => [...row.children].map(cell => cell.textContent.replace(/\s+/g, ' ').trim()));

beforeEach(() => showSuccess.mockClear());

describe('split parts in the rule preview and results', () => {
    it('marks a part and shows its own description, amount and category', () => {
        makeModule().displayRulePreview({ totalMatches: 3, matches: [WHOLE, PART, { ...PART, partDescription: null, categoryId: null }] });

        expect(cells()).toEqual([
            ['2026-12-01', 'TESCO', '60', 'Split'],
            ['2026-12-01', 'milk & <b> Split part TESCO', '40', 'Food'],
            ['2026-12-01', 'No description Split part TESCO', '40', 'Uncategorized'],
        ]);
        expect(document.querySelector('tbody b')).toBeNull();
    });

    it('says how many parts a run changed, and nothing when it was none', () => {
        const mod = makeModule();
        mod.displayRunResults({ success: 1, skipped: 0, failed: 0, splitParts: 2, applied: [PART] });
        expect(document.getElementById('rule-run-split-parts').textContent).toBe('2 split parts changed');
        mod.displayRunResults({ success: 1, skipped: 0, failed: 0, splitParts: 0, applied: [] });
        expect(document.getElementById('rule-run-split-parts').textContent).toBe('');

        mod._showRunMessage({ splitParts: 1 }, 'Done');
        mod._showRunMessage({ splitParts: 0 }, 'Done');
        expect(showSuccess.mock.calls).toEqual([['Done (1 split part changed)'], ['Done']]);
    });
});
