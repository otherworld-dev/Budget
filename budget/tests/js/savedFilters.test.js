/**
 * The transactions list's saved filters: what is stored, which one the list
 * shows, and what happens to one whose category or tag has gone since.
 */

import { describe, it, expect } from 'vitest';
import {
    activeFilters, findSavedFilter, matchingSavedFilter, parseSavedFilters, usableFilters, withSavedFilter, withoutSavedFilter,
} from '../../src/utils/savedFilters.js';

const blank = { account: '', category: '', type: '', search: '', tagIds: [] };

describe('saved filters', () => {
    it('keep only what is set', () => {
        expect(activeFilters(blank)).toEqual({});
        expect(activeFilters({ ...blank, account: 3, tagIds: ['9', 2], report: { month: '2026-01' } }))
            .toEqual({ account: '3', tagIds: [2, 9] });
        expect(activeFilters(null)).toEqual({});
    });

    it('read a setting that is missing or broken as none', () => {
        for (const setting of [undefined, null, '', 'x', '{"a":1}', 'null', '[1,{"name":"a"},{"filters":{}}]']) {
            expect(parseSavedFilters(setting)).toEqual([]);
        }
    });

    it('replace one of the same name, whatever its case, and stay sorted', () => {
        let saved = withSavedFilter([], 'Rent', { search: 'rent' });
        saved = withSavedFilter(saved, 'Food', { category: '4' });
        saved = withSavedFilter(saved, 'RENT', { search: 'flat' });
        expect(saved).toEqual([{ name: 'Food', filters: { category: '4' } }, { name: 'RENT', filters: { search: 'flat' } }]);
        expect(findSavedFilter(saved, 'rent').name).toBe('RENT');
        expect(withoutSavedFilter(saved, 'food')).toHaveLength(1);
    });

    it('know which one the list shows, whatever the order it was set in', () => {
        const saved = withSavedFilter([], 'Both', { type: 'debit', tagIds: [2, 1] });
        expect(matchingSavedFilter(saved, { ...blank, tagIds: [1, 2], type: 'debit' })).toBe('Both');
        expect(matchingSavedFilter(saved, blank)).toBe('');
    });

    it('are not used without the account, category or tags they were for', () => {
        const known = { accounts: [{ id: 3 }], categories: [{ id: 7 }, { id: 8 }], tags: [{ id: 5 }] };
        expect(usableFilters({ account: '4' }, known)).toBeNull();
        expect(usableFilters({ category: '9' }, known)).toBeNull();
        expect(usableFilters({ category: '9,7' }, known)).toBeNull();
        expect(usableFilters({ tagIds: [6] }, known)).toBeNull();
        expect(usableFilters({ account: '3', category: '7,8,9', tagIds: [5, 6], search: 'x' }, known))
            .toEqual({ account: '3', category: '7,8', tagIds: [5], search: 'x' });
        expect(usableFilters({ category: 'uncategorized' }, known)).toEqual({ category: 'uncategorized' });
    });
});
