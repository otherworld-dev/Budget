/**
 * Recording a payment with a contact when money is owed both ways (#477,
 * #489): the difference settles everything, or one side is settled alone.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('@nextcloud/l10n', () => ({
    translate: (_app, text, params = {}) =>
        String(text).replace(/\{(\w+)\}/g, (m, k) => (k in params ? params[k] : m)),
    translatePlural: (_app, singular, plural, count) => (count === 1 ? singular : plural),
}));

import SharedExpensesModule from '../../src/modules/shared-expenses/SharedExpensesModule.js';

const item = (id, amount, currency = 'EUR', extra = {}) => ({
    share: { id, amount, currency, isSettled: false },
    transaction: { date: '2026-12-01', description: `Expense ${id}` },
    incoming: false,
    ...extra,
});

let mod;

async function open(shares) {
    global.fetch = vi.fn(async () => ({ ok: true, json: async () => ({ contact: { id: 1, name: 'Simon' }, shares }) }));
    await mod.showSettlementModal(1, 'Simon', 0);
}

const total = () => [...document.getElementById('settlement-total-amount').children].map(el => el.textContent);
const ticked = () => [...document.querySelectorAll('.settlement-share-checkbox:checked')].map(cb => Number(cb.dataset.shareId));

function direction(value) {
    const select = document.getElementById('settlement-direction');
    select.value = value;
    select.dispatchEvent(new Event('change'));
}

beforeEach(() => {
    global.OC = { generateUrl: (u) => u, requestToken: 'tok' };
    document.body.innerHTML = `
        <div id="contact-details-modal"></div>
        <div id="settlement-modal">
            <input type="hidden" id="settlement-contact-id">
            <span id="settlement-contact-name"></span>
            <span id="settlement-balance"></span>
            <div id="settlement-direction-group"><select id="settlement-direction"></select></div>
            <input type="checkbox" id="settlement-select-all">
            <div id="settlement-shares-list"></div>
            <div id="settlement-total-amount"></div>
            <input type="date" id="settlement-date">
            <input type="text" id="settlement-notes">
        </div>
        <div id="contact-settlements-list"></div>`;
    mod = new SharedExpensesModule({ settings: {}, contacts: [] });
});

afterEach(() => {
    delete global.fetch;
    delete global.OC;
});

describe('recording a payment', () => {
    it('nets both ways by default and says who pays', async () => {
        await open([item(1, 60), item(2, -25), item(3, 40)]);
        expect(total()).toEqual(['Simon pays you €75.00']);
        expect(document.getElementById('settlement-direction-group').style.display).toBe('');
    });

    it('covers one side only when asked, and select all keeps to it', async () => {
        await open([item(1, 60), item(2, -25), item(3, 40)]);
        direction('out');
        expect(ticked()).toEqual([2]);
        expect(total()).toEqual(['You pay Simon €25.00']);

        const all = document.getElementById('settlement-select-all');
        all.checked = true;
        all.dispatchEvent(new Event('change'));
        expect(ticked()).toEqual([2]);

        direction('in');
        expect(ticked()).toEqual([1, 3]);
        expect(total()).toEqual(['Simon pays you €100.00']);
    });

    it('needs no choice when everything is owed one way', async () => {
        await open([item(1, -75)]);
        expect(document.getElementById('settlement-direction-group').style.display).toBe('none');
        expect(total()).toEqual(['You pay Simon €75.00']);
    });

    it('keeps currencies apart and says when they cancel out', async () => {
        await open([item(1, 0.1), item(2, 0.2), item(3, -0.3), item(4, -5, 'GBP')]);
        expect(total()).toEqual(['These cancel out, so there is nothing to pay', 'You pay Simon £5.00']);
    });

    it('leaves out what the contact recorded, which is theirs to settle', async () => {
        await open([item(1, 60), item(2, -25, 'EUR', { incoming: true })]);
        expect(ticked()).toEqual([1]);
    });

    it('shows a payment that came to nothing as cancelled out', () => {
        mod.renderContactSettlements([{ date: '2026-12-01', amount: 0, currency: 'EUR' }]);
        expect(document.querySelector('.settlement-amount').textContent.trim()).toBe('Cancelled out, nothing paid');
    });
});

describe('balances in both directions', () => {
    it('colours each currency by its own direction', () => {
        const module = new SharedExpensesModule({ settings: {}, contacts: [] });
        const box = document.createElement('div');
        box.innerHTML = module._balanceLinesHtml([['EUR', 50], ['GBP', -90]]);
        expect(box.querySelector('.owed').textContent).toContain('50');
        expect(box.querySelector('.owing').textContent).toContain('90');
    });
});
