/**
 * Link as Transfer for the selected transactions (#510).
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('@nextcloud/l10n', () => ({
    translate: (_app, text, vars = {}) => String(text).replace(/\{(\w+)\}/g, (_, key) => vars[key]),
    translatePlural: (_app, singular, plural, count) =>
        String(count === 1 ? singular : plural).replace(/%n/g, count),
}));

vi.mock('../../src/utils/notifications.js', () => ({
    showSuccess: vi.fn(),
    showError: vi.fn(),
    showWarning: vi.fn(),
    showInfo: vi.fn(),
}));

import TransactionsModule from '../../src/modules/transactions/TransactionsModule.js';
import { showError, showWarning } from '../../src/utils/notifications.js';

const ACCOUNTS = [
    { id: 1, name: 'Current' },
    { id: 2, name: '<b>Broker</b>' },
    { id: 3, name: 'Old', closed: true },
];

let posted;
let answers;

function makeModule(ids) {
    const mod = Object.create(TransactionsModule.prototype);
    mod.selectedTransactions = new Set(ids);
    mod.allMatchingSelection = { total: ids.length };
    mod.app = { loadTransactions: vi.fn(), accounts: ACCOUNTS, transactions: ids.map(id => ({ id, accountId: 1 })) };
    global.fetch = vi.fn(async (url, init) => {
        posted.push(JSON.parse(init.body));
        const answer = answers.shift() || { linked: 0, created: 0, skipped: [] };
        return answer.error
            ? { ok: false, status: 429, json: async () => answer }
            : { ok: true, json: async () => answer };
    });
    return mod;
}

beforeEach(() => {
    posted = [];
    answers = [];
    vi.clearAllMocks();
    global.OC = { generateUrl: (u) => u, requestToken: 'tok' };
    document.body.innerHTML = `
        <div id="bulk-transfer-modal" style="display: none;">
            <p id="bulk-transfer-description"></p>
            <select id="bulk-transfer-account"></select>
            <select id="bulk-transfer-mode"><option value="create">c</option><option value="match">m</option></select>
            <input id="bulk-transfer-window" type="number" value="3">
            <div id="bulk-transfer-result" hidden></div>
            <button id="bulk-transfer-submit-btn"></button>
            <button id="bulk-transfer-close-btn"></button>
        </div>`;
});

afterEach(() => {
    delete global.OC;
    delete global.fetch;
});

const pick = (id) => { document.getElementById('bulk-transfer-account').value = String(id); };
const result = () => document.getElementById('bulk-transfer-result');

describe('bulk link as transfer', () => {
    it('offers the open accounts other than the one the rows are in, escaped', () => {
        makeModule([10]).showBulkTransferModal();

        const options = [...document.querySelectorAll('#bulk-transfer-account option')];
        expect(options.map(o => o.value)).toEqual(['', '2']);
        expect(options[1].textContent).toBe('<b>Broker</b>');
    });

    it('asks for an account before sending anything', async () => {
        const mod = makeModule([10]);
        mod.showBulkTransferModal();

        await mod.submitBulkTransfer();

        expect(showWarning).toHaveBeenCalled();
        expect(posted).toHaveLength(0);
    });

    it('sends a big selection in parts and adds up the answers', async () => {
        const mod = makeModule(Array.from({ length: 120 }, (_, i) => i + 1));
        mod.showBulkTransferModal();
        pick(2);
        answers = [
            { linked: 42, created: 8, skipped: [] },
            { linked: 0, created: 48, skipped: [{ id: 60, reason: 'Not paid yet' }, { id: 61, reason: 'Not paid yet' }] },
            { linked: 1, created: 18, skipped: [{ id: 101, reason: 'Already in that account' }] },
        ];

        await mod.submitBulkTransfer();

        expect(posted.map(p => p.ids.length)).toEqual([50, 50, 20]);
        expect(posted[0]).toMatchObject({ targetAccountId: 2, createMissing: true, dateWindow: 3 });
        const lines = [...result().querySelectorAll('p')].map(p => p.textContent);
        expect(lines).toEqual(['43 linked to transactions already there', '74 other sides created', '3 skipped']);
        expect([...result().querySelectorAll('li')].map(li => li.textContent))
            .toEqual(['Not paid yet: 2', 'Already in that account: 1']);
        expect(mod.selectedTransactions.size).toBe(0);
        expect(mod.app.loadTransactions).toHaveBeenCalledTimes(1);
    });

    it('only links when told not to create', async () => {
        const mod = makeModule([10]);
        mod.showBulkTransferModal();
        pick(2);
        document.getElementById('bulk-transfer-mode').value = 'match';
        document.getElementById('bulk-transfer-window').value = '0';

        await mod.submitBulkTransfer();

        expect(posted[0]).toMatchObject({ createMissing: false, dateWindow: 0 });
    });

    it('says what was done when a later part fails', async () => {
        const mod = makeModule(Array.from({ length: 60 }, (_, i) => i + 1));
        mod.showBulkTransferModal();
        pick(2);
        answers = [{ linked: 50, created: 0, skipped: [] }, { error: 'Too fast' }];

        await mod.submitBulkTransfer();

        expect(result().textContent).toContain('50 linked');
        expect(result().textContent).toContain('It stopped before the end');
        expect(mod.app.loadTransactions).toHaveBeenCalled();
    });

    it('keeps the selection when nothing was sent through', async () => {
        const mod = makeModule([10]);
        mod.showBulkTransferModal();
        pick(2);
        answers = [{ error: 'No' }];

        await mod.submitBulkTransfer();

        expect(showError).toHaveBeenCalled();
        expect(mod.selectedTransactions.size).toBe(1);
        expect(result().hidden).toBe(true);
    });
});
