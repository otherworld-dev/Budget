/**
 * The rule preview and run results showed every amount as money in: amounts
 * are stored unsigned and the type was not looked at. And switching a rule
 * off sent the whole rule back, with the empty pattern a rule made in the
 * builder has, which the server could not save.
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('@nextcloud/l10n', () => ({
    translate: (_app, text) => text,
    translatePlural: (_app, singular) => singular,
}));

vi.mock('../../src/utils/notifications.js', () => ({
    showSuccess: vi.fn(), showError: vi.fn(), showWarning: vi.fn(), showInfo: vi.fn(),
}));

const { apiFetch } = vi.hoisted(() => ({ apiFetch: vi.fn(async () => ({})) }));
vi.mock('../../src/utils/api.js', async (original) => ({ ...await original(), apiFetch }));

import RulesModule from '../../src/modules/rules/RulesModule.js';

const OUT = { id: 1, date: '2026-12-01', description: 'TESCO', amount: 60, type: 'debit', categoryId: null };
const IN = { ...OUT, id: 2, description: 'Refund', type: 'credit' };

function makeModule() {
    document.body.innerHTML = `
        <div id="rule-preview-section"><span id="rule-preview-count"></span><span id="rule-preview-limit-note"></span>
            <table id="rule-preview-table"><thead><tr></tr></thead><tbody></tbody></table></div>
        <span id="rules-active-count">1</span><table><tr class="rule-row" data-rule-id="7"></tr></table>`;
    const mod = Object.create(RulesModule.prototype);
    mod.app = { categories: [], rules: [{ id: 7, name: 'Shops', pattern: '', schemaVersion: 2, active: true }] };
    mod.formatDate = d => d;
    mod.formatCurrency = a => String(a);
    return mod;
}

const amounts = () => [...document.querySelectorAll('#rule-preview-table tbody tr')]
    .map(row => [row.children[2].textContent, row.children[2].className]);

beforeEach(() => apiFetch.mockClear());

describe('rule preview and run results', () => {
    it('show money out as money out', () => {
        const mod = makeModule();
        mod.displayRulePreview({ totalMatches: 2, matches: [OUT, IN] });
        expect(amounts()).toEqual([['-60', 'amount-negative'], ['60', 'amount-positive']]);
        mod.displayRunResults({ success: 1, applied: [OUT] });
        expect(amounts()).toEqual([['-60', 'amount-negative']]);
    });
});

describe('toggleRuleActive', () => {
    it('sends only what changed', async () => {
        const mod = makeModule();
        await mod.toggleRuleActive(7, false);
        expect(apiFetch.mock.calls[0][1]).toMatchObject({ method: 'PUT', body: { active: false } });
        expect(Object.keys(apiFetch.mock.calls[0][1].body)).toEqual(['active']);
        expect(document.querySelector('.rule-row').classList.contains('inactive')).toBe(true);
        expect(document.getElementById('rules-active-count').textContent).toBe('0');
    });
});
