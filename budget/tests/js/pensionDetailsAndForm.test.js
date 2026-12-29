/**
 * The pension details panel left Current Balance, Monthly Contribution,
 * Expected Return and Retirement Age at "--" for every pension, and the
 * retirement age of a defined benefit pension was read from the other
 * type's box, so it could not be set.
 */

import { readFileSync } from 'node:fs';
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('@nextcloud/l10n', () => ({
    translate: (_app, text) => text,
    translatePlural: (_app, singular) => singular,
}));

vi.mock('../../src/utils/notifications.js', () => ({
    showSuccess: vi.fn(), showError: vi.fn(), showUndoNotification: vi.fn(),
}));

vi.mock('../../src/utils/chart.js', () => ({ default: vi.fn() }));

const { apiFetch } = vi.hoisted(() => ({ apiFetch: vi.fn(async () => ({})) }));
vi.mock('../../src/utils/api.js', async (original) => ({ ...await original(), apiFetch }));

import PensionsModule from '../../src/modules/pensions/PensionsModule.js';
import { rateToPercent } from '../../src/utils/money.js';

const template = readFileSync('templates/index.php', 'utf8');
const POT = { id: 1, name: 'Work', type: 'workplace', currency: 'GBP', isDefinedContribution: true, currentBalance: 0, monthlyContribution: 500, expectedReturnRate: 0.07, retirementAge: 67, annualIncome: null, transferValue: null };
const SALARY = { ...POT, id: 2, type: 'defined_benefit', isDefinedContribution: false, currentBalance: null, monthlyContribution: null, expectedReturnRate: null, retirementAge: 60, annualIncome: 9000 };

function makeModule() {
    const mod = Object.create(PensionsModule.prototype);
    mod.app = { settings: {}, accounts: [], charts: {}, pensions: [POT, SALARY] };
    for (const name of ['loadPensionBalanceChart', 'loadPensionProjectionChart', 'loadPensionActivity', 'loadPensionRecurring', 'loadPensions']) mod[name] = vi.fn(async () => {});
    mod.renderPensions = vi.fn();
    return mod;
}

beforeEach(() => {
    apiFetch.mockClear();
    const form = template.slice(template.indexOf('<form id="pension-form"'));
    document.body.innerHTML = ['panel', 'name', 'type', 'provider', 'value', 'balance', 'contribution', 'return', 'age'].map(id => `<span id="pension-detail-${id}">--</span>`).join('')
        + `<div id="pension-modal"><h3 id="pension-modal-title"></h3>${form.slice(0, form.indexOf('</form>') + 7).replace(/<\?php[\s\S]*?\?>/g, '')}</div>`;
    document.getElementById('pension-currency').innerHTML = '<option>GBP</option>';
});

const detail = id => document.getElementById(`pension-detail-${id}`).textContent;

describe('the details panel', () => {
    it('shows the figures of a pension with a pot', async () => {
        await makeModule().showPensionDetails(1);
        expect(detail('balance')).toContain('0.00');
        expect(detail('contribution')).toContain('500.00');
        expect([detail('return'), detail('age')]).toEqual(['7%', '67']);
    });

    it('has only a retirement age for one without', async () => {
        await makeModule().showPensionDetails(2);
        expect(['balance', 'contribution', 'return', 'age'].map(detail)).toEqual(['--', '--', '--', '60']);
    });
});

describe('the form', () => {
    it('saves the retirement age of the type it shows', async () => {
        const mod = makeModule();
        mod.showPensionModal(2);
        document.getElementById('pension-db-retirement-age').value = '62';
        await mod.savePension();
        expect(apiFetch.mock.calls[0][1].body).toMatchObject({ annualIncome: 9000, retirementAge: 62 });
    });

    it('shows a rate as it was typed and sends an emptied box as null', async () => {
        const mod = makeModule();
        mod.showPensionModal(1);
        expect(document.getElementById('pension-return').value).toBe('7');
        expect(document.getElementById('pension-balance').value).toBe('0');
        document.getElementById('pension-monthly').value = '';
        await mod.savePension();
        expect(apiFetch.mock.calls[0][1].body).toMatchObject({ currentBalance: 0, monthlyContribution: null, expectedReturnRate: 0.07, retirementAge: 67 });
    });
});

describe('rateToPercent', () => {
    it('has no floating-point dust', () => {
        expect([0.07, -0.07, 0.055, 0, '0.2875'].map(rateToPercent)).toEqual([7, -7, 5.5, 0, 28.75]);
    });
});
