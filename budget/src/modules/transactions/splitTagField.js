/**
 * The tags of one part in the split editor (#496, #515).
 *
 * A part takes the tags a whole transaction in its category could take: the
 * global ones and those of its own category's tag sets. The field folds away,
 * with what is picked on its one line, so a long receipt stays readable.
 */

import { translate as t } from '@nextcloud/l10n';
import { escapeHtml } from '../../utils/dom.js';
import { offerableTags, offerableTagSets, tagChipHtml, tagOptionHtml } from '../../utils/tags.js';

export default class SplitTagField {
    /**
     * @param {HTMLElement} row - The split row the field is added to
     * @param {object} options
     * @param {object|null} options.part - The stored part, with its `tags`
     * @param {function(): {categoryId: number|null, shared: boolean}} options.context
     *   The part's category now, and whether its account is someone else's:
     *   your own global tags can't go on their transactions
     * @param {function(): Promise<Array|null>} options.globalTags
     * @param {function(number): Promise<Array|null>} options.tagSets - A
     *   category's tag sets; null when they couldn't be loaded
     */
    constructor(row, { part, context, globalTags, tagSets }) {
        this._context = context;
        this._globalTags = globalTags;
        this._tagSets = tagSets;
        this._selected = new Map((part?.tags || []).map(tag => [tag.id, tag]));
        // Tags are only dropped by a change of category or owner
        const now = context();
        this._categoryId = part ? (part.categoryId ?? null) : now.categoryId;
        this._shared = now.shared;
        this._run = 0;

        this.element = document.createElement('details');
        this.element.className = 'split-tags-field';
        this.element.hidden = true;
        this.element.innerHTML = '<summary></summary><div class="split-tags-options"></div>';
        this.element.addEventListener('change', (e) => this._toggle(e.target));
        row.appendChild(this.element);
        this.refresh();
    }

    /** The ids to save with the part. */
    get tagIds() {
        return [...this._selected.keys()];
    }

    /**
     * Offer the tags of the part's category as it is now, dropping the picked
     * ones that a new category doesn't have.
     *
     * @returns {Promise<void>} Settled once the choices are up to date
     */
    refresh() {
        const { categoryId, shared } = this._context();
        const run = ++this._run;
        this.ready = Promise.all([
            shared ? [] : this._globalTags(),
            categoryId ? this._tagSets(categoryId) : [],
        ]).then(([globalTags, tagSets]) => {
            // The category was changed again meanwhile: that answer counts
            if (run !== this._run) return this.ready;
            this._offer(globalTags, tagSets, categoryId, shared);
        });
        return this.ready;
    }

    _offer(globalTags, tagSets, categoryId, shared) {
        const moved = categoryId !== this._categoryId || shared !== this._shared;
        // A list that failed to load says nothing about what is allowed
        if (moved && globalTags && tagSets) {
            const allowed = new Set([...globalTags, ...tagSets.flatMap(set => set.tags || [])].map(tag => tag.id));
            this.tagIds.filter(id => !allowed.has(id)).forEach(id => this._selected.delete(id));
        }
        this._categoryId = categoryId;
        this._shared = shared;

        const keep = this.tagIds;
        const groups = [
            { name: t('budget', 'Tags'), tags: offerableTags(globalTags, keep) },
            ...offerableTagSets(tagSets, keep),
        ];
        // Picked but in no list, e.g. the account owner's own tag: still
        // shown, so that it can be taken off
        const listed = new Set(groups.flatMap(group => group.tags || []).map(tag => tag.id));
        groups[0].tags = [...groups[0].tags, ...[...this._selected.values()].filter(tag => !listed.has(tag.id))];
        this._offered = new Map(groups.flatMap(group => group.tags || []).map(tag => [tag.id, tag]));

        this.element.hidden = this._offered.size === 0;
        this.element.querySelector('.split-tags-options').innerHTML = groups
            .filter(group => group.tags?.length)
            .map(group => `
                <div class="tag-set-selector" role="group" aria-label="${escapeHtml(group.name)}">
                    <span class="tag-set-label">${escapeHtml(group.name)}</span>
                    <div class="tag-options">${group.tags.map(tag => tagOptionHtml(tag, this._selected.has(tag.id))).join('')}</div>
                </div>
            `).join('');
        this._renderSummary();
    }

    _toggle(box) {
        const tag = this._offered?.get(parseInt(box.value, 10));
        if (!tag) return;
        if (box.checked) {
            this._selected.set(tag.id, tag);
        } else {
            this._selected.delete(tag.id);
        }
        this._renderSummary();
    }

    _renderSummary() {
        const chips = [...this._selected.values()].map(tag => tagChipHtml(tag)).join('');
        this.element.querySelector('summary').innerHTML = `
            <span class="split-tags-label">${t('budget', 'Tags')}</span>
            ${chips || `<span class="split-tags-none">${t('budget', 'None')}</span>`}
        `;
    }
}
