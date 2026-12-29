/**
 * The transactions list's saved filters: a named copy of what the Filters
 * panel holds, stored in the user's settings as a JSON list of
 * { name, filters }.
 */

export const SAVED_FILTERS_SETTING = 'transaction_saved_filters';
/** As many as the server stores (SettingController) */
export const MAX_SAVED_FILTERS = 50;
export const MAX_NAME_LENGTH = 100;

const TEXT_FILTERS = [
    'account', 'category', 'type', 'status', 'reconciled',
    'dateFrom', 'dateTo', 'createdAtFrom', 'createdAtTo',
    'amountMin', 'amountMax', 'search',
];

/**
 * Only the filters that are set, in one order, so two sets can be compared.
 *
 * @param {object|null|undefined} filters
 * @returns {object}
 */
export function activeFilters(filters) {
    const active = {};
    for (const key of TEXT_FILTERS) {
        const value = filters?.[key];
        if (value !== undefined && value !== null && value !== '') {
            active[key] = String(value);
        }
    }
    if (Array.isArray(filters?.tagIds) && filters.tagIds.length > 0) {
        active.tagIds = filters.tagIds.map(Number).sort((a, b) => a - b);
    }
    return active;
}

/**
 * @param {string|null|undefined} setting The stored JSON
 * @returns {Array<{name: string, filters: object}>}
 */
export function parseSavedFilters(setting) {
    let saved;
    try {
        saved = JSON.parse(setting || '[]');
    } catch {
        return [];
    }
    if (!Array.isArray(saved)) {
        return [];
    }
    return saved
        .filter(entry => typeof entry?.name === 'string' && entry.name !== '' && entry.filters && typeof entry.filters === 'object')
        .map(entry => ({ name: entry.name, filters: activeFilters(entry.filters) }));
}

const sameName = (a, b) => a.toLowerCase() === b.toLowerCase();

/** The saved filter of this name, whatever its case. */
export function findSavedFilter(saved, name) {
    return saved.find(entry => sameName(entry.name, name)) || null;
}

/** The list with this filter added, or put in place of the one so named. */
export function withSavedFilter(saved, name, filters) {
    return [...withoutSavedFilter(saved, name), { name, filters: activeFilters(filters) }]
        .sort((a, b) => a.name.localeCompare(b.name));
}

export function withoutSavedFilter(saved, name) {
    return saved.filter(entry => !sameName(entry.name, name));
}

/** The name of the saved filter the list is showing now, or ''. */
export function matchingSavedFilter(saved, filters) {
    const wanted = JSON.stringify(activeFilters(filters));
    return saved.find(entry => JSON.stringify(entry.filters) === wanted)?.name || '';
}

/**
 * A saved filter as it can be applied today: subcategories and tags deleted
 * since are left out of it. Null when its account, its category or every one
 * of its tags is gone: without that part it would list far more than it was
 * saved for.
 *
 * @param {object} filters
 * @param {object} known
 * @param {Array<{id: number}>} known.accounts
 * @param {Array<{id: number}>} known.categories
 * @param {Array<{id: number}>} known.tags
 * @returns {object|null}
 */
export function usableFilters(filters, { accounts = [], categories = [], tags = [] }) {
    const has = (list, id) => list.some(item => String(item.id) === String(id));
    const usable = { ...filters };

    if (usable.account && !has(accounts, usable.account)) {
        return null;
    }
    if (usable.category && usable.category !== 'uncategorized') {
        const ids = usable.category.split(',');
        if (!has(categories, ids[0])) {
            return null;
        }
        usable.category = ids.filter(id => has(categories, id)).join(',');
    }
    if (usable.tagIds) {
        usable.tagIds = usable.tagIds.filter(id => has(tags, id));
        if (usable.tagIds.length === 0) {
            return null;
        }
    }
    return usable;
}
