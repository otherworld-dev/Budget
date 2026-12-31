/**
 * Tag picker helpers.
 */

import { escapeHtml } from './dom.js';

/**
 * The tags a picker should offer when assigning tags to something (#373).
 *
 * A hidden tag is left out — unless the item being edited already carries
 * it, in which case it must stay visible and selected: the forms save the
 * full set of checked boxes, so a missing box would silently strip the tag
 * on the next edit.
 *
 * @param {Array<{id: number, hidden?: boolean}>} tags
 * @param {number[]} keepIds Tag ids already on the item being edited
 * @returns {Array}
 */
export function offerableTags(tags, keepIds = []) {
    const keep = new Set(keepIds);
    return (tags || []).filter(tag => !tag.hidden || keep.has(tag.id));
}

/**
 * Apply offerableTags() to each tag set, dropping a set that hiding has
 * left with nothing to offer. A set that had no tags to begin with is kept,
 * so the pickers can still say "No tags defined" for it.
 *
 * @param {Array<{tags?: Array}>} tagSets
 * @param {number[]} keepIds
 * @returns {Array}
 */
export function offerableTagSets(tagSets, keepIds = []) {
    return (tagSets || [])
        .map(tagSet => ({ tagSet, offered: offerableTags(tagSet.tags, keepIds) }))
        .filter(({ tagSet, offered }) => offered.length > 0 || (tagSet.tags || []).length === 0)
        .map(({ tagSet, offered }) => ({ ...tagSet, tags: offered }));
}

/**
 * A tag as a small chip.
 *
 * @param {{name: string, color?: string}} tag
 * @param {{part?: boolean, title?: string}} [options] `part` outlines the chip
 *   instead of filling it: the tag is on a part of a split, not on the
 *   transaction
 * @returns {string} HTML
 */
export function tagChipHtml(tag, { part = false, title = tag.name } = {}) {
    const color = escapeHtml(tag.color || '#666');
    const look = part
        ? `border: 1px solid ${color}; color: var(--color-main-text); padding: 1px 5px;`
        : `background-color: ${color}; color: white; padding: 2px 6px;`;
    return `
            <span class="tag-chip"
                  style="display: inline-block; ${look}
                         border-radius: 10px; font-size: 10px; line-height: 14px; margin: 0 2px 2px 0;
                         vertical-align: middle;"
                  title="${escapeHtml(title)}">
                ${escapeHtml(tag.name)}
            </span>
        `;
}

/**
 * A tag as a tickable badge, as the transaction form shows them.
 *
 * @param {{id: number, name: string, color?: string}} tag
 * @param {boolean} checked
 * @returns {string} HTML
 */
export function tagOptionHtml(tag, checked) {
    return `
        <label class="tag-option">
            <input type="checkbox" value="${tag.id}" ${checked ? 'checked' : ''}>
            <span class="tag-badge" style="background-color: ${escapeHtml(tag.color || '#666')}">${escapeHtml(tag.name)}</span>
        </label>
    `;
}

/**
 * The tags on the parts of a split transaction that the transaction doesn't
 * carry itself, each with the names of the categories it is on.
 *
 * @param {object|undefined} tx - Transaction row as the API returns it
 * @param {Array<{id: number}>} wholeTags
 * @param {string} uncategorized - What to call a part without a category
 * @returns {Array<{tag: object, categories: string[]}>}
 */
export function partOnlyTags(tx, wholeTags, uncategorized) {
    const whole = new Set((wholeTags || []).map(tag => tag.id));
    const found = new Map();
    (tx?.splitCategories || []).forEach(part => (part.tags || []).forEach(tag => {
        if (whole.has(tag.id)) return;
        if (!found.has(tag.id)) found.set(tag.id, { tag, categories: [] });
        const name = part.categoryName || uncategorized;
        if (!found.get(tag.id).categories.includes(name)) found.get(tag.id).categories.push(name);
    }));
    return [...found.values()];
}

/**
 * A part of a split in one line of plain text, for a tooltip:
 * "Groceries: £4.50 (Organic, Holiday)".
 *
 * @param {{categoryName?: string|null, tags?: Array<{name: string}>}} part
 * @param {string} amount - Formatted
 * @param {string} uncategorized
 * @returns {string}
 */
export function splitPartText(part, amount, uncategorized) {
    const tags = (part.tags || []).map(tag => tag.name).join(', ');
    return `${part.categoryName || uncategorized}: ${amount}${tags ? ` (${tags})` : ''}`;
}
