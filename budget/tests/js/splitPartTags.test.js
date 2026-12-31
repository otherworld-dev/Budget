/**
 * Tags on the parts of a split transaction (#496, #515): the picker on each
 * row of the split editor, what is saved with the part, and the parts' tags
 * in the transactions list.
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('@nextcloud/l10n', () => ({
    translate: (_app, text, params = {}) =>
        String(text).replace(/\{(\w+)\}/g, (m, k) => (k in params ? params[k] : m)),
    translatePlural: (_app, singular, plural, count) => (count === 1 ? singular : plural).replace('%n', count),
}));

vi.mock('../../src/utils/notifications.js', () => ({
    showSuccess: vi.fn(), showError: vi.fn(), showWarning: vi.fn(), showInfo: vi.fn(),
}));

const { apiFetch } = vi.hoisted(() => ({ apiFetch: vi.fn() }));
vi.mock('../../src/utils/api.js', async (original) => ({ ...await original(), apiFetch }));

import TransactionsModule from '../../src/modules/transactions/TransactionsModule.js';
import { partOnlyTags, splitPartText, tagChipHtml } from '../../src/utils/tags.js';

const TRIP = { id: 1, name: 'Trip <b>', color: '#111111', hidden: false };
const OLD = { id: 2, name: 'Old', color: '#222222', hidden: true };
const ORGANIC = { id: 10, name: 'Organic', color: '#333333', hidden: false };
const CINEMA = { id: 20, name: 'Cinema', color: '#444444', hidden: false };
const FOOD = 5;
const FUN = 6;

let routes;

function makeModule({ shared = false } = {}) {
    document.body.innerHTML = `
        <form id="transaction-form">
            <input id="transaction-amount" value="60">
            <select id="transaction-type"><option value="debit" selected>debit</option></select>
            <div id="inline-splits-section"><span id="inline-split-remaining"></span><div id="inline-splits-container"></div></div>
        </form>
    `;
    const mod = Object.create(TransactionsModule.prototype);
    mod.app = {
        categories: [{ id: FOOD, name: 'Food' }, { id: FUN, name: 'Fun' }],
        getCategoryOptions: (selected) => [FOOD, FUN, 99]
            .map(id => `<option value="${id}" ${id === selected ? 'selected' : ''}>${id}</option>`).join(''),
    };
    mod._formAccount = () => ({ id: 1, _shared: shared });
    return mod;
}

const rows = () => [...document.querySelectorAll('#inline-splits-container .split-row')];
const offered = (row) => [...row.querySelectorAll('.split-tags-options input')].map(box => [parseInt(box.value, 10), box.checked]);
const summary = (row) => row.querySelector('.split-tags-field summary').textContent.replace(/\s+/g, ' ').trim();
const settle = () => Promise.all(rows().map(row => row.splitTags.ready));

function tick(row, id) {
    const box = row.querySelector(`.split-tags-options input[value="${id}"]`);
    box.checked = !box.checked;
    box.dispatchEvent(new Event('change', { bubbles: true }));
}

async function choose(row, categoryId) {
    const select = row.querySelector('.inline-split-category');
    select.value = categoryId === null ? '' : String(categoryId);
    select.dispatchEvent(new Event('change'));
    await row.splitTags.ready;
}

async function open(mod, parts) {
    routes['/transactions/7/splits'] = parts;
    await mod.loadExistingSplits(7);
    await settle();
}

async function saved(mod) {
    apiFetch.mockClear();
    await mod.saveInlineSplits(7);
    return apiFetch.mock.calls.at(-1)[1].body.splits;
}

beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    routes = {
        '/tags/global': [TRIP, OLD],
        [`categoryId=${FOOD}`]: [{ id: 1, name: 'Kind', tags: [ORGANIC] }],
        [`categoryId=${FUN}`]: [{ id: 2, name: 'Fun set', tags: [CINEMA] }],
    };
    apiFetch.mockReset();
    apiFetch.mockImplementation(async (url) => {
        const hit = Object.keys(routes).find(key => url.endsWith(key));
        if (!hit || routes[hit] instanceof Error) throw routes[hit] || new Error(`no route ${url}`);
        return routes[hit];
    });
});

const PARTS = () => [
    { id: 70, amount: 40, categoryId: FOOD, description: null, tags: [TRIP, ORGANIC] },
    { id: 71, amount: 20, categoryId: FUN, description: null },
];

describe('the tags of a row in the split editor', () => {
    it('offers the global tags and those of the part\'s own category, hidden ones left out', async () => {
        const mod = makeModule();
        await open(mod, PARTS());

        expect(offered(rows()[0])).toEqual([[1, true], [10, true]]);
        expect(offered(rows()[1])).toEqual([[1, false], [20, false]]);
        expect(summary(rows()[0])).toBe('Tags Trip <b> Organic');
        expect(summary(rows()[1])).toBe('Tags None');
        expect(rows()[0].querySelector('.split-tags-field b')).toBeNull();
        expect(apiFetch.mock.calls.filter(([url]) => url.endsWith('/tags/global'))).toHaveLength(1);
    });

    it('saves each part with its id and tags', async () => {
        const mod = makeModule();
        await open(mod, PARTS());
        tick(rows()[0], 1);
        tick(rows()[1], 20);

        expect(await saved(mod)).toEqual([
            { id: 70, amount: 40, categoryId: FOOD, description: null, tagIds: [10] },
            { id: 71, amount: 20, categoryId: FUN, description: null, tagIds: [20] },
        ]);
    });

    it('drops the tags a new category doesn\'t have, also when saved right away', async () => {
        const mod = makeModule();
        await open(mod, PARTS());
        choose(rows()[0], FUN);

        expect((await saved(mod))[0].tagIds).toEqual([1]);
        expect(offered(rows()[0])).toEqual([[1, true], [20, false]]);
    });

    it('goes by the last category when two are picked quickly', async () => {
        const mod = makeModule();
        await open(mod, PARTS());
        let answer;
        routes[`categoryId=99`] = null;
        mod.app.categories.push({ id: 99, name: 'Slow' });
        const quick = apiFetch.getMockImplementation();
        apiFetch.mockImplementation((url) => (url.endsWith('=99') ? new Promise(resolve => { answer = resolve; }) : quick(url)));
        const slow = choose(rows()[0], 99);
        await choose(rows()[0], FUN);
        answer([{ id: 3, name: 'Slow set', tags: [{ id: 30, name: 'Slow' }] }]);
        await slow;

        expect(offered(rows()[0])).toEqual([[1, true], [20, false]]);
    });

    it('keeps a hidden tag and one that is not in your lists, and lets you take them off', async () => {
        const mod = makeModule({ shared: true });
        await open(mod, [{ id: 70, amount: 40, categoryId: FOOD, tags: [OLD, { id: 77, name: 'Owner\'s', color: null }] }, PARTS()[1]]);

        // Someone else's account: none of your own global tags
        expect(offered(rows()[0])).toEqual([[2, true], [77, true], [10, false]]);
        expect(offered(rows()[1])).toEqual([[20, false]]);
        tick(rows()[0], 77);
        expect((await saved(mod))[0].tagIds).toEqual([2]);
    });

    it('keeps the tags when the choices can\'t be loaded', async () => {
        routes['/tags/global'] = new Error('offline');
        const mod = makeModule();
        await open(mod, PARTS());
        await choose(rows()[0], FUN);

        expect((await saved(mod))[0].tagIds).toEqual([1, 10]);
    });

    it('is not shown when there are no tags, and does not ask for a category you can\'t see', async () => {
        routes['/tags/global'] = [];
        const mod = makeModule();
        await open(mod, [{ id: 70, amount: 40, categoryId: 99, tags: [] }, PARTS()[1]]);

        expect(rows()[0].querySelector('.split-tags-field').hidden).toBe(true);
        expect(apiFetch.mock.calls.some(([url]) => url.endsWith('=99'))).toBe(false);
    });
});

describe('the parts\' tags where the parts are shown', () => {
    const tx = {
        id: 7,
        splitCategories: [
            { categoryName: 'Food', amount: 40, tags: [TRIP, ORGANIC] },
            { categoryName: null, amount: 20, tags: [ORGANIC] },
            { categoryName: 'Fun', amount: 1 },
        ],
    };

    it('lists a tag once, with the parts it is on, and not one the transaction carries', () => {
        expect(partOnlyTags(tx, [TRIP], 'Uncategorized')).toEqual([{ tag: ORGANIC, categories: ['Food', 'Uncategorized'] }]);
        expect(partOnlyTags({ id: 8 }, [], '')).toEqual([]);
        expect(partOnlyTags(undefined, undefined, '')).toEqual([]);
    });

    it('names them in the tooltip line', () => {
        expect(splitPartText(tx.splitCategories[0], '£40', '-')).toBe('Food: £40 (Trip <b>, Organic)');
        expect(splitPartText(tx.splitCategories[2], '£1', '-')).toBe('Fun: £1');
    });

    it('escapes a chip', () => {
        const html = tagChipHtml({ name: '<i>x</i>', color: '"><script>' }, { part: true });
        expect(html).not.toContain('<i>');
        expect(html).not.toContain('<script>');
    });
});
