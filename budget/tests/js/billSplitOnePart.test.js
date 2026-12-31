/**
 * A bill split over categories needs two parts. With only one filled in, the
 * bill was saved with no split and said to be created.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('@nextcloud/l10n', () => ({
    translate: (_app, text, params = {}) =>
        String(text).replace(/\{(\w+)\}/g, (m, k) => (k in params ? params[k] : m)),
    translatePlural: (_app, singular, plural, count) => (count === 1 ? singular : plural),
}));

vi.mock('../../src/utils/notifications.js', () => ({
    showSuccess: vi.fn(),
    showError: vi.fn(),
    showWarning: vi.fn(),
    showInfo: vi.fn(),
    showUndoNotification: vi.fn(),
}));

import BillsModule from '../../src/modules/bills/BillsModule.js';
import { showWarning } from '../../src/utils/notifications.js';

const field = (id, value = '') => `<input id="${id}" value="${value}">`;
const part = (amount) => `<div class="bill-split-row"><input class="bill-split-amount" value="${amount}">
    <input class="bill-split-category" value="4"><input class="bill-split-description"></div>`;

const saveWith = async (parts, ticked = true) => {
    document.body.innerHTML = field('bill-id') + field('bill-name', 'Rent') + field('bill-description') + field('bill-amount', '50')
        + field('bill-frequency', 'monthly') + field('bill-due-day', '1') + field('bill-due-month') + field('bill-category', '9')
        + field('bill-account') + field('bill-auto-pattern') + field('bill-notes') + field('bill-reminder-days')
        + field('bill-start-date') + field('bill-end-date') + field('bill-remaining-payments')
        + `<input type="checkbox" id="bill-split-enabled" ${ticked ? 'checked' : ''}>` + parts.map(part).join('');
    const mod = Object.create(BillsModule.prototype);
    mod.app = { settings: {} };
    mod.getSelectedBillTagIds = () => [];
    mod.hideBillModal = vi.fn();
    mod.loadBillsView = vi.fn(async () => {});
    await mod._saveBill();
    return global.fetch.mock.calls.map(([, init]) => JSON.parse(init.body))[0] ?? null;
};

beforeEach(() => {
    global.OC = { generateUrl: (u) => u, requestToken: 'tok' };
    global.fetch = vi.fn(async () => ({ ok: true, status: 200, headers: { get: () => null }, json: async () => ({}) }));
});

afterEach(() => {
    document.body.innerHTML = '';
    delete global.OC;
    delete global.fetch;
    vi.clearAllMocks();
});

describe('saving a split bill', () => {
    it.each([[[]], [['30']], [['30', '']]])('is refused with the parts %j', async (parts) => {
        expect(await saveWith(parts)).toBe(null);
        expect(showWarning).toHaveBeenCalledWith('A split needs at least two parts with an amount.');
    });

    it('takes two parts, which replace the category', async () => {
        const sent = await saveWith(['30', '20']);
        expect(sent.splitTemplate.map(s => s.amount)).toEqual([30, 20]);
        expect(sent.categoryId).toBe(null);
    });

    it('leaves parts alone while the box is not ticked', async () => {
        const sent = await saveWith(['30'], false);
        expect([sent.splitTemplate, sent.categoryId]).toEqual([null, 9]);
    });
});
