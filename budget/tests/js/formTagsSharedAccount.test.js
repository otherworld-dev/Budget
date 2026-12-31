/**
 * The transaction form's tag boxes and accounts someone shared with you.
 *
 * A row there is tagged as the account's owner, who can't see your own tags,
 * so the server refuses them. The form still offered them: a new transaction
 * was saved without the tag and said "Failed to set transaction tags".
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';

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
}));

import TransactionsModule from '../../src/modules/transactions/TransactionsModule.js';
import TagSetsModule from '../../src/modules/tagsets/TagSetsModule.js';

const OWN = { id: 1, name: 'Current' };
const OWN_SAVINGS = { id: 2, name: 'Savings' };
const SHARED = { id: 3, name: 'Household', _shared: true, _canWrite: true };
const MINE = { id: 30, name: 'Mine', color: '#a00' };
const OTHER = { id: 31, name: 'Other', color: '#b00' };
const SHOP = { id: 5, name: 'Shop', tags: [{ id: 21, name: 'Tesco', color: '#0a0' }] };

let stored;

function makeForm() {
    const tagSets = Object.create(TagSetsModule.prototype);
    tagSets.app = { globalTags: [], transactionTags: {} };
    tagSets.loadGlobalTags = vi.fn(async () => { tagSets.globalTags = [MINE, OTHER]; });
    tagSets.loadTagSetsForCategory = vi.fn(async () => [SHOP]);
    tagSets.loadTransactionTags = vi.fn(async (id) => (id ? stored : []));
    tagSets.saveTransactionTags = vi.fn();

    const form = Object.create(TransactionsModule.prototype);
    form.app = {
        accounts: [OWN, OWN_SAVINGS, SHARED],
        renderTransactionTagSelectors: (...args) => tagSets.renderTransactionTagSelectors(...args),
    };
    return { form, tagSets };
}

const set = (id, value) => { document.getElementById(id).value = String(value); };
const boxes = () => [...document.querySelectorAll('#transaction-tags-container input')];
const offered = () => boxes().map(box => parseInt(box.value, 10));
const ticked = () => boxes().filter(box => box.checked).map(box => parseInt(box.value, 10));
const tick = (id) => { boxes().find(box => box.value === String(id)).checked = true; };

beforeEach(() => {
    stored = [];
    const accounts = [OWN, OWN_SAVINGS, SHARED].map(a => `<option value="${a.id}">${a.name}</option>`).join('');
    document.body.innerHTML = `
        <input id="transaction-id" value="">
        <select id="transaction-type"><option value="debit"></option><option value="transfer"></option></select>
        <select id="transaction-account"><option value=""></option>${accounts}</select>
        <select id="transfer-to-account"><option value=""></option>${accounts}</select>
        <select id="transaction-category"><option value=""></option><option value="12"></option></select>
        <div id="transaction-tags-container"></div>`;
    set('transaction-category', 12);
});

describe('the transaction form\'s tags', () => {
    it('leaves your own tags out in an account shared with you', async () => {
        const { form } = makeForm();
        set('transaction-account', SHARED.id);

        await form._renderFormTags();

        expect(offered()).toEqual([21]);
    });

    it('offers them in your own account', async () => {
        const { form } = makeForm();
        set('transaction-account', OWN.id);

        await form._renderFormTags();

        expect(offered()).toEqual([30, 31, 21]);
    });

    it('leaves them out of a transfer into a shared account, as both sides are tagged', async () => {
        const { form } = makeForm();
        set('transaction-account', OWN.id);
        set('transfer-to-account', SHARED.id);

        await form._renderFormTags();
        expect(offered()).toEqual([30, 31, 21]);

        set('transaction-type', 'transfer');
        await form._renderFormTags();
        expect(offered()).toEqual([21]);
    });

    it('keeps what is ticked on a new transaction when it is still offered', async () => {
        const { form } = makeForm();
        set('transaction-account', OWN.id);
        await form._renderFormTags();
        tick(30);
        tick(21);

        set('transaction-account', OWN_SAVINGS.id);
        await form._renderFormTags({ keepTicked: true });
        expect(ticked()).toEqual([30, 21]);

        set('transaction-account', SHARED.id);
        await form._renderFormTags({ keepTicked: true });
        expect(ticked()).toEqual([21]);
    });

    it('starts the next new transaction with nothing ticked', async () => {
        const { form } = makeForm();
        set('transaction-account', OWN.id);
        await form._renderFormTags();
        tick(30);

        // The account is changed before the new form's tags have loaded
        const opened = form._renderFormTags();
        await Promise.all([opened, form._renderFormTags({ keepTicked: true })]);

        expect(ticked()).toEqual([]);
    });

    it('shows the last account\'s tags when an earlier answer comes later', async () => {
        const { form, tagSets } = makeForm();
        let release;
        tagSets.loadTransactionTags.mockImplementationOnce(() => new Promise(resolve => { release = () => resolve([]); }));
        set('transaction-account', OWN.id);
        const slow = form._renderFormTags();
        set('transaction-account', SHARED.id);
        await form._renderFormTags({ keepTicked: true });
        await vi.waitFor(() => release());
        await slow;

        expect(offered()).toEqual([21]);
    });

    it('keeps a tag of yours that is already on a saved row, as saving would strip it', async () => {
        stored = [MINE];
        const { form } = makeForm();
        form._formTransaction = { id: 9, accountId: SHARED.id };
        set('transaction-id', 9);
        set('transaction-account', SHARED.id);

        await form._renderFormTags();

        expect(offered()).toEqual([30, 21]);
        expect(ticked()).toEqual([30]);
    });

    it('goes by the account a saved row is in, as its boxes save at once', async () => {
        const { form } = makeForm();
        form._formTransaction = { id: 9, accountId: SHARED.id };
        set('transaction-id', 9);
        set('transaction-account', OWN.id);

        await form._renderFormTags();

        expect(offered()).toEqual([21]);
    });
});
