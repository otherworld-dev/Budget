/**
 * Import Module - Bank statement import with CSV/OFX/QIF support
 */
import * as formatters from '../../utils/formatters.js';
import * as dom from '../../utils/dom.js';
import { showSuccess, showError, showWarning, showInfo } from '../../utils/notifications.js';
import { once } from '../../utils/submitGuard.js';
import { confirmDialog, promptDialog } from '../../utils/dialogs.js';
import { translate as t, translatePlural as n } from '@nextcloud/l10n';
import { groupImportErrors } from '../../utils/helpers.js';
import { apiFetch, ApiError } from '../../utils/api.js';
import { importTargetAccounts, accountCurrency } from '../../utils/accounts.js';
import MultiSelect from '../../utils/multiselect.js';
import ReviewQueue from './ReviewQueue.js';

/**
 * The free-text targets. Each can be fed from several source columns at once
 * (the server joins them with ", " in file order — #355), so these four are
 * checklists (MultiSelect) where every other target is a plain <select>.
 *
 * They are also exactly the mapping targets OFX/QIF/camt can resolve (#338):
 * those formats take date, amount and type from the file's own structure and
 * have no per-row account, currency or dual-amount columns, so the other
 * selects are hidden for them rather than left on screen implying an effect
 * they cannot have. A format missing from MAPPABLE_FIELDS maps everything,
 * which is what CSV wants.
 */
const TEXT_FIELDS = ['description', 'notes', 'vendor', 'reference'];

const MAPPABLE_FIELDS = {
    ofx: TEXT_FIELDS,
    qif: TEXT_FIELDS,
    camt: TEXT_FIELDS
};

/**
 * Port of (removed) `ParserFactory::sanitizeHeaders()` — same untranslated
 * "Column N" / "Column N (2)" fallback for blank or duplicate header cells.
 * @param {string[]} rawHeaders
 * @returns {string[]}
 */
function sanitizeHeaders(rawHeaders) {
    const headers = [];
    const seen = new Set();

    rawHeaders.forEach((rawHeader, i) => {
        let candidate = String(rawHeader ?? '').trim();

        if (candidate === '' || seen.has(candidate)) {
            const base = t('budget', 'Column: {number}', { number: i + 1 });
            candidate = base;
            let n = 2;
            while (seen.has(candidate)) {
                candidate = `${base} (${n})`;
                n++;
            }
        }

        seen.add(candidate);
        headers.push(candidate);
    });

    return headers;
}

/**
 * Mapping target -> the select that holds it. One list, so the mapping the UI
 * reads (getCurrentMapping) and the one it writes back from a saved template
 * cannot drift apart.
 */
const MAPPING_SELECT_IDS = {
    date: 'map-date',
    amount: 'map-amount',
    incomeColumn: 'map-income',
    expenseColumn: 'map-expense',
    description: 'map-description',
    notes: 'map-notes',
    type: 'map-type',
    vendor: 'map-vendor',
    reference: 'map-reference',
    category: 'map-category',
    account: 'map-account',
    currency: 'map-currency'
};

/** Select id -> mapping target, the inverse of MAPPING_SELECT_IDS. */
const SELECT_ID_TO_FIELD = Object.fromEntries(
    Object.entries(MAPPING_SELECT_IDS).map(([field, id]) => [id, field])
);

/**
 * What each app-export preset does with the file, shown under the Import
 * Format picker. The server's preset descriptions are English-only; these
 * go through t(). A function, not a constant, so the strings are looked up
 * after the translations have loaded.
 *
 * @param {string} presetId
 * @returns {string|null}
 */
export function appPresetNote(presetId) {
    const notes = {
        toshl: () => t('budget', 'Reads a Toshl Finance export: each account in the file is matched by name or created, categories and tags are created as needed, and transfer rows are skipped.'),
        'firefly-iii': () => t('budget', 'Reads a Firefly III export: each account in the file is matched by name or created in its own currency, categories and tags are created as needed, and each transfer is imported into both accounts and linked.'),
        ynab: () => t('budget', 'Reads a YNAB register export: each account is matched by name or created, category groups become parent categories, and transfers are linked. Income assigned to "Ready to Assign" is left uncategorized.'),
        'actual-budget': () => t('budget', 'Reads an Actual Budget export: each account is matched by name or created, category groups become parent categories, split transactions are imported as their parts, and transfers are linked.'),
        mint: () => t('budget', 'Reads a Mint transactions.csv: each account is matched by name or created, categories are created as needed, labels become tags, and transfers and card payments are linked.'),
        'monarch-money': () => t('budget', 'Reads a Monarch Money download: each account is matched by name or created, categories are created as needed, and transfers and card payments are linked.'),
    };
    return notes[presetId] ? notes[presetId]() : null;
}

export default class ImportModule {
    constructor(app) {
        this.app = app;

        // Import wizard state
        this.currentImportStep = 1;
        this.currentImportData = null;
        this.processedTransactions = null;
        this.sourceAccounts = [];
        this.importFormat = null;
        this.currentDelimiter = ',';
        this.importHistory = [];
        this.availableAccounts = [];
        this.handleDelimiterChange = null;
        this.handleSkipFirstRowChange = null;
        this.latestPreviewRequestId = null;

        // Preset state
        this.presets = [];
        this.selectedPreset = null;
        this.previewTotalValid = 0;
        // App picked under "Switching from another app?" before uploading;
        // its preset is selected as soon as the file arrives
        this.pendingPreset = null;

        // User-saved import template state
        this.userTemplates = [];
        this.selectedTemplate = null;

        // Multiselect component instances
        this.multiSelects = {};

        // Statements an import folder is holding for review (#425)
        this.reviewQueue = new ReviewQueue({
            getAccounts: () => this.accounts,
            openInWizard: (upload) => this.openReviewedFile(upload),
        });
    }

    // ============================================
    // State Proxies
    // ============================================

    get data() { return this.app.data; }
    set data(value) { this.app.data = value; }

    get accounts() { return this.app.accounts; }
    get categories() { return this.app.categories; }
    get settings() { return this.app.settings; }

    // ============================================
    // Helper Method Proxies
    // ============================================

    formatCurrency(amount, currency = null) {
        return formatters.formatCurrency(amount, currency, this.settings);
    }

    formatDate(date) {
        return formatters.formatDate(date, this.settings);
    }

    getPrimaryCurrency() {
        return this.app.getPrimaryCurrency();
    }

    loadTransactions() {
        return this.app.loadTransactions();
    }

    getCategoryLabel(transaction) {
        if (transaction.categoryId && this.categories) {
            const cat = this.categories.find(c => c.id === transaction.categoryId);
            if (cat) return cat.name;
        }
        // A column mapped to Category names the category for any row a rule
        // has not already categorized, and the import finds or creates it. The
        // Auto-categorized counter counts these rows, so the table has to show
        // them too, or it reads "3" above a table showing one (#388).
        if (!transaction.categoryId && transaction._categoryName) {
            return transaction._categoryName;
        }
        // Only a rule that did set a category names itself here, when that
        // category isn't loaded. A rule that only rewrote the description
        // leaves the row uncategorized, and it is stored that way (#399).
        if (transaction.categoryId && transaction.appliedRule?.name) {
            return t('budget', 'Rule: {name}', { name: transaction.appliedRule.name });
        }
        return t('budget', 'Uncategorized');
    }

    /**
     * Whether the import files a row under a category, by the same test as
     * the server's Auto-categorized counter: a rule's category or a column
     * mapped to Category.
     */
    previewRowCategorized(transaction) {
        return !!(transaction.categoryId || transaction._categoryName);
    }

    /**
     * The toast after an import. Each count gets its own plural, since
     * languages agree "skipped" with its number too.
     */
    importResultMessage(result) {
        const imported = Number(result?.imported) || 0;
        const skipped = Number(result?.skipped) || 0;
        if (skipped <= 0) {
            return n('budget', 'Successfully imported %n transaction', 'Successfully imported %n transactions', imported);
        }
        // TRANSLATORS: {skipped} is "%n skipped", translated on its own
        return n('budget', 'Successfully imported %n transaction ({skipped})', 'Successfully imported %n transactions ({skipped})', imported, {
            skipped: n('budget', '%n skipped', '%n skipped', skipped),
        });
    }

    // ============================================
    // Import Module Methods
    // ============================================

    /**
     * Open a file an import folder was holding for review (#425): the wizard
     * starts as for an upload, with the folder's template chosen. The
     * `review` block stays on currentImportData so the account can be
     * preselected and the file moved once it is imported.
     */
    async openReviewedFile(upload) {
        // Nothing of the file before it may reach this one. The account
        // select is cleared as well: no reset touches it, and whatever was
        // left chosen there would win over the folder's own account
        this.resetImportWizard();
        const account = document.getElementById('import-account');
        if (account) account.value = '';

        await this.showImportMapping(upload);

        const templateId = upload?.review?.templateId;
        const select = document.getElementById('import-preset');
        const value = `template:${templateId}`;
        // Only when the template is still there; otherwise the wizard is
        // left unmapped, as for any upload
        if (upload?.format === 'csv' && templateId && select && [...select.options].some(o => o.value === value)) {
            select.value = value;
            await this.onImportFormatChange(value);
        }
    }

    /**
     * Move a reviewed file out of its Review folder once it has been
     * imported. When not one row went in and the server said why, it stays
     * waiting: filed under Imported it would look dealt with.
     */
    async finishReviewedFile(review, result) {
        if (!review?.fileId) return;
        if (!(result?.imported > 0) && result?.errors?.length > 0) {
            await this.reviewQueue.load();
            return;
        }
        await this.reviewQueue.finish(review.fileId, 'imported');
    }

    async handleImportFile(file) {
        const formData = new FormData();
        formData.append('file', file);

        try {
            const result = await apiFetch('/apps/budget/api/import/upload', {
                method: 'POST',
                body: formData,
                errorMessage: t('budget', 'Upload failed'),
            });
            this.currentImportData = result;
            this.showImportMapping(result);
        } catch (error) {
            console.error('Failed to upload file:', error);
            // The server's own message, such as why a spreadsheet could not be read (#424)
            showError(error instanceof ApiError ? error.message : t('budget', 'Failed to upload file'));
        }
    }

    async loadPresets() {
        try {
            const data = await apiFetch('/apps/budget/api/import/templates').catch(() => null);
            if (data) {
                this.presets = Object.values(data).filter(t => t.isPreset);
            }
        } catch (error) {
            console.error('Failed to load presets:', error);
        }
    }

    async loadUserTemplates() {
        try {
            const templates = await apiFetch('/apps/budget/api/import-templates').catch(() => null);
            if (templates) {
                this.userTemplates = templates;
            }
        } catch (error) {
            console.error('Failed to load import templates:', error);
        }
    }

    showPresetSelector() {
        const step2 = document.getElementById('import-step-2');
        if (!step2) return;

        let presetGroup = document.getElementById('import-preset-group');
        if (presetGroup) presetGroup.style.display = '';
        if (!presetGroup) {
            presetGroup = document.createElement('div');
            presetGroup.className = 'form-group';
            presetGroup.id = 'import-preset-group';
            // Insert at the top of step 2
            step2.insertBefore(presetGroup, step2.firstChild);
            presetGroup.addEventListener('change', async (e) => {
                if (e.target.id === 'import-preset') await this.onImportFormatChange(e.target.value);
            });
            presetGroup.addEventListener('click', (e) => {
                if (e.target.closest('#save-template-btn')) this.openSaveTemplateModal();
                if (e.target.closest('#manage-templates-btn')) this.openManageTemplatesModal();
            });
        }

        this.renderPresetSelector();
    }

    renderPresetSelector() {
        const presetGroup = document.getElementById('import-preset-group');
        if (!presetGroup) return;

        // Preserve the current selection across re-renders
        const current = document.getElementById('import-preset')?.value
            ?? (this.selectedTemplate ? `template:${this.selectedTemplate}` : (this.selectedPreset ? `preset:${this.selectedPreset}` : ''));

        const presetOptions = this.presets
            .map(p => `<option value="preset:${dom.escapeHtml(String(p.id))}">${dom.escapeHtml(p.name)}</option>`)
            .join('');
        // Only CSV-format templates apply to the column-mapping step.
        const csvTemplates = this.userTemplates.filter(tpl => (tpl.format || 'csv') === 'csv');
        const templateOptions = csvTemplates
            .map(tpl => `<option value="template:${tpl.id}">${dom.escapeHtml(tpl.name)}</option>`)
            .join('');

        presetGroup.innerHTML = `
            <label for="import-preset">${t('budget', 'Import Format')}</label>
            <select id="import-preset">
                <option value="">${t('budget', 'Custom CSV (manual mapping)')}</option>
                ${csvTemplates.length ? `<optgroup label="${t('budget', 'My Templates')}">${templateOptions}</optgroup>` : ''}
                ${this.presets.length ? `<optgroup label="${t('budget', 'Other apps')}">${presetOptions}</optgroup>` : ''}
            </select>
            <div class="import-template-actions">
                <button type="button" class="button" id="save-template-btn">${t('budget', 'Save mapping as template…')}</button>
                <button type="button" class="button" id="manage-templates-btn">${t('budget', 'Manage templates')}</button>
            </div>
            <p class="preset-description" id="preset-description" style="display:none;"></p>
            <p class="preset-detected" id="preset-detected" hidden></p>
        `;

        const select = document.getElementById('import-preset');
        if (select) select.value = current;
    }

    /**
     * Handle a change of the "Import Format" dropdown. Values are prefixed:
     * "preset:<id>" for built-in bank presets, "template:<id>" for user templates.
     */
    async onImportFormatChange(value) {
        this.selectedPreset = null;
        this.selectedTemplate = null;

        // "Detected as ..." only describes the automatic choice
        const detected = document.getElementById('preset-detected');
        if (detected) detected.hidden = true;

        const desc = document.getElementById('preset-description');
        const mappingContainer = document.querySelector('#import-step-2 .mapping-container');
        const mappingOptions = document.querySelector('#import-step-2 .mapping-options');
        const setManualMappingVisible = (visible) => {
            if (mappingContainer) mappingContainer.style.display = visible ? '' : 'none';
            if (mappingOptions) mappingOptions.style.display = visible ? '' : 'none';
        };

        if (value.startsWith('preset:')) {
            // Built-in preset: server applies a fixed mapping, hide manual controls.
            this.selectedPreset = value.slice('preset:'.length);
            const preset = this.presets.find(p => String(p.id) === this.selectedPreset);
            if (preset && desc) {
                const note = appPresetNote(this.selectedPreset) || preset.description || '';
                desc.textContent = note;
                desc.style.display = note ? 'block' : 'none';
            }
            setManualMappingVisible(false);
        } else if (value.startsWith('template:')) {
            // User template: prefill the manual controls so they can be reviewed/tweaked.
            this.selectedTemplate = parseInt(value.slice('template:'.length), 10);
            const template = this.userTemplates.find(tpl => tpl.id === this.selectedTemplate);
            if (template) {
                await this.applyTemplateToForm(template);
                if (desc) {
                    desc.textContent = t('budget', 'Using saved template. Adjust any column to switch back to a custom mapping.');
                    desc.style.display = 'block';
                }
            }
            setManualMappingVisible(true);
        } else {
            if (desc) desc.style.display = 'none';
            setManualMappingVisible(true);
        }

        const nextBtn = document.getElementById('next-step-btn');
        if (nextBtn) nextBtn.disabled = !this.canProceedToNextStep();
    }

    /**
     * Populate the manual mapping controls from a saved template.
     * Setting values programmatically does not fire change events, so the
     * template stays "selected" until the user edits a control.
     */
    async applyTemplateToForm(template) {
        const mapping = template.mapping || {};

        const skipFirstRow = document.getElementById('skip-first-row');
        const skipFirstRowValue = mapping.skipFirstRow ?? true;
        if (skipFirstRow) skipFirstRow.checked = !!skipFirstRowValue;
        const applyRules = document.getElementById('apply-rules');
        if (applyRules && mapping.applyRules !== undefined) applyRules.checked = !!mapping.applyRules;

        const delimiterSelect = document.getElementById('csv-delimiter');
        // Templates saved from the old Tab option hold a literal "\t" (#383)
        const delimiter = template.delimiter === '\\t' ? '\t' : template.delimiter;
        if (delimiterSelect && delimiter) delimiterSelect.value = delimiter;
        // Only a template that stored an encoding overrides the picker. Older
        // templates have none, and resetting to automatic would undo an
        // encoding picked by hand to fix this file's preview (#384).
        const encodingSelect = document.getElementById('import-encoding');
        if (encodingSelect && template.encoding) encodingSelect.value = template.encoding;

        this.applyTemplateOptions(template);

        if (this.importFormat === 'csv' && this.currentImportData?.fileId) {
            // A failed refresh has already said so; the mapping still goes
            // onto the columns that are on screen rather than being dropped.
            await this.reloadDataPreview({
                delimiter: delimiterSelect?.value,
                skipFirstRow: skipFirstRowValue,
            }).catch(() => null);
        }

        this.applyColumnMappingToForm(mapping, Object.keys(MAPPING_SELECT_IDS));

        this.highlightMappedColumns(this.getCurrentMapping());
        this.validateMappingStep();
    }

    /**
     * Write a saved column mapping into the step-2 selects.
     *
     * `fields` is the set the mapping is authoritative for — anything in it the
     * mapping does not carry is blanked, so a template can never leave a column
     * from an earlier file selected. An empty mapping is left alone entirely:
     * OFX/QIF templates saved before mappings were stored for them have none,
     * and blanking would wipe the format defaults instead (#340).
     *
     * @param {object} mapping Stored mapping (target -> column name)
     * @param {string[]} fields Mapping targets this call owns
     */
    /**
     * Build the checklist widgets for the text targets, once. Keyed by mapping
     * target; the widget replaces the <select> in the container of that id.
     */
    initMultiSelects() {
        TEXT_FIELDS.forEach(field => {
            const el = document.getElementById(MAPPING_SELECT_IDS[field]);
            if (el && !this.multiSelects[field]) {
                this.multiSelects[field] = new MultiSelect(el, {
                    labelledBy: `${el.id}-label`,
                    onChange: () => this.updatePreviewMapping()
                });
            }
        });
    }

    resetImportMultiSelects() {
        Object.values(this.multiSelects).forEach(multiSelect => multiSelect.setValue([]));
    }

    /**
     * Read a mapping control: the checklist's selection (null when empty,
     * string[] otherwise) for a text target, the <select>'s value for the rest.
     */
    getSelectValue(el) {
        if (!el) return null;
        const multiSelect = this.multiSelects[SELECT_ID_TO_FIELD[el.id]];
        if (multiSelect) {
            const vals = multiSelect.getValue();
            return vals.length > 0 ? vals : null;
        }
        return el.value || null;
    }

    /** Counterpart of getSelectValue: accepts a column name or a list of them. */
    setSelectValue(el, val) {
        if (!el) return;
        const multiSelect = this.multiSelects[SELECT_ID_TO_FIELD[el.id]];
        if (multiSelect) {
            multiSelect.setValue(val);
        } else {
            el.value = val ?? '';
        }
    }

    applyColumnMappingToForm(mapping, fields) {
        if (!mapping || !Object.keys(mapping).length) return;
        const isCsv = this.importFormat === 'csv';

        fields.forEach(field => {
            const el = document.getElementById(MAPPING_SELECT_IDS[field]);
            if (!el) return;
            let value = mapping[field];
            if (isCsv && value !== undefined && value !== null && value !== '') {
                value = Array.isArray(value)
                    ? value.map(v => this.resolveTemplateColumn(v)).filter(v => v !== null)
                    : this.resolveTemplateColumn(value);
            }
            this.setSelectValue(el, value);
        });
    }

    /**
     * Resolve one stored template value back to the live column index this
     * format's selects use: a string is tried as a verbatim header match
     * first, falling back to reading a `Column N` shaped string as index N-1.
     * And a bare number resolves to a 0-indexed column number.
     */
    resolveTemplateColumn(value) {
        if (typeof value === 'number') return String(value);
        if (typeof value !== 'string' || value === '') return null;

        const labels = this.columnLabels || [];
        const index = labels.indexOf(value);
        if (index !== -1) return String(index);

        const legacyMatch = value.match(/^Column (\d+)$/);
        if (legacyMatch) return String(Number(legacyMatch[1]) - 1);

        return null;
    }

    /**
     * Convert the live, always-index CSV mapping into what a template should
     * actually store: the real header name when it exists. Otherwise there is
     * no real header to store — so store the index.
     */
    toTemplateMapping(mapping) {
        if (this.importFormat !== 'csv') return mapping;

        const rawColumns = this.rawColumns || [];
        const labels = this.columnLabels || [];
        const hasHeaderRow = !!mapping.skipFirstRow;

        const columnValue = (value) => {
            const index = Number(value);
            const hasRealHeader = hasHeaderRow && (rawColumns[index] ?? '').trim() !== '';
            return hasRealHeader ? labels[index] : index;
        };

        const result = {};
        Object.entries(mapping).forEach(([field, value]) => {
            if (value === null || value === undefined || value === '' || typeof value === 'boolean') {
                result[field] = value;
            } else if (Array.isArray(value)) {
                result[field] = value.map(columnValue);
            } else {
                result[field] = columnValue(value);
            }
        });
        return result;
    }

    /**
     * Apply a template's cross-format options to the shared controls.
     * The user can still re-toggle them before importing (their value wins).
     */
    applyTemplateOptions(template) {
        const importDuplicates = document.getElementById('import-duplicates');
        if (importDuplicates && typeof template.skipDuplicates === 'boolean') {
            // The control is "import duplicates" — the inverse of "skip duplicates".
            importDuplicates.checked = !template.skipDuplicates;
        }
        const applyRules = document.getElementById('apply-rules');
        if (applyRules && typeof template.applyRules === 'boolean') {
            applyRules.checked = template.applyRules;
        }
    }

    // ============================================
    // Import Template Management (save / manage modals)
    // ============================================

    closeTemplateModal(id) {
        const modal = document.getElementById(id);
        if (modal) modal.style.display = 'none';
    }

    openSaveTemplateModal() {
        const format = this.importFormat || 'csv';
        if (format === 'csv') {
            if (!this.validateMappingStep()) {
                showWarning(t('budget', 'Map the required columns before saving a template'));
                return;
            }
        } else if (!this.hasAnyAccountMapping()) {
            showWarning(t('budget', 'Map at least one account before saving a template'));
            return;
        }
        const modal = document.getElementById('import-save-template-modal');
        if (!modal) return;
        const nameInput = document.getElementById('import-template-name');
        if (nameInput) nameInput.value = '';
        modal.style.display = 'flex';
        nameInput?.focus();
    }

    /** One at a time: a double click created two (see utils/submitGuard.js) */
    saveCurrentTemplate() {
        return once('import-template-save', document.querySelector('#import-save-template-form [type="submit"]'), () => this._saveCurrentTemplate());
    }

    async _saveCurrentTemplate() {
        const nameInput = document.getElementById('import-template-name');
        const name = (nameInput?.value || '').trim();
        if (!name) {
            showWarning(t('budget', 'Please enter a template name'));
            return;
        }

        const format = this.importFormat || 'csv';
        const skipDuplicates = !(document.getElementById('import-duplicates')?.checked ?? false);
        const requestBody = { name, format, skipDuplicates };

        if (format === 'csv') {
            const mapping = this.toTemplateMapping(this.getCurrentMapping());
            requestBody.mapping = mapping;
            requestBody.delimiter = document.getElementById('csv-delimiter')?.value || ',';
            requestBody.encoding = document.getElementById('import-encoding')?.value || null;
            requestBody.skipFirstRow = !!mapping.skipFirstRow;
            requestBody.applyRules = !!mapping.applyRules;
            const accountId = parseInt(document.getElementById('import-account')?.value, 10);
            if (accountId) requestBody.accountId = accountId;
        } else {
            // OFX/QIF: the reusable payload is the source->destination account routing.
            requestBody.accountMapping = this.getAccountMapping();
            // Since #338 these formats have their own text-target mapping, so
            // carry it along or a non-default Notes/Vendor choice is lost on
            // every later import. The server keeps only the four fields these
            // formats can resolve (#340).
            requestBody.mapping = this.getCurrentMapping();
            requestBody.applyRules = this.applyRulesChosen();
        }

        try {
            const data = await apiFetch('/apps/budget/api/import-templates', {
                method: 'POST',
                body: requestBody,
                errorMessage: t('budget', 'Failed to save import template'),
            });
            showSuccess(t('budget', 'Import template saved'));
            this.closeTemplateModal('import-save-template-modal');
            await this.loadUserTemplates();
            // Select the newly saved template in whichever selector is active.
            this.selectedTemplate = data.id;
            this.selectedPreset = null;
            if (format === 'csv') {
                this.renderPresetSelector();
                const select = document.getElementById('import-preset');
                if (select) select.value = `template:${data.id}`;
            } else {
                this.renderRoutingTemplateBar();
                const select = document.getElementById('import-routing-template');
                if (select) select.value = `template:${data.id}`;
            }
        } catch (error) {
            if (error instanceof ApiError) {
                showError(error.message);
                return;
            }
            console.error('Failed to save import template:', error);
            showError(t('budget', 'Failed to save import template'));
        }
    }

    openManageTemplatesModal() {
        const modal = document.getElementById('import-templates-modal');
        if (!modal) return;
        this.renderManageTemplatesList();
        modal.style.display = 'flex';
    }

    renderManageTemplatesList() {
        const list = document.getElementById('import-templates-list');
        if (!list) return;

        if (!this.userTemplates.length) {
            list.innerHTML = `<p class="empty-state">${t('budget', 'No saved templates yet. Map your columns, then use “Save mapping as template”.')}</p>`;
            return;
        }

        list.innerHTML = this.userTemplates.map(tpl => {
            const format = (tpl.format || 'csv').toUpperCase();
            let meta;
            if ((tpl.format || 'csv') === 'csv') {
                // A text target may hold several columns; count them all.
                const columnCount = Object.entries(tpl.mapping || {})
                    .filter(([k]) => !['skipFirstRow', 'applyRules'].includes(k))
                    .reduce((sum, [, v]) => sum + (Array.isArray(v) ? v.length : 1), 0);
                meta = n('budget', '%n column mapped', '%n columns mapped', columnCount);
            } else {
                const accountCount = Object.keys(tpl.accountMapping || {}).length;
                meta = n('budget', '%n account routed', '%n accounts routed', accountCount);
            }
            return `
                <div class="import-template-row" data-id="${tpl.id}">
                    <div class="import-template-info">
                        <span class="import-template-name">
                            <span class="import-template-format">${dom.escapeHtml(format)}</span>
                            ${dom.escapeHtml(tpl.name)}
                        </span>
                        <span class="import-template-meta">${meta}</span>
                    </div>
                    <div class="import-template-row-actions">
                        <button type="button" class="button" data-action="rename">${t('budget', 'Rename')}</button>
                        <button type="button" class="button button-danger" data-action="delete">${t('budget', 'Delete')}</button>
                    </div>
                </div>`;
        }).join('');
    }

    async renameTemplate(id) {
        const template = this.userTemplates.find(tpl => tpl.id === id);
        if (!template) return;
        const newName = await promptDialog(t('budget', 'New template name'), { defaultValue: template.name });
        if (newName === null) return;
        const name = newName.trim();
        if (!name || name === template.name) return;

        try {
            await apiFetch('/apps/budget/api/import-templates/' + id, {
                method: 'PUT',
                body: { name },
                errorMessage: t('budget', 'Failed to rename import template'),
            });
            showSuccess(t('budget', 'Import template renamed'));
            await this.loadUserTemplates();
            this.renderManageTemplatesList();
            this.refreshTemplateSelectors();
        } catch (error) {
            if (error instanceof ApiError) {
                showError(error.message);
                return;
            }
            console.error('Failed to rename import template:', error);
            showError(t('budget', 'Failed to rename import template'));
        }
    }

    async deleteTemplate(id) {
        if (!await confirmDialog(t('budget', 'Are you sure you want to delete this import template?'), { destructive: true })) return;

        try {
            await apiFetch('/apps/budget/api/import-templates/' + id, { method: 'DELETE' });
            showSuccess(t('budget', 'Import template deleted'));
            if (this.selectedTemplate === id) {
                this.selectedTemplate = null;
            }
            await this.loadUserTemplates();
            this.renderManageTemplatesList();
            this.refreshTemplateSelectors();
        } catch (error) {
            console.error('Failed to delete import template:', error);
            showError(t('budget', 'Failed to delete import template'));
        }
    }

    /** Refresh whichever template selector(s) are currently on screen. */
    refreshTemplateSelectors() {
        if (document.getElementById('import-preset-group')) this.renderPresetSelector();
        if (document.getElementById('multi-account-mapping')) this.renderRoutingTemplateBar();
    }

    // ============================================
    // OFX/QIF account-routing templates (step 3)
    // ============================================

    /**
     * Render the "Saved routing" bar above the source→destination account list,
     * populated with templates matching the uploaded file's format.
     */
    renderRoutingTemplateBar() {
        const container = document.getElementById('multi-account-mapping');
        if (!container) return;
        const format = this.importFormat || 'ofx';
        if (format === 'csv') return; // routing templates are OFX/QIF only

        let bar = document.getElementById('import-routing-template-bar');
        if (!bar) {
            bar = document.createElement('div');
            bar.className = 'form-group';
            bar.id = 'import-routing-template-bar';
            container.insertBefore(bar, container.firstChild);
        }

        const templates = this.userTemplates.filter(tpl => (tpl.format || 'csv') === format);
        const current = document.getElementById('import-routing-template')?.value
            ?? (this.selectedTemplate ? `template:${this.selectedTemplate}` : '');
        const options = templates
            .map(tpl => `<option value="template:${tpl.id}">${dom.escapeHtml(tpl.name)}</option>`)
            .join('');

        bar.innerHTML = `
            <label for="import-routing-template">${t('budget', 'Saved Account Routing')}</label>
            <select id="import-routing-template">
                <option value="">${t('budget', 'Manual (set below)')}</option>
                ${templates.length ? `<optgroup label="${t('budget', 'My Templates')}">${options}</optgroup>` : ''}
            </select>
            <div class="import-template-actions">
                <button type="button" class="button" id="save-routing-template-btn">${t('budget', 'Save routing as template…')}</button>
                <button type="button" class="button" id="manage-routing-templates-btn">${t('budget', 'Manage templates')}</button>
            </div>
        `;

        const select = document.getElementById('import-routing-template');
        if (select) select.value = current;
    }

    onRoutingTemplateChange(value) {
        this.selectedTemplate = null;
        if (!value.startsWith('template:')) return;

        const id = parseInt(value.slice('template:'.length), 10);
        const template = this.userTemplates.find(tpl => tpl.id === id);
        if (!template) return;

        this.selectedTemplate = id;
        this.applyRoutingTemplate(template);
    }

    /**
     * Fill the destination-account selects from a saved routing template,
     * apply its options, and trigger a preview.
     */
    applyRoutingTemplate(template) {
        const mapping = template.accountMapping || {};
        let appliedAny = false;
        document.querySelectorAll('.destination-account-select').forEach(select => {
            const sourceKey = select.dataset.sourceId;
            if (Object.prototype.hasOwnProperty.call(mapping, sourceKey)) {
                select.value = String(mapping[sourceKey]);
                if (select.value === String(mapping[sourceKey])) appliedAny = true;
            }
        });

        // Restore the text-target mapping too, before the re-preview below, so
        // the step-2 controls agree with what the server is about to apply.
        this.applyColumnMappingToForm(
            template.mapping || {},
            MAPPABLE_FIELDS[template.format] || Object.keys(MAPPING_SELECT_IDS)
        );

        this.applyTemplateOptions(template);

        if (appliedAny && this.hasAnyAccountMapping()) {
            this.processImportData();
        } else if (!appliedAny) {
            showWarning(t('budget', 'This template’s accounts don’t match the uploaded file'));
        }
    }

    // ============================================
    // Enhanced Import System Methods
    // ============================================

    setupImportEventListeners() {
        this.initMultiSelects();

        // Tab navigation
        const tabButtons = document.querySelectorAll('.import-tab-btn');
        tabButtons.forEach(button => {
            button.addEventListener('click', (e) => {
                const tabName = e.target.dataset.tab;
                this.switchImportTab(tabName);
            });
        });

        // Wizard navigation
        const nextBtn = document.getElementById('next-step-btn');
        const prevBtn = document.getElementById('prev-step-btn');
        const importBtn = document.getElementById('import-btn');
        const cancelBtn = document.getElementById('cancel-import-btn');

        if (nextBtn) {
            nextBtn.addEventListener('click', () => this.nextImportStep());
        }
        if (prevBtn) {
            prevBtn.addEventListener('click', () => this.prevImportStep());
        }
        if (importBtn) {
            importBtn.addEventListener('click', () => this.executeImport());
        }
        if (cancelBtn) {
            cancelBtn.addEventListener('click', () => this.cancelImport());
        }

        // Account selection triggers preview loading
        const importAccountSelect = document.getElementById('import-account');
        if (importAccountSelect) {
            importAccountSelect.addEventListener('change', () => {
                // With an account column, no account is a choice too: those rows are skipped
                if ((importAccountSelect.value || this.importAccountOptional) && this.currentImportStep === 3) {
                    this.processImportData();
                }
            });
        }

        // Column mapping change handlers
        const mappingSelects = document.querySelectorAll('#import-step-2 select');
        mappingSelects.forEach(select => {
            select.addEventListener('change', () => this.updatePreviewMapping());
        });

        // Preview filter checkboxes
        const showDuplicates = document.getElementById('show-duplicates');
        const showUncategorized = document.getElementById('show-uncategorized');
        if (showDuplicates) {
            showDuplicates.addEventListener('change', () => this.filterPreviewTransactions());
        }
        if (showUncategorized) {
            showUncategorized.addEventListener('change', () => this.filterPreviewTransactions());
        }

        // Save-template modal
        const saveTemplateForm = document.getElementById('import-save-template-form');
        if (saveTemplateForm) {
            saveTemplateForm.addEventListener('submit', (e) => {
                e.preventDefault();
                this.saveCurrentTemplate();
            });
        }
        document.querySelectorAll('#import-save-template-modal .modal-close, #import-save-template-modal .cancel-btn')
            .forEach(btn => btn.addEventListener('click', () => this.closeTemplateModal('import-save-template-modal')));

        // Manage-templates modal (event delegation for rename/delete)
        const templatesList = document.getElementById('import-templates-list');
        if (templatesList) {
            templatesList.addEventListener('click', (e) => {
                const action = e.target.dataset?.action;
                if (!action) return;
                const row = e.target.closest('.import-template-row');
                if (!row) return;
                const id = parseInt(row.dataset.id, 10);
                if (action === 'rename') this.renameTemplate(id);
                if (action === 'delete') this.deleteTemplate(id);
            });
        }
        document.querySelectorAll('#import-templates-modal .modal-close, #import-templates-modal .cancel-btn')
            .forEach(btn => btn.addEventListener('click', () => this.closeTemplateModal('import-templates-modal')));

        // OFX/QIF routing-template bar (delegated; the bar is rendered dynamically)
        const multiAccount = document.getElementById('multi-account-mapping');
        if (multiAccount) {
            multiAccount.addEventListener('change', (e) => {
                if (e.target.id === 'import-routing-template') this.onRoutingTemplateChange(e.target.value);
            });
            multiAccount.addEventListener('click', (e) => {
                if (e.target.closest('#save-routing-template-btn')) this.openSaveTemplateModal();
                if (e.target.closest('#manage-routing-templates-btn')) this.openManageTemplatesModal();
            });
        }

        // "Switching from another app?": remember the app, then open the file picker
        const switchFrom = document.getElementById('import-switch-from');
        if (switchFrom) {
            switchFrom.addEventListener('click', (e) => {
                const button = e.target.closest('.import-switch-app');
                if (button) this.choosePendingPreset(button);
            });
        }

        // Initialize import state
        this.currentImportStep = 1;
        this.currentImportData = null;
        this.importHistory = [];
    }

    /**
     * Pick (or, clicked again, drop) the app a file is coming from.
     *
     * @param {HTMLElement} button The app's button in the switch-from list
     */
    choosePendingPreset(button) {
        const presetId = button.dataset.preset;
        const again = this.pendingPreset === presetId;
        this.pendingPreset = again ? null : presetId;

        document.querySelectorAll('.import-switch-app').forEach(b => {
            b.setAttribute('aria-pressed', String(b === button && !again));
        });

        const status = document.getElementById('import-switch-selected');
        if (status) {
            const name = button.querySelector('strong')?.textContent || presetId;
            status.textContent = again ? '' : t('budget', 'Now choose your {app} export file.', { app: name });
            status.hidden = again;
        }

        if (!again) document.getElementById('import-file-input')?.click();
    }

    /**
     * Select the app preset for a freshly uploaded CSV: the app picked under
     * "Switching from another app?", else the one the server recognised
     * from the header row. Never overrides a format already chosen.
     *
     * @param {object} uploadResult Upload response
     */
    async applyPresetForUpload(uploadResult) {
        const select = document.getElementById('import-preset');
        if (!select || select.value !== '') return;

        const chosen = this.pendingPreset;
        const presetId = chosen || uploadResult.suggestedPreset;
        const preset = presetId ? this.presets.find(p => String(p.id) === String(presetId)) : null;
        if (!preset) return;

        select.value = `preset:${preset.id}`;
        await this.onImportFormatChange(select.value);

        if (!chosen) {
            const detected = document.getElementById('preset-detected');
            if (detected) {
                detected.textContent = t('budget', 'This file looks like a {app} export, so that format has been selected. Choose Custom CSV to map the columns yourself.', { app: preset.name });
                detected.hidden = false;
            }
        }
    }

    switchImportTab(tabName) {
        // Switch tab buttons
        document.querySelectorAll('.import-tab-btn').forEach(btn => {
            btn.classList.remove('active');
        });
        document.querySelector(`[data-tab="${tabName}"]`).classList.add('active');

        // Switch tab content
        document.querySelectorAll('.import-tab-content').forEach(content => {
            content.classList.remove('active');
        });
        document.getElementById(`import-${tabName}-tab`).classList.add('active');

        // Load tab-specific data
        if (tabName === 'history') {
            this.loadImportHistory();
        }
    }

    async showImportMapping(uploadResult) {
        // Switch to wizard tab if not already active
        this.switchImportTab('wizard');

        this.currentImportData = {
            ...(this.currentImportData || {}),
            ...(uploadResult || {}),
            fileId: uploadResult?.fileId || this.currentImportData?.fileId,
        };

        // Store source accounts for multi-account mapping
        this.sourceAccounts = uploadResult.sourceAccounts || [];
        this.importFormat = uploadResult.format;
        this.currentDelimiter = uploadResult.delimiter || ',';

        // Update file info
        const fileDetails = document.querySelector('.file-details');
        if (fileDetails) {
            fileDetails.innerHTML = `
                <span class="file-name">${dom.escapeHtml(uploadResult.filename)}</span>
                <span class="file-size">${this.formatFileSize(uploadResult.size)}</span>
                <span class="record-count">${n('budget', '%n record', '%n records', uploadResult.recordCount)}</span>
            `;
        }

        this.renderEncodingPicker(uploadResult);

        // Show/hide CSV options based on format
        const csvOptions = document.getElementById('csv-options');
        if (csvOptions) {
            if (uploadResult.format === 'csv') {
                csvOptions.style.display = 'block';
                const delimiterSelect = document.getElementById('csv-delimiter');
                if (delimiterSelect) {
                    delimiterSelect.value = this.currentDelimiter;
                    // Add change handler for delimiter to reload columns.
                    // reloadDataPreview reports its own failures, so the
                    // handlers only stop the rethrow becoming an unhandled
                    // rejection.
                    delimiterSelect.removeEventListener('change', this.handleDelimiterChange);
                    this.handleDelimiterChange = () => this.reloadDataPreview().catch(() => null);
                    delimiterSelect.addEventListener('change', this.handleDelimiterChange);
                }

                const skipFirstRow = document.getElementById('skip-first-row');
                if (skipFirstRow) {
                    skipFirstRow.checked = !!uploadResult.skipFirstRow;
                    skipFirstRow.removeEventListener('change', this.handleSkipFirstRowChange);
                    this.handleSkipFirstRowChange = () => this.reloadDataPreview().catch(() => null);
                    skipFirstRow.addEventListener('change', this.handleSkipFirstRowChange);
                }
            } else {
                csvOptions.style.display = 'none';
            }
        }

        // "Apply import rules" starts each new file from the user's setting
        // (on unless they switched it off); a template may change it, and the
        // box decides what the preview shows and the import does (T3-9)
        const applyRules = document.getElementById('apply-rules');
        if (applyRules) applyRules.checked = this.settings?.import_auto_apply_rules !== 'false';

        // Populate column mapping dropdowns
        this.populateColumnMappings(uploadResult.columns);
        this.applyFormatDefaults(uploadResult.format, uploadResult.columns || []);
        this.applyFormatFieldVisibility(uploadResult.format);

        // Show preview data
        this.showMappingPreview(uploadResult.preview);

        // Saved templates are available for every format (CSV column mappings,
        // OFX/QIF account routing), so load them regardless of format.
        await this.loadUserTemplates();

        // The Import Format selector (presets + CSV templates) is CSV-only;
        // OFX/QIF get their routing-template bar later, on the account step.
        if (uploadResult.format === 'csv') {
            if (this.presets.length === 0) {
                await this.loadPresets();
            }
            this.showPresetSelector();
            await this.applyPresetForUpload(uploadResult);
        } else {
            // Presets are CSV-only. Without this an OFX/QIF upload that follows
            // a preset-driven CSV import in the same page session inherits a
            // hidden mapping block and a stale bank dropdown (#338).
            this.selectedPreset = null;
            this.selectedTemplate = null;
            // Clear the control too, not just the state: renderPresetSelector
            // restores its selection from this element, so leaving it set would
            // show a later CSV import a preset that is no longer being applied.
            const presetSelect = document.getElementById('import-preset');
            if (presetSelect) presetSelect.value = '';
            const presetGroup = document.getElementById('import-preset-group');
            if (presetGroup) presetGroup.style.display = 'none';
            const mappingContainer = document.querySelector('#import-step-2 .mapping-container');
            const mappingOptions = document.querySelector('#import-step-2 .mapping-options');
            if (mappingContainer) mappingContainer.style.display = '';
            if (mappingOptions) mappingOptions.style.display = '';
        }

        // Move to step 2
        this.setImportStep(2);
    }

    /**
     * Character-encoding picker for the mapping screen (#371).
     *
     * Auto-detection can only get so far: every single-byte encoding accepts
     * every byte, so an undeclared Windows-1251 statement is indistinguishable
     * from a Windows-1252 one and the file has to be asked about. The preview
     * sits right below this, which is what makes the choice checkable — pick
     * wrong and the mojibake is on screen.
     */
    renderEncodingPicker(uploadResult) {
        const group = document.getElementById('import-encoding-options');
        const select = document.getElementById('import-encoding');
        if (!group || !select) return;

        const available = uploadResult.availableEncodings || {};
        const names = Object.keys(available);
        if (names.length === 0) {
            group.style.display = 'none';
            return;
        }

        select.innerHTML = `<option value="">${dom.escapeHtml(t('budget', 'Detect automatically'))}</option>`;
        names.forEach(name => {
            const option = document.createElement('option');
            option.value = name;
            option.textContent = available[name];
            select.appendChild(option);
        });
        select.value = uploadResult.encoding || '';

        const hint = document.getElementById('import-encoding-hint');
        if (hint) {
            hint.textContent = uploadResult.encoding
                ? t('budget', 'Reading this file as {encoding}.', { encoding: available[uploadResult.encoding] || uploadResult.encoding })
                : t('budget', 'Detected {encoding}. Change this if accented or non-Latin characters look wrong in the preview below.', {
                    encoding: available[uploadResult.detectedEncoding] || uploadResult.detectedEncoding || t('budget', 'Unicode (UTF-8)'),
                });
        }

        select.removeEventListener('change', this.handleEncodingChange);
        this.handleEncodingChange = () => this.reloadDataPreview().catch(() => null);
        select.addEventListener('change', this.handleEncodingChange);

        group.style.display = 'block';
    }

    /**
     * Re-read the stored file under a chosen encoding and/or CSV refresh
     * settings and rebuild the mapping preview from the current state. The
     * upload keeps the original bytes, so this decodes those afresh rather than
     * re-decoding an earlier guess.
     */
    async reloadDataPreview({
        delimiter,
        skipFirstRow,
        encoding,
        requestId = null,
    } = {}) {
        if (this.importFormat !== 'csv' || !this.currentImportData?.fileId) return null;

        const selectedDelimiter = (
            delimiter
            ?? document.getElementById('csv-delimiter')?.value
            ?? this.currentImportData?.delimiter
            ?? this.currentDelimiter
            ?? ','
        );
        const selectedSkipFirstRow = skipFirstRow ?? (
            document.getElementById('skip-first-row') !== null
                ? (document.getElementById('skip-first-row')?.checked ?? this.currentImportData?.skipFirstRow ?? true)
                : (this.currentImportData?.skipFirstRow ?? true)
        );
        const encodingSelect = document.getElementById('import-encoding');
        const selectedEncoding = encoding ?? (
            encodingSelect !== null && encodingSelect.value !== null
                ? encodingSelect.value
                : (this.currentImportData?.encoding ?? null)
        );

        const fileId = this.currentImportData.fileId;
        const resolvedRequestId = requestId ?? JSON.stringify({
            fileId,
            delimiter: selectedDelimiter,
            skipFirstRow: selectedSkipFirstRow,
            encoding: selectedEncoding || 'auto',
        });
        this.latestPreviewRequestId = resolvedRequestId;

        try {
            const result = await apiFetch('/apps/budget/api/import/data-preview', {
                method: 'POST',
                body: {
                    fileId,
                    fileName: this.currentImportData.filename || '',
                    delimiter: selectedDelimiter,
                    skipFirstRow: selectedSkipFirstRow,
                    encoding: selectedEncoding,
                },
            });
            if (this.latestPreviewRequestId !== resolvedRequestId) {
                return null;
            }

            const currentMapping = this.getCurrentMapping();
            this.applyDataPreviewResult(result, {
                fileId,
                delimiter: selectedDelimiter,
                skipFirstRow: selectedSkipFirstRow,
                encoding: selectedEncoding,
            }, currentMapping);
            return result;
        } catch (error) {
            if (this.latestPreviewRequestId !== resolvedRequestId) {
                return null;
            }

            const select = document.getElementById('import-encoding');
            console.error('Failed to refresh the data preview:', error);
            showError(error.message || t('budget', 'Failed to refresh the data preview'));

            if (select) {
                // Put the control back where the data actually is
                select.value = this.currentImportData?.encoding || '';
            }
            throw error;
        }
    }

    applyDataPreviewResult(result, options, currentMapping) {
        this.currentImportData = {
            ...(this.currentImportData || {}),
            ...result,
            ...options,
        };
        this.currentDelimiter = options.delimiter;
        // Redraw the picker from the file as it is now read, or its hint keeps
        // naming the encoding the upload was first detected as
        this.renderEncodingPicker(this.currentImportData);

        const columns = result.columns || [];
        this.populateColumnMappings(columns);
        this.applyFormatDefaults(this.importFormat, columns);

        const validIndexValues = new Set(columns.map((_, index) => String(index)));
        Object.entries(MAPPING_SELECT_IDS).forEach(([field, id]) => {
            const el = document.getElementById(id);
            if (!el) return;

            const rawValue = currentMapping[field];
            if (rawValue === undefined || rawValue === null || rawValue === '') return;

            const values = Array.isArray(rawValue) ? rawValue : [rawValue];
            const cleaned = values.filter(value => validIndexValues.has(String(value)));
            if (cleaned.length === 0) return;
            this.setSelectValue(el, Array.isArray(rawValue) ? cleaned : cleaned[0]);
        });

        this.showMappingPreview(result.preview || []);
        this.highlightMappedColumns(this.getCurrentMapping());
        this.validateMappingStep();
    }

    populateColumnMappings(columns) {
        const isCsv = this.importFormat === 'csv';
        const forceSynthesizedCsvLabels = isCsv && this.currentImportData?.skipFirstRow === false;

        // CSV columns are always mapped by index now, whether or not the file
        // has real headers — the label shown is the sanitized header text (or
        // a synthesized "Column: N" placeholder), but the value the selects and
        // the live import request carry is the position, never the label.
        const rawColumns = forceSynthesizedCsvLabels
            ? (columns || []).map(() => '')
            : (columns || []);

        this.rawColumns = rawColumns.map(c => String(c));
        this.columnLabels = isCsv ? sanitizeHeaders(this.rawColumns) : this.rawColumns.slice();
        // Kept for highlightMappedColumns, which has to turn a select's value
        // back into its position in the preview table.
        this.previewColumns = isCsv ? this.columnLabels.map((_, i) => String(i)) : this.columnLabels.slice();

        this.initMultiSelects();
        this.resetImportMultiSelects();

        const mappingSelects = {
            'map-date': document.getElementById('map-date'),
            'map-amount': document.getElementById('map-amount'),
            'map-income': document.getElementById('map-income'),
            'map-expense': document.getElementById('map-expense'),
            'map-description': document.getElementById('map-description'),
            'map-notes': document.getElementById('map-notes'),
            'map-type': document.getElementById('map-type'),
            'map-vendor': document.getElementById('map-vendor'),
            'map-reference': document.getElementById('map-reference'),
            'map-category': document.getElementById('map-category'),
            'map-account': document.getElementById('map-account'),
            'map-currency': document.getElementById('map-currency')
        };

        // Options: for CSV, value is the column index and label is the
        // sanitized header text; for other formats, value and label are both
        // the format's own fixed field name, as before.
        const options = isCsv
            ? this.columnLabels.map((label, i) => ({ value: String(i), label }))
            : this.columnLabels;

        // Clear existing options and add columns
        Object.entries(mappingSelects).forEach(([id, select]) => {
            if (!select) return;
            const multiSelect = this.multiSelects[SELECT_ID_TO_FIELD[id]];
            if (multiSelect) {
                multiSelect.setOptions(options);
            } else {
                const firstOption = select.firstElementChild;
                select.innerHTML = '';
                if (firstOption) select.appendChild(firstOption);

                options.forEach(opt => {
                    const option = document.createElement('option');
                    if (isCsv) {
                        option.value = opt.value;
                        option.textContent = opt.label;
                    } else {
                        option.value = opt;
                        option.textContent = opt;
                    }
                    select.appendChild(option);
                });
            }
        });

        // Auto-detect common column mappings
        this.autoDetectMappings(this.columnLabels, mappingSelects, isCsv);
    }

    autoDetectMappings(columns, mappingSelects, isCsv = this.importFormat === 'csv') {
        const patterns = {
            'map-date': ['date', 'transaction date', 'trans date', 'posting date'],
            'map-amount': ['amount', 'transaction amount', 'trans amount', 'value'],
            'map-income': ['income', 'credit', 'deposits', 'deposit', 'credits', 'receipts'],
            'map-expense': ['expense', 'debit', 'withdrawals', 'withdrawal', 'debits', 'payments', 'payment'],
            'map-description': ['description', 'memo', 'details', 'transaction details'],
            // Deliberately not 'memo': for CSV that column is usually already
            // the description. OFX/QIF get memo->notes from applyFormatDefaults.
            'map-notes': ['notes', 'note'],
            'map-type': ['type', 'transaction type', 'debit/credit', 'dr/cr'],
            'map-vendor': ['vendor', 'payee', 'merchant', 'counterparty'],
            'map-reference': ['reference', 'ref', 'check number', 'transaction id'],
            'map-category': ['category', 'kategorie', 'catégorie', 'group'],
            'map-account': ['account', 'account name', 'konto'],
            'map-currency': ['currency', 'währung', 'devise']
        };

        Object.entries(patterns).forEach(([fieldId, patternList]) => {
            const select = mappingSelects[fieldId];
            if (!select) return;

            const matchIndex = columns.findIndex(col =>
                patternList.some(pattern =>
                    col.toLowerCase().includes(pattern.toLowerCase())
                )
            );
            if (matchIndex === -1) return;

            this.setSelectValue(select, isCsv ? String(matchIndex) : columns[matchIndex]);
        });
    }

    /**
     * Preselect the source each field actually uses today, for formats whose
     * columns are fixed. Without this the OFX memo would stay unmapped and
     * keep being discarded (#338).
     */
    applyFormatDefaults(format, columns) {
        if (!['ofx', 'qif', 'camt'].includes(format)) return;

        const defaults = {
            'map-description': 'description',
            'map-notes': 'memo',
            'map-reference': 'reference'
        };
        // camt carries the counterparty separately — it is the natural vendor
        if (format === 'camt') {
            defaults['map-vendor'] = 'name';
        }

        Object.entries(defaults).forEach(([fieldId, column]) => {
            const select = document.getElementById(fieldId);
            if (select && columns.includes(column)) {
                this.setSelectValue(select, column);
            }
        });
    }

    /**
     * Show only the mapping fields the current format can resolve.
     *
     * Hidden selects are cleared so a value left over from an earlier CSV
     * import in the same page session cannot change the import silently — a
     * stale income/expense column fails the amount check, and a stale account
     * column reroutes the whole file down the single-account path. Date and
     * amount keep their values because validateMappingStep still requires them.
     */
    applyFormatFieldVisibility(format) {
        const step2 = document.getElementById('import-step-2');
        if (!step2) return;

        const mappable = MAPPABLE_FIELDS[format] || null;

        step2.querySelectorAll('[data-map-field]').forEach(wrapper => {
            const field = wrapper.dataset.mapField;
            const visible = !mappable || mappable.includes(field);

            wrapper.style.display = visible ? '' : 'none';

            if (visible || field === 'date' || field === 'amount') return;

            wrapper.querySelectorAll('select').forEach(select => {
                select.value = '';
            });
            wrapper.querySelectorAll('.custom-multiselect').forEach(msEl => {
                this.setSelectValue(msEl, null);
            });
            wrapper.querySelectorAll('input[type="checkbox"]').forEach(checkbox => {
                checkbox.checked = false;
            });
        });
    }

    showMappingPreview(previewData) {
        const table = document.getElementById('mapping-preview-table');
        if (!table || !previewData.length) return;

        // Create header
        const thead = table.querySelector('thead');
        const tbody = table.querySelector('tbody');

        thead.innerHTML = '';
        tbody.innerHTML = '';

        // CSV header labels come from populateColumnMappings' sanitized list
        // (blank/duplicate cells already resolved); other formats still take
        // their fixed column names straight from the preview's own header row.
        const isCsv = this.importFormat === 'csv';
        const skipFirstRow = isCsv ? (this.currentImportData?.skipFirstRow ?? document.getElementById('skip-first-row')?.checked ?? true) : true;
        const headerLabels = isCsv ? (this.columnLabels || previewData[0].map(h => String(h)))
            : previewData[0].map(header => String(header));
        if (!isCsv) {
        // The rendered header row is what highlightMappedColumns indexes into,
        // so take the column order from it rather than from the upload response.
            this.previewColumns = headerLabels;
        }

        const headerRow = document.createElement('tr');
        headerLabels.forEach((header, index) => {
            const th = document.createElement('th');
            th.textContent = `${index + 1}. ${header}`;
            headerRow.appendChild(th);
        });
        thead.appendChild(headerRow);

        // With a header-less CSV, the first preview row is actual data and there
        // is no extra header row in the payload; with a normal CSV import, the
        // preview payload keeps the original header as row 0 and we display the
        // following rows below it.
        const startIndex = isCsv && !skipFirstRow ? 0 : 1;
        previewData.slice(startIndex, startIndex + 5).forEach(row => {
            const tr = document.createElement('tr');
            row.forEach(cell => {
                const td = document.createElement('td');
                // Handle objects/arrays by converting to string
                if (cell === null || cell === undefined) {
                    td.textContent = '';
                } else if (typeof cell === 'object') {
                    td.textContent = JSON.stringify(cell);
                } else {
                    td.textContent = String(cell);
                }
                td.title = td.textContent; // Show full text on hover
                tr.appendChild(td);
            });
            tbody.appendChild(tr);
        });
    }

    updatePreviewMapping() {
        // A manual column change means the mapping has diverged from any saved
        // template, so fall back to a custom mapping for this import.
        if (this.selectedTemplate) {
            this.selectedTemplate = null;
            const select = document.getElementById('import-preset');
            if (select) select.value = '';
            const desc = document.getElementById('preset-description');
            if (desc) desc.style.display = 'none';
        }

        // Update the mapping preview when selections change
        const mapping = this.getCurrentMapping();
        // Update mapping indicators in preview table
        this.highlightMappedColumns(mapping);
        this.validateMappingStep();
    }

    /**
     * Whether this import runs the user's import rules: the "Apply import
     * rules" box, on when there is no box to read.
     */
    applyRulesChosen() {
        const box = document.getElementById('apply-rules');
        return box ? box.checked : true;
    }

    getCurrentMapping() {
        return {
            date: document.getElementById('map-date')?.value || null,
            amount: document.getElementById('map-amount')?.value || null,
            incomeColumn: document.getElementById('map-income')?.value || null,
            expenseColumn: document.getElementById('map-expense')?.value || null,
            description: this.getSelectValue(document.getElementById('map-description')),
            notes: this.getSelectValue(document.getElementById('map-notes')),
            type: document.getElementById('map-type')?.value || null,
            vendor: this.getSelectValue(document.getElementById('map-vendor')),
            reference: this.getSelectValue(document.getElementById('map-reference')),
            category: document.getElementById('map-category')?.value || null,
            account: document.getElementById('map-account')?.value || null,
            currency: document.getElementById('map-currency')?.value || null,
            skipFirstRow: document.getElementById('skip-first-row')?.checked || false,
            applyRules: document.getElementById('apply-rules')?.checked || false
        };
    }

    highlightMappedColumns(mapping) {
        const table = document.getElementById('mapping-preview-table');
        if (!table) return;
        const headers = Array.from(table.querySelectorAll('th'));

        // Reset highlighting
        headers.forEach(th => th.classList.remove('mapped-column'));

        // A select's value is the column NAME, not its index — parseInt on a
        // name is NaN, so headers[NaN] was always undefined and this highlight
        // never fired for any ordinary CSV header.
        const columns = this.previewColumns || [];
        Object.values(mapping).forEach(column => {
            if (!column) return;
            const colList = Array.isArray(column) ? column : [column];
            colList.forEach(col => {
                if (typeof col !== 'string' || col === '') return;
                const header = headers[columns.indexOf(col)];
                if (header) header.classList.add('mapped-column');
            });
        });
    }

    async nextImportStep() {
        if (this.currentImportStep === 1) {
            // Step 1 → 2: File should be uploaded
            if (!this.currentImportData) {
                showWarning(t('budget', 'Please select a file first'));
                return;
            }
            this.setImportStep(2);
        } else if (this.currentImportStep === 2) {
            // Step 2 → 3: Validate mapping, then show step 3 with account selection
            if (!this.validateMappingStep()) {
                return;
            }
            this.setImportStep(3);
            // Preview will be loaded when user selects an account
        }
    }

    prevImportStep() {
        if (this.currentImportStep > 1) {
            this.setImportStep(this.currentImportStep - 1);
        }
    }

    setImportStep(step) {
        this.currentImportStep = step;

        // Update progress bar
        document.querySelectorAll('.wizard-step').forEach((stepEl, index) => {
            stepEl.classList.remove('active', 'completed');
            if (index + 1 < step) {
                stepEl.classList.add('completed');
            } else if (index + 1 === step) {
                stepEl.classList.add('active');
            }
        });

        // Show/hide steps
        document.querySelectorAll('.import-step').forEach((stepEl, index) => {
            stepEl.classList.remove('active');
            stepEl.style.display = 'none';
            if (index + 1 === step) {
                stepEl.classList.add('active');
                stepEl.style.display = 'block';
            }
        });

        // Update navigation buttons
        const prevBtn = document.getElementById('prev-step-btn');
        const nextBtn = document.getElementById('next-step-btn');
        const importBtn = document.getElementById('import-btn');

        if (prevBtn) {
            prevBtn.style.display = step > 1 ? 'block' : 'none';
        }

        if (nextBtn) {
            nextBtn.style.display = step < 3 ? 'block' : 'none';
            nextBtn.disabled = !this.canProceedToNextStep();
        }

        if (importBtn) {
            importBtn.style.display = step === 3 ? 'block' : 'none';
        }

        // Load step-specific data
        if (step === 3) {
            this.loadAccountsForImport();
        }
    }

    canProceedToNextStep() {
        if (this.currentImportStep === 1) {
            return this.currentImportData !== null;
        } else if (this.currentImportStep === 2) {
            return this.validateMappingStep();
        }
        return false;
    }

    validateMappingStep() {
        // If a preset is selected, mapping is pre-configured — always valid
        if (this.selectedPreset) {
            const nextBtn = document.getElementById('next-step-btn');
            if (nextBtn) nextBtn.disabled = false;
            return true;
        }

        const mapping = this.getCurrentMapping();

        // Check required fields: date and description (the latter is a
        // checklist: null when nothing is ticked, a non-empty list otherwise)
        const hasDate = mapping.date !== null && mapping.date !== '';
        const hasDescription = Array.isArray(mapping.description) && mapping.description.length > 0;

        // Check amount: either single amount column OR both income and expense columns
        const hasAmount = mapping.amount !== null && mapping.amount !== '';
        const hasIncome = mapping.incomeColumn !== null && mapping.incomeColumn !== '';
        const hasExpense = mapping.expenseColumn !== null && mapping.expenseColumn !== '';
        const hasDualColumns = hasIncome || hasExpense;

        // Valid if we have (amount XOR dual-columns)
        const hasValidAmount = (hasAmount && !hasDualColumns) || (!hasAmount && hasDualColumns);

        const isValid = hasDate && hasDescription && hasValidAmount;

        // Update next button state
        const nextBtn = document.getElementById('next-step-btn');
        if (nextBtn) {
            nextBtn.disabled = !isValid;
        }

        return isValid;
    }

    async processImportData() {
        // Show loading indicator while preview is being generated
        const previewSection = document.getElementById('import-preview-section');
        if (previewSection) {
            previewSection.style.display = 'block';
            const previewTable = document.getElementById('preview-table');
            if (previewTable) previewTable.style.display = 'none';
            const previewInfo = document.getElementById('preview-info');
            if (previewInfo) previewInfo.textContent = t('budget', 'Processing file, please wait...');
        }

        const mapping = this.getCurrentMapping();
        const isMultiAccount = this.sourceAccounts && this.sourceAccounts.length > 0;

        // Build request body based on import type. The preview always includes
        // duplicates (flagged) so the user can see what would be skipped —
        // whether they import is decided at execute time (#327).
        const requestBody = {
            fileId: this.currentImportData.fileId,
            mapping: mapping,
            skipDuplicates: false,
            // The preview shows what the import will do (T3-9)
            applyRules: this.applyRulesChosen(),
            delimiter: document.getElementById('csv-delimiter')?.value || ',',
            // Whatever the mapping screen was decoded with must be what gets
            // parsed and imported, or the preview lies about the result (#371)
            encoding: this.currentImportData.encoding || null
        };

        // Include preset ID if selected
        if (this.selectedPreset) {
            requestBody.presetId = this.selectedPreset;
        }

        // Include saved template ID if selected (server resolves the mapping)
        if (this.selectedTemplate) {
            requestBody.templateId = this.selectedTemplate;
        }

        // Check if preset has accountColumn or manual mapping has account column
        const presetHasAccountColumn = this.selectedPreset && this.presets.find(p => p.id === this.selectedPreset)?.options?.accountColumn;
        const mappingHasAccountColumn = !!(mapping.account);

        if (isMultiAccount) {
            const accountMapping = this.getAccountMapping();
            if (Object.keys(accountMapping).length === 0) {
                showWarning(t('budget', 'Please map at least one account'));
                return;
            }
            requestBody.accountMapping = accountMapping;
        } else if (!presetHasAccountColumn && !mappingHasAccountColumn) {
            const accountId = document.getElementById('import-account')?.value;
            if (!accountId) {
                showWarning(t('budget', 'Please select an account first'));
                return;
            }
            requestBody.accountId = parseInt(accountId);
        } else {
            // Account column mapped: the chosen account is the fallback for
            // rows whose cell is blank, and optional (#333)
            const fallbackId = document.getElementById('import-account')?.value;
            if (fallbackId) requestBody.accountId = parseInt(fallbackId);
        }

        try {
            const result = await apiFetch('/apps/budget/api/import/preview', {
                method: 'POST',
                body: requestBody,
                errorMessage: t('budget', 'Processing failed'),
            });
            this.processedTransactions = result.transactions;
            this.previewTotalValid = result.validTransactions || result.transactions.length;
            this.updateImportSummary(result);
            const previewTable = document.getElementById('preview-table');
            if (previewTable) previewTable.style.display = '';
            this.showTransactionPreview(result.transactions, {
                accountId: requestBody.accountId ?? null,
                accountsToCreate: result.accountsToCreate || [],
            });
            this.filterPreviewTransactions();
        } catch (error) {
            console.error('Failed to process import data:', error);
            showError(t('budget', 'Failed to process import data: {message}', { message: error.message }));
        }
    }

    /**
     * The bills the import will settle with these rows: rows that pay a bill,
     * or stand in for a payment one booked, and rows that could be more than
     * one bill's payment, which the import leaves for the duplicate finder.
     *
     * @param {{matched: number, review: number}|undefined} matches
     */
    renderBillMatches(matches) {
        const matched = matches?.matched || 0;
        const review = matches?.review || 0;
        const count = document.getElementById('import-bill-matches');
        if (count) {
            count.textContent = matched;
        }
        const note = document.getElementById('import-bill-review');
        if (!note) {
            return;
        }
        note.textContent = review > 0
            ? n('budget',
                '%n row could be the payment of more than one bill. It will be imported without one: match it from Find Duplicates on the Transactions page, or with Link to bill in its menu.',
                '%n rows could be the payment of more than one bill. They will be imported without one: match them from Find Duplicates on the Transactions page, or with Link to bill in their menu.',
                review)
            : '';
        note.style.display = review > 0 ? '' : 'none';
    }

    updateImportSummary(result) {
        // Not "total-transactions": the account page has an element with that
        // id earlier in the document, and it took every update meant for this one
        document.getElementById('import-total-transactions').textContent = result.totalRows || 0;
        // The preview includes flagged duplicates in validTransactions, so
        // "new" is what remains once they are taken out
        document.getElementById('new-transactions').textContent =
            Math.max(0, (result.validTransactions || 0) - (result.duplicates || 0));
        document.getElementById('duplicate-transactions').textContent = result.duplicates || 0;
        // Auto-categorized count. Prefer the server's full-dataset count; the
        // transactions array is only a 50-row preview sample, so counting it
        // (with the old all-or-nothing extrapolation) was wrong for larger
        // imports (#285 audit).
        let categorized;
        if (typeof result.categorizedCount === 'number') {
            categorized = result.categorizedCount;
        } else {
            // Fallback for any preview path without the server field
            const previewCategorized = (result.transactions || []).filter(tx => tx.categoryId || tx._categoryName).length;
            const totalValid = result.validTransactions || result.transactions?.length || 0;
            const previewSize = (result.transactions || []).length;
            categorized = (previewCategorized === previewSize && totalValid > previewSize)
                ? totalValid
                : previewCategorized;
        }
        document.getElementById('categorized-transactions').textContent = categorized;
        this.renderBillMatches(result.billMatches);

        // First, so it sits below the others: these rows still import.
        this.renderBlankDescriptionWarning(result.blankDescriptionRows, result.validTransactions);
        this.renderDirectionWarnings(result.directionWarnings);
        // Last of the three, so it prepends above the direction warnings: a
        // row that will not be imported at all outranks one that might go in
        // the wrong direction.
        this.renderSkippedRowsWarning(result.errors, result.totalRows);
        this.renderAccountCreationWarning(result.accountsToCreate);

        // Show accounts to create for multi-account preset imports
        const accountsContainer = document.getElementById('accounts-to-create');
        if (result.accountsToCreate && result.accountsToCreate.length > 0) {
            if (!accountsContainer) {
                const summarySection = document.querySelector('.import-summary');
                if (summarySection) {
                    const div = document.createElement('div');
                    div.id = 'accounts-to-create';
                    div.className = 'preset-accounts-info';
                    summarySection.appendChild(div);
                }
            }
            const container = document.getElementById('accounts-to-create');
            if (container) {
                const newAccounts = result.accountsToCreate.filter(a => !a.exists);
                const existingAccounts = result.accountsToCreate.filter(a => a.exists);
                let html = '';
                if (newAccounts.length > 0) {
                    const accountNames = newAccounts.map(a => `${a.name} (${a.type}, ${a.currency})`);
                    html += `<p><strong>${t('budget', 'Accounts to create:')}</strong> ${dom.escapeHtml(accountNames.join(', '))}</p>`;
                }
                if (existingAccounts.length > 0) {
                    const existingNames = existingAccounts.map(a => a.name);
                    html += `<p><strong>${t('budget', 'Existing accounts matched:')}</strong> ${dom.escapeHtml(existingNames.join(', '))}</p>`;
                }
                container.innerHTML = html;
            }
        } else if (accountsContainer) {
            accountsContainer.innerHTML = '';
        }

        // Show categories to create for preset imports
        const categoriesContainer = document.getElementById('categories-to-create');
        if (result.categoriesToCreate && result.categoriesToCreate.length > 0) {
            if (!categoriesContainer) {
                const summarySection = document.querySelector('.import-summary');
                if (summarySection) {
                    const div = document.createElement('div');
                    div.id = 'categories-to-create';
                    div.className = 'preset-categories-info';
                    summarySection.appendChild(div);
                }
            }
            const container = document.getElementById('categories-to-create');
            if (container) {
                const names = result.categoriesToCreate.map(c => c.name);
                container.innerHTML = `<p><strong>${t('budget', 'Categories to create:')}</strong> ${dom.escapeHtml(names.join(', '))}</p>`;
                if (result.skippedByPreset > 0) {
                    const skippedText = this.selectedPreset === 'toshl'
                        ? t('budget', '{count} transfer rows will be skipped', { count: result.skippedByPreset })
                        : t('budget', '{count} split total rows will be skipped; the parts of each split are imported instead', { count: result.skippedByPreset });
                    container.innerHTML += `<p>${skippedText}</p>`;
                }
            }
        } else if (categoriesContainer) {
            categoriesContainer.innerHTML = '';
        }
    }

    /**
     * Say so up front when a batch is about to land on the opposite side from
     * everything already in the account — the usual cause is an unmapped or
     * ignored type column, which is invisible until the balances drift (#333).
     */
    /**
     * Names that are really dates, for the account-creation warning below.
     *
     * Explicit shapes rather than Date.parse(), which accepts far too much —
     * it reads "May" and "Sat" as dates and would flag a perfectly ordinary
     * set of account names.
     */
    static ACCOUNT_NAME_DATE_PATTERNS = [
        /^\d{4}-\d{1,2}-\d{1,2}$/,          // 2026-01-07
        /^\d{1,2}\/\d{1,2}\/\d{2,4}$/,      // 07/01/2026
        /^\d{1,2}\.\d{1,2}\.\d{2,4}$/,      // 07.01.2026
        /^\d{1,2}-\d{1,2}-\d{2,4}$/,        // 07-01-2026
        /^\d{4}\/\d{1,2}\/\d{1,2}$/,        // 2026/01/07
    ];

    /**
     * Warn when a column mapping is about to create a pile of accounts (#381).
     *
     * Mapping the wrong column to Account creates one account per distinct
     * value with nothing said about it, and a date column gives one per day.
     * The preview already listed them, but as prose among the stats — which
     * reads as information, not as a reason to go back and fix the mapping.
     *
     * Rendered as a direction warning, and in the same place, because it
     * carries the same weight: it decides whether to import at all.
     */
    renderAccountCreationWarning(accountsToCreate) {
        const WARN_ABOVE = 5;
        // Most, not all: one genuinely date-named account among real ones
        // should not accuse the user of mapping the wrong column.
        const DATE_SHARE = 0.6;

        let container = document.getElementById('import-account-warning');
        const creating = (accountsToCreate || []).filter(a => !a.exists);

        if (creating.length <= WARN_ABOVE) {
            if (container) container.innerHTML = '';
            return;
        }

        if (!container) {
            const summarySection = document.querySelector('.import-summary');
            if (!summarySection) return;
            container = document.createElement('div');
            container.id = 'import-account-warning';
            // Ahead of the stats, like the direction warnings.
            summarySection.prepend(container);
        }

        const headline = n('budget',
            'This import will create %n new account',
            'This import will create %n new accounts',
            creating.length);

        const dateLike = creating.filter(a =>
            ImportModule.ACCOUNT_NAME_DATE_PATTERNS.some(re => re.test(String(a.name || '').trim()))
        ).length;

        const context = dateLike / creating.length >= DATE_SHARE
            ? t('budget', 'The names look like dates, so the date column has probably been mapped to Account. Go back and check the column mapping - importing now would leave you an account per date to clean up.')
            : t('budget', 'One account is created for every distinct value in the column mapped to Account. If that is more than you expected, go back and check the column mapping before importing.');

        container.innerHTML = `<div class="import-direction-warning">
            <span class="icon-error" aria-hidden="true"></span>
            <div>
                <strong>${dom.escapeHtml(headline)}</strong>
                <p>${dom.escapeHtml(context)}</p>
            </div>
        </div>`;
    }

    renderDirectionWarnings(warnings) {
        let container = document.getElementById('import-direction-warnings');

        if (!warnings || warnings.length === 0) {
            if (container) container.innerHTML = '';
            return;
        }

        if (!container) {
            const summarySection = document.querySelector('.import-summary');
            if (!summarySection) return;
            container = document.createElement('div');
            container.id = 'import-direction-warnings';
            // Ahead of the stats: this changes whether you should import at all.
            summarySection.prepend(container);
        }

        container.innerHTML = warnings.map(warning => {
            // The context line is escaped as a whole below, so t() neither
            // escapes nor sanitises the account name ("&" showed as "&amp;")
            const account = warning.accountName || t('budget', 'this account');
            let headline;
            let context;

            if (warning.kind === 'unresolved-type') {
                headline = t('budget', '{matching} of {total} rows have no usable transaction type', {
                    matching: warning.matching,
                    total: warning.total,
                });
                context = t('budget', 'The type column is empty or unrecognized on those rows, so they will be added based on whether the amount is negative. Fill the type in, or check the mapping, if that is not what you want.');
            } else if (warning.type === 'credit') {
                headline = t('budget', '{matching} of {total} rows would be added as income', {
                    matching: warning.matching,
                    total: warning.total,
                });
                context = /* xgettext:no-javascript-format */ t('budget', 'but {percent}% of what is already in {account} is an expense. If that looks wrong, go back and map the column holding the transaction type before importing.', {
                    percent: warning.existingOppositePercent,
                    account: account,
                }, undefined, { escape: false, sanitize: false });
            } else {
                headline = t('budget', '{matching} of {total} rows would be added as an expense', {
                    matching: warning.matching,
                    total: warning.total,
                });
                context = /* xgettext:no-javascript-format */ t('budget', 'but {percent}% of what is already in {account} is income. If that looks wrong, go back and map the column holding the transaction type before importing.', {
                    percent: warning.existingOppositePercent,
                    account: account,
                }, undefined, { escape: false, sanitize: false });
            }

            return `<div class="import-direction-warning">
                <span class="icon-error" aria-hidden="true"></span>
                <div>
                    <strong>${dom.escapeHtml(headline)}</strong>
                    <p>${dom.escapeHtml(context)}</p>
                </div>
            </div>`;
        }).join('');
    }

    /**
     * The currency a previewed row will be stored in: its account's. An
     * OFX/QIF row names the account it is routed to; a row from a file with
     * an account column goes to the account it names (matched or about to be
     * created) or, with a blank cell, to the chosen one; any other row to the
     * chosen account. Null, for the default currency, when none is known.
     *
     * @param {object} transaction a previewed row
     * @param {{accountId?: number|null, accountsToCreate?: Array}} context
     * @returns {string|null}
     */
    previewRowCurrency(transaction, context = {}) {
        const accounts = this.availableAccounts?.length ? this.availableAccounts : this.accounts;
        if (transaction.destinationAccountId) {
            return accountCurrency(accounts, transaction.destinationAccountId);
        }
        const name = transaction._accountName ?? '';
        if (name !== '') {
            const named = (context.accountsToCreate || []).find(account => account.name === name);
            if (!named) return null;
            return (named.exists ? accountCurrency(accounts, named.existingId) : null) || named.currency || null;
        }
        return accountCurrency(accounts, context.accountId ?? null);
    }

    showTransactionPreview(transactions, context = {}) {
        const tbody = document.querySelector('#preview-table tbody');
        if (!tbody) return;

        tbody.innerHTML = '';

        // The notes column earns its space only when something is mapped into
        // it — otherwise the step whose job is "check this before it is
        // written" gains an empty column for everyone (#340).
        const rows = (transactions || []).slice(0, 50);
        const showNotes = rows.some(transaction => (transaction.notes ?? '') !== '');
        const notesHeader = document.getElementById('preview-th-notes');
        if (notesHeader) notesHeader.style.display = showNotes ? '' : 'none';
        // The same for the payee: with Description mapped to a category
        // column, the payee is the only text that tells the rows apart (#399).
        const showPayee = rows.some(transaction => (transaction.vendor ?? '') !== '');
        const payeeHeader = document.getElementById('preview-th-payee');
        if (payeeHeader) payeeHeader.style.display = showPayee ? '' : 'none';

        if (!transactions || transactions.length === 0) {
            const row = document.createElement('tr');
            row.className = 'preview-empty';
            row.innerHTML = `<td colspan="7" style="text-align: center; padding: 20px;">${t('budget', 'No transactions to import')}</td>`;
            tbody.appendChild(row);
            document.getElementById('preview-info').textContent = t('budget', 'No transactions found');
            return;
        }

        rows.forEach((transaction) => {
            const row = document.createElement('tr');
            // Every amount arrives unsigned with the direction in `type`, so
            // reading the sign off the number showed an expense as income —
            // a file of nothing but "-91,29" previewed as all positive (#339).
            const magnitude = Math.abs(parseFloat(transaction.amount) || 0);
            const amount = transaction.type === 'debit' ? -magnitude : magnitude;
            const isDuplicate = transaction.isDuplicate || false;
            const billMatch = transaction.billMatch;
            let statusBadge = isDuplicate
                ? `<span class="status-badge status-error">${t('budget', 'Duplicate')}</span>`
                : `<span class="status-badge status-success">${t('budget', 'New')}</span>`;
            if (billMatch && !isDuplicate) {
                const name = dom.escapeHtml(billMatch.billName || '');
                statusBadge += billMatch.review
                    ? ` <span class="status-badge status-warning" title="${dom.escapeHtml(t('budget', 'Could be the payment of more than one bill'))}">${dom.escapeHtml(t('budget', 'Check bill'))}</span>`
                    : ` <span class="status-badge status-info" title="${name}">${dom.escapeHtml(t('budget', 'Bill: {name}', { name: billMatch.billName || '' }))}</span>`;
            }

            const notes = transaction.notes ?? '';
            const payee = transaction.vendor ?? '';
            row.innerHTML = `
                <td>${dom.escapeHtml(transaction.date || '')}</td>
                <td>${dom.escapeHtml(transaction.description || '')}</td>
                <td class="preview-payee" data-preview-cell="payee"${showPayee ? '' : ' style="display: none;"'} title="${dom.escapeHtml(payee)}">${dom.escapeHtml(payee)}</td>
                <td class="preview-notes"${showNotes ? '' : ' style="display: none;"'} title="${dom.escapeHtml(notes)}">${dom.escapeHtml(notes)}</td>
                <td data-preview-cell="amount" class="${amount < 0 ? 'negative' : 'positive'}">
                    ${this.formatCurrency(amount, this.previewRowCurrency(transaction, context))}
                </td>
                <td data-preview-cell="category" data-categorized="${this.previewRowCategorized(transaction) ? '1' : '0'}">${dom.escapeHtml(this.getCategoryLabel(transaction))}</td>
                <td>
                    ${statusBadge}
                </td>
            `;

            tbody.appendChild(row);
        });

        const totalValid = this.previewTotalValid || transactions.length;
        document.getElementById('preview-info').textContent =
            t('budget', 'Showing {shown} of {total}', { shown: Math.min(50, transactions.length), total: totalValid });
    }

    filterPreviewTransactions() {
        const showDuplicates = document.getElementById('show-duplicates')?.checked ?? true;
        const showUncategorized = document.getElementById('show-uncategorized')?.checked ?? true;
        const tbody = document.querySelector('#preview-table tbody');

        if (!tbody) return;

        // The "No transactions to import" row is not a transaction, and the
        // message above it stays as showTransactionPreview() wrote it
        if (tbody.querySelector('tr.preview-empty')) return;

        const rows = tbody.querySelectorAll('tr');
        let visibleCount = 0;

        rows.forEach(row => {
            const statusBadge = row.querySelector('.status-badge');
            // By cell name, not position: the notes column shifts the indexes.
            // Whether a category was set, not what the label says: a rule that
            // set none read "Rule: <name>" and stayed visible (#399).
            const isUncategorized = row.querySelector('[data-preview-cell="category"]')?.dataset.categorized === '0';

            const isDuplicate = statusBadge?.textContent?.trim() === t('budget', 'Duplicate');

            let shouldShow = true;

            if (isDuplicate && !showDuplicates) {
                shouldShow = false;
            }

            if (isUncategorized && !showUncategorized) {
                shouldShow = false;
            }

            if (shouldShow) {
                row.style.display = '';
                visibleCount++;
            } else {
                row.style.display = 'none';
            }
        });

        // Counted against the whole file: against the 50-row sample alone, a
        // 1000-line file read "Showing 50 of 50" under a Total of 1000. But
        // when a filter hides rows of a sample shorter than the file, the
        // count names the sample, or "3 of 1000" reads as if only 3 of the
        // 1000 lines pass (#399).
        const totalCount = Math.max(this.previewTotalValid || 0, rows.length);
        const filtered = visibleCount < rows.length && rows.length < totalCount;
        document.getElementById('preview-info').textContent = filtered
            ? t('budget', 'Showing {shown} of the first {sample} of {total} rows', { shown: visibleCount, sample: rows.length, total: totalCount })
            : t('budget', 'Showing {shown} of {total}', { shown: visibleCount, total: totalCount });
    }

    /**
     * Fill the destination-account select and label it for its role: the
     * account everything goes to, or — when the file carries its own account
     * column — only the account for rows whose account cell is blank (#333).
     *
     * @param {Array} accounts - As the accounts API returns them
     * @param {boolean} asFallback - True when an account column is mapped
     */
    populateImportAccountSelect(accounts, asFallback) {
        const select = document.getElementById('import-account');
        if (!select) return;
        this.importAccountOptional = asFallback;
        const current = select.value;
        select.innerHTML = `<option value="">${asFallback ? t('budget', 'Skip rows without an account') : t('budget', 'Select account…')}</option>`;
        importTargetAccounts(accounts).forEach(account => {
            const option = document.createElement('option');
            option.value = account.id;
            const accountNum = account.accountNumber ? ` - ${account.accountNumber}` : '';
            option.textContent = `${account.name} (${account.type}${accountNum})`;
            select.appendChild(option);
        });
        // A file opened from an import folder goes to that folder's account
        // unless something else was picked (#425)
        const preferred = current || String(this.currentImportData?.review?.accountId ?? '');
        if ([...select.options].some(o => o.value === preferred)) {
            select.value = preferred;
        }
        const label = document.querySelector('label[for="import-account"]');
        if (label) {
            label.textContent = asFallback
                ? t('budget', 'Account for rows without one:')
                : t('budget', 'Import to Account:');
        }
    }

    async loadAccountsForImport() {
        try {
            const accounts = await apiFetch('/apps/budget/api/accounts');
            this.availableAccounts = accounts;

            const singleAccountSection = document.getElementById('single-account-selection');
            const multiAccountSection = document.getElementById('multi-account-mapping');

            // Check if preset has accountColumn or manual mapping has account column
            const presetHasAccountColumn = this.selectedPreset && this.presets.find(p => p.id === this.selectedPreset)?.options?.accountColumn;
            const mapping = this.getCurrentMapping();
            const mappingHasAccountColumn = !!(mapping.account);

            if (presetHasAccountColumn || mappingHasAccountColumn) {
                // Accounts come from the file, but a row whose account cell is
                // blank still needs somewhere to go: the server files it under
                // the account chosen here, and drops it with a reason when
                // none is. This select used to be hidden outright in this
                // case, so that fallback could never be reached (#333).
                if (multiAccountSection) multiAccountSection.style.display = 'none';
                if (singleAccountSection) singleAccountSection.style.display = 'flex';
                this.populateImportAccountSelect(accounts, true);
                // Preview straight away; choosing a fallback re-runs it
                this.processImportData();
            } else if (this.sourceAccounts && this.sourceAccounts.length > 0) {
                // Show multi-account mapping UI
                if (singleAccountSection) singleAccountSection.style.display = 'none';
                if (multiAccountSection) multiAccountSection.style.display = 'block';

                this.renderAccountMappingUI(accounts);
            } else {
                // Show single account selection (for CSV)
                if (singleAccountSection) singleAccountSection.style.display = 'flex';
                if (multiAccountSection) multiAccountSection.style.display = 'none';
                this.populateImportAccountSelect(accounts, false);
                // A file opened from an import folder arrives with its
                // account chosen. The preview runs when an account is picked,
                // and nobody picks one here, so it is run now (#425)
                if (this.currentImportData?.review && document.getElementById('import-account')?.value) {
                    this.processImportData();
                }
            }
        } catch (error) {
            console.error('Failed to load accounts:', error);
        }
    }

    renderAccountMappingUI(accounts) {
        const container = document.getElementById('account-mapping-list');
        if (!container) return;

        // Show the saved-routing template bar for OFX/QIF.
        this.renderRoutingTemplateBar();

        container.innerHTML = '';

        // A file opened from an import folder goes to that folder's account,
        // whatever the account it names is called, as it would have done
        // unreviewed (#425). Not a file of several accounts (a current
        // account and a card, say), nor one in another currency: those are
        // mapped account by account, as any upload is. An account the file
        // has nothing for does not count (an OFX of every account at the
        // bank), nor one named again (a camt file's statement for each day)
        const targets = importTargetAccounts(accounts);
        const reviewed = targets.find(a => String(a.id) === String(this.currentImportData?.review?.accountId));
        const active = this.sourceAccounts.filter(source => source.transactionCount !== 0);
        const activeIds = new Set(active.map(source => String(source.accountId)));
        const fitsFolder = reviewed && activeIds.size === 1 && active.every(source => {
            const currency = String(source.currency || '').toUpperCase();
            return !currency || !reviewed.currency || currency === String(reviewed.currency).toUpperCase();
        });

        this.sourceAccounts.forEach(sourceAccount => {
            const row = document.createElement('div');
            row.className = 'account-mapping-row';
            row.dataset.sourceAccountId = sourceAccount.accountId;

            // Build details string
            const details = [];
            if (sourceAccount.type) details.push(sourceAccount.type);
            if (sourceAccount.currency) details.push(sourceAccount.currency);
            if (sourceAccount.transactionCount) details.push(n('budget', '%n transaction', '%n transactions', sourceAccount.transactionCount));
            if (sourceAccount.ledgerBalance !== null && sourceAccount.ledgerBalance !== undefined) {
                details.push(t('budget', 'Balance: {balance}', { balance: this.formatCurrency(sourceAccount.ledgerBalance, sourceAccount.currency || null) }, undefined, { escape: false }));
            }

            // Build account options HTML with auto-match selection
            const suggestedMatch = fitsFolder && activeIds.has(String(sourceAccount.accountId))
                ? reviewed.id
                : sourceAccount.suggestedMatch;
            let optionsHtml = `<option value="">${t('budget', 'Skip this account')}</option>`;
            targets.forEach(account => {
                const accountNum = account.accountNumber ? ` - ${account.accountNumber}` : '';
                const selected = suggestedMatch === account.id ? ' selected' : '';
                optionsHtml += `<option value="${account.id}"${selected}>${dom.escapeHtml(account.name)} (${account.type}${dom.escapeHtml(accountNum)})</option>`;
            });

            row.innerHTML = `
                <div class="source-account-info">
                    <span class="source-account-id">${dom.escapeHtml(sourceAccount.accountId)}</span>
                    <span class="source-account-details">${dom.escapeHtml(details.join(' • '))}</span>
                </div>
                <span class="mapping-arrow">→</span>
                <select class="destination-account-select" data-source-id="${dom.escapeHtml(sourceAccount.accountId)}" aria-label="${t('budget', 'Budget account for {account}', { account: sourceAccount.accountId })}">
                    ${optionsHtml}
                </select>
            `;

            container.appendChild(row);
        });

        // Add change listeners to trigger preview
        container.querySelectorAll('.destination-account-select').forEach(select => {
            select.addEventListener('change', () => {
                if (this.hasAnyAccountMapping()) {
                    this.processImportData();
                }
            });
        });

        // Auto-trigger preview if any accounts were auto-matched
        if (this.hasAnyAccountMapping()) {
            this.processImportData();
        }
    }

    hasAnyAccountMapping() {
        const selects = document.querySelectorAll('.destination-account-select');
        return Array.from(selects).some(select => select.value);
    }

    getAccountMapping() {
        const mapping = {};
        document.querySelectorAll('.destination-account-select').forEach(select => {
            if (select.value) {
                mapping[select.dataset.sourceId] = parseInt(select.value);
            }
        });
        return mapping;
    }

    /**
     * Name the rows behind one reason, capped so a file that fails wholesale
     * does not print three hundred numbers.
     *
     * @param {Array<number|string>} rows - Row numbers, as the server numbers them
     * @returns {string} Empty when the reason carries no rows
     */
    formatErrorRows(rows) {
        if (!rows || rows.length === 0) {
            return '';
        }
        const shown = rows.slice(0, 12).join(', ');
        return rows.length > 12
            ? t('budget', 'Rows {rows} and {count} more', { rows: shown, count: rows.length - 12 })
            : t('budget', 'Rows {rows}', { rows: shown });
    }

    /**
     * Say, before anything is written, which rows the import cannot take.
     *
     * The preview has always returned a reason per unusable row and only the
     * post-import modal ever read it, so the review step could show
     * "46 duplicates, 0 new" for a 75-row file and never mention the other 29
     * (#388). Nothing on the screen added up to the missing rows either: the
     * stats count what will import, not what won't.
     *
     * @param {Array<{row: number|string, error: string, reason?: string}>} errors - From the preview API
     * @param {number} totalRows - Rows in the file, for "29 of 75"
     */
    renderSkippedRowsWarning(errors, totalRows) {
        let container = document.getElementById('import-skipped-rows');

        if (!errors || errors.length === 0) {
            if (container) container.innerHTML = '';
            return;
        }

        if (!container) {
            const summarySection = document.querySelector('.import-summary');
            if (!summarySection) return;
            container = document.createElement('div');
            container.id = 'import-skipped-rows';
            // Above the stats, like the direction warnings: this decides
            // whether the mapping is finished, not how the result looks.
            summarySection.prepend(container);
        }

        const groups = groupImportErrors(errors);
        const headline = totalRows
            ? t('budget', '{skipped} of {total} rows will not be imported', {
                skipped: errors.length,
                total: totalRows,
            })
            : n('budget', '%n row will not be imported', '%n rows will not be imported', errors.length);

        // Only offer the fallback when it is the thing that would help. A row
        // dropped for an unreadable date is not fixed by choosing an account.
        const hint = groups.some(group => group.reason === 'no-account')
            ? t('budget', 'Those rows have no account of their own. Pick one under "Account for rows without one" below and they will be imported into it.')
            : '';

        container.innerHTML = `<div class="import-skipped-warning">
            <span class="icon-error" aria-hidden="true"></span>
            <div>
                <strong>${dom.escapeHtml(headline)}</strong>
                <ul>
                    ${groups.map(group => `<li>
                        <span>${dom.escapeHtml(group.message)}</span>
                        <span class="import-skipped-rows-list">${dom.escapeHtml(this.formatErrorRows(group.rows))}</span>
                    </li>`).join('')}
                </ul>
                ${hint ? `<p>${dom.escapeHtml(hint)}</p>` : ''}
            </div>
        </div>`;
    }

    /**
     * Say which rows are about to be imported with no description.
     *
     * Description is a required mapping, however nothing checked the cells
     * under it. A Nextcloud Tables export left the Description cell out of five
     * rows in six, the reporter's rules all match on the description, and the
     * review step showed those rows as uncategorized without saying why (#388).
     * The rows still import, so this is a warning and not a skipped-rows error.
     *
     * @param {Array<number|string>} rows - Row numbers, as the server numbers them
     * @param {number} total - Rows the preview lists, for "5 of 6"
     */
    renderBlankDescriptionWarning(rows, total) {
        let container = document.getElementById('import-blank-descriptions');

        if (!rows || rows.length === 0) {
            if (container) container.innerHTML = '';
            return;
        }

        if (!container) {
            const summarySection = document.querySelector('.import-summary');
            if (!summarySection) return;
            container = document.createElement('div');
            container.id = 'import-blank-descriptions';
            // Above the stats, like the other warnings.
            summarySection.prepend(container);
        }

        const headline = total
            ? t('budget', '{blank} of {total} rows have no description', { blank: rows.length, total })
            : n('budget', '%n row has no description', '%n rows have no description', rows.length);
        const context = t('budget', 'The column mapped to Description is empty on those rows. They will still be imported, however import rules that match on the description cannot categorize them. If the cells should not be empty, check the file before importing.');

        container.innerHTML = `<div class="import-direction-warning">
            <span class="icon-error" aria-hidden="true"></span>
            <div>
                <strong>${dom.escapeHtml(headline)}</strong>
                <p>${dom.escapeHtml(context)}</p>
                <p class="import-skipped-rows-list">${dom.escapeHtml(this.formatErrorRows(rows))}</p>
            </div>
        </div>`;
    }

    /**
     * Show why rows did not import, grouped by reason.
     *
     * One file usually fails one way, so fourteen identical messages are one
     * line with the row numbers behind it rather than fourteen lines.
     *
     * @param {Array<{row: number|string, error: string}>} errors - From the import API
     */
    showImportErrors(errors) {
        document.getElementById('import-errors-modal')?.remove();

        const total = errors.length;
        const groups = groupImportErrors(errors);
        const rowsLabel = (rows) => this.formatErrorRows(rows);

        const modal = document.createElement('div');
        modal.id = 'import-errors-modal';
        modal.className = 'budget-modal-overlay';
        modal.innerHTML = `
            <div class="budget-modal" style="max-width: 640px;">
                <div class="budget-modal-header">
                    <h2>${n('budget', '%n row was not imported', '%n rows were not imported', total)}</h2>
                    <button class="close-btn" title="${t('budget', 'Close')}" aria-label="${t('budget', 'Close')}">&times;</button>
                </div>
                <div class="budget-modal-body">
                    <ul style="margin: 0; padding-left: 1.2em;">
                        ${groups.map(group => `
                            <li style="margin-bottom: 0.6em;">
                                <div>${dom.escapeHtml(group.message)}</div>
                                <div style="opacity: 0.7; font-size: 0.9em;">${dom.escapeHtml(rowsLabel(group.rows))}</div>
                            </li>
                        `).join('')}
                    </ul>
                </div>
                <div class="budget-modal-footer">
                    <button class="confirm-btn primary">${t('budget', 'Close')}</button>
                </div>
            </div>
        `;
        document.body.appendChild(modal);

        const close = () => modal.remove();
        modal.querySelector('.close-btn').addEventListener('click', close);
        modal.querySelector('.confirm-btn').addEventListener('click', close);
        modal.addEventListener('click', (event) => {
            if (event.target === modal) {
                close();
            }
        });
    }

    async executeImport() {
        if (!this.currentImportData?.fileId) {
            showError(t('budget', 'No file data available'));
            return;
        }

        const mapping = this.getCurrentMapping();
        const isMultiAccount = this.sourceAccounts && this.sourceAccounts.length > 0;

        // Build request body based on import type. Duplicates are skipped
        // unless the user explicitly opted in — "Show duplicates" is only a
        // display filter and must not decide what gets imported (#327).
        const requestBody = {
            fileId: this.currentImportData.fileId,
            mapping: mapping,
            skipDuplicates: !(document.getElementById('import-duplicates')?.checked ?? false),
            // The box was ignored and rules always ran (T3-9). A template's
            // own choice is already in it, set when the template was picked.
            applyRules: this.applyRulesChosen(),
            delimiter: document.getElementById('csv-delimiter')?.value || ',',
            // Whatever the mapping screen was decoded with must be what gets
            // parsed and imported, or the preview lies about the result (#371)
            encoding: this.currentImportData.encoding || null
        };

        // Include preset ID if selected
        if (this.selectedPreset) {
            requestBody.presetId = this.selectedPreset;
        }

        // Include saved template ID if selected (server resolves the mapping/routing)
        if (this.selectedTemplate) {
            requestBody.templateId = this.selectedTemplate;
        }

        // Check if preset has accountColumn or manual mapping has account column
        const presetHasAccountColumn = this.selectedPreset && this.presets.find(p => p.id === this.selectedPreset)?.options?.accountColumn;
        const mappingHasAccountColumn = !!(mapping.account);

        if (isMultiAccount) {
            const accountMapping = this.getAccountMapping();
            if (Object.keys(accountMapping).length === 0) {
                showWarning(t('budget', 'Please map at least one account'));
                return;
            }
            requestBody.accountMapping = accountMapping;
        } else if (!presetHasAccountColumn && !mappingHasAccountColumn) {
            const accountId = document.getElementById('import-account').value;
            if (!accountId) {
                showWarning(t('budget', 'Please select an account'));
                return;
            }
            requestBody.accountId = parseInt(accountId);
        } else {
            // Account column mapped: optional fallback for blank cells (#333)
            const fallbackId = document.getElementById('import-account')?.value;
            if (fallbackId) requestBody.accountId = parseInt(fallbackId);
        }

        // Show loading state on import button
        const importBtn = document.getElementById('import-btn');
        const originalText = importBtn.textContent;
        importBtn.disabled = true;
        importBtn.textContent = t('budget', 'Importing…');

        try {
            const response = await apiFetch('/apps/budget/api/import/process', {
                method: 'POST',
                body: requestBody,
                errorMessage: t('budget', 'Import failed'),
                responseType: 'response',
            });

            const responseText = await response.text();
            let result;
            try {
                result = JSON.parse(responseText);
            } catch (parseError) {
                console.error('Server response:', responseText);
                throw new Error(t('budget', 'Server error ({status}): Invalid response', { status: response.status }));
            }

            showSuccess(this.importResultMessage(result));
            if (result.billsMarkedPaid > 0) {
                showSuccess(n(
                    'budget',
                    '%n bill was automatically marked as paid from matching transactions',
                    '%n bills were automatically marked as paid from matching transactions',
                    result.billsMarkedPaid
                ));
            }
            if (result.billsToReview > 0) {
                showInfo(n(
                    'budget',
                    '%n row could be the payment of more than one bill and was imported without one. Match it from Find Duplicates on the Transactions page, or with Link to bill in its menu.',
                    '%n rows could be the payment of more than one bill and were imported without one. Match them from Find Duplicates on the Transactions page, or with Link to bill in their menu.',
                    result.billsToReview
                ));
            }
            if (result.errors && result.errors.length > 0) {
                // Partial failure (e.g. a mapped destination account was
                // deleted) — must not masquerade as a full success. The
                // server sends a reason per row and this used to throw
                // them away and point at nextcloud.log, which in #333 was
                // a log the reporter could not read: 14 of 27 rows dropped
                // and no way to find out why.
                this.showImportErrors(result.errors);
                console.warn('Import errors:', result.errors);
            }
            if (result.transfersLinked > 0) {
                showInfo(n(
                    'budget',
                    '%n transfer between your accounts was linked',
                    '%n transfers between your accounts were linked',
                    result.transfersLinked
                ));
            }
            if (result.categoriesCreated && result.categoriesCreated > 0) {
                showInfo(n('budget', 'Import complete. %n category created — it may take a moment to appear.', 'Import complete. %n categories created — they may take a moment to appear.', result.categoriesCreated));
            }
            const review = this.currentImportData?.review;
            this.resetImportWizard();
            await this.finishReviewedFile(review, result);
            this.loadTransactions();
            this.app.loadAccounts();

            // Auto-match transfers in the background
            this.autoMatchTransfers(result.transactionIds);
        } catch (error) {
            console.error('Failed to execute import:', error);
            showError(t('budget', 'Failed to import transactions: {message}', { message: error.message }));
        } finally {
            // Restore button state
            importBtn.disabled = false;
            importBtn.textContent = originalText;
        }
    }

    /**
     * Pair up transfers among the rows just imported. Their other halves can
     * be anywhere, but the search starts from these alone: sweeping the
     * whole ledger linked unrelated rows of the same amount the moment
     * anything was imported.
     */
    async autoMatchTransfers(transactionIds) {
        if (!Array.isArray(transactionIds) || transactionIds.length === 0) {
            return;
        }
        try {
            const result = await apiFetch('/apps/budget/api/transactions/bulk-match', {
                method: 'POST',
                body: { dateWindow: 3, transactionIds },
            }).catch(() => null);

            if (result) {
                const matched = result.autoMatched?.length || 0;
                if (matched > 0) {
                    showSuccess(t('budget', 'Auto-linked {count} transfer pairs', { count: matched }));
                    this.loadTransactions();
                    this.app.loadAccounts();
                }
            }
        } catch (error) {
            // Silent failure — auto-matching is best-effort
            console.error('Auto-match transfers failed:', error);
        }
    }

    cancelImport() {
        this.resetImportWizard();
    }

    resetImportWizard() {
        this.currentImportStep = 1;
        this.currentImportData = null;
        this.processedTransactions = null;
        this.sourceAccounts = [];
        this.importFormat = null;
        this.selectedPreset = null;
        this.selectedTemplate = null;
        this.previewTotalValid = 0;
        this.pendingPreset = null;

        this.setImportStep(1);

        document.querySelectorAll('.import-switch-app').forEach(b => b.setAttribute('aria-pressed', 'false'));
        const switchStatus = document.getElementById('import-switch-selected');
        if (switchStatus) switchStatus.hidden = true;
        const presetDetected = document.getElementById('preset-detected');
        if (presetDetected) presetDetected.hidden = true;

        // Reset preset selector
        const presetSelect = document.getElementById('import-preset');
        if (presetSelect) presetSelect.value = '';
        const presetDesc = document.getElementById('preset-description');
        if (presetDesc) presetDesc.style.display = 'none';

        // The encoding picker belongs to one file — hide it and drop its
        // options, or the next upload starts out claiming the last one's
        const encodingGroup = document.getElementById('import-encoding-options');
        if (encodingGroup) encodingGroup.style.display = 'none';
        const encodingSelect = document.getElementById('import-encoding');
        if (encodingSelect) encodingSelect.value = '';
        const categoriesContainer = document.getElementById('categories-to-create');
        if (categoriesContainer) categoriesContainer.innerHTML = '';

        // Clear form fields
        document.getElementById('import-file-input').value = '';
        document.querySelectorAll('#import-step-2 select').forEach(select => {
            select.selectedIndex = 0;
        });

        // Restore the full field set, or the next CSV import inherits the
        // reduced OFX/QIF one (#338)
        this.applyFormatFieldVisibility(null);

        // Importing duplicates is a per-import opt-in — never carry it over
        const importDuplicates = document.getElementById('import-duplicates');
        if (importDuplicates) importDuplicates.checked = false;

        // A header row is the default assumption for a fresh, template-less upload
        const skipFirstRow = document.getElementById('skip-first-row');
        if (skipFirstRow) skipFirstRow.checked = true;

        // Reset account selection UI
        const singleAccountSection = document.getElementById('single-account-selection');
        const multiAccountSection = document.getElementById('multi-account-mapping');
        if (singleAccountSection) singleAccountSection.style.display = 'flex';
        if (multiAccountSection) multiAccountSection.style.display = 'none';

        // Clear preview tables
        const mappingPreviewBody = document.querySelector('#mapping-preview-table tbody');
        const previewTableBody = document.querySelector('#preview-table tbody');
        const accountMappingList = document.getElementById('account-mapping-list');
        if (mappingPreviewBody) mappingPreviewBody.innerHTML = '';
        if (previewTableBody) previewTableBody.innerHTML = '';
        if (accountMappingList) accountMappingList.innerHTML = '';
    }

    // Import History Management
    async loadImportHistory() {
        try {
            const history = await apiFetch('/apps/budget/api/import/history');
            this.importHistory = Array.isArray(history) ? history : [];
            this.renderImportHistory(this.importHistory);
        } catch (error) {
            console.error('Failed to load import history:', error);
        }
    }

    /**
     * One row per import batch as the server groups them
     * (TransactionMapper::getRecentImports): the account, when it was
     * imported, how many transactions and the dates they span. The server
     * keeps no file name or status for a batch, so there are none to show.
     *
     * @param {Array<{account_name: string, count: number|string, min_date: string, max_date: string, imported_at: string}>} history
     */
    renderImportHistory(history) {
        const tbody = document.querySelector('#history-table tbody');
        if (!tbody) return;

        if (!history || history.length === 0) {
            tbody.innerHTML = `<tr><td colspan="4" class="empty-state-small">${t('budget', 'No recent imports')}</td></tr>`;
            return;
        }

        const day = (value) => (value ? this.formatDate(String(value).slice(0, 10)) : '');

        tbody.innerHTML = history.map(item => {
            const first = day(item.min_date);
            const last = day(item.max_date);
            const range = first && last && first !== last
                ? t('budget', '{start} to {end}', { start: first, end: last })
                : (first || last);
            return `
                <tr>
                    <td>${dom.escapeHtml(day(item.imported_at))}</td>
                    <td>${dom.escapeHtml(item.account_name || '')}</td>
                    <td>${parseInt(item.count, 10) || 0}</td>
                    <td>${dom.escapeHtml(range)}</td>
                </tr>
            `;
        }).join('');
    }

    formatFileSize(bytes) {
        if (bytes === 0) return t('budget', '0 Bytes');
        const k = 1024;
        const sizes = [t('budget', 'Bytes'), t('budget', 'KB'), t('budget', 'MB'), t('budget', 'GB')];
        const i = Math.floor(Math.log(bytes) / Math.log(k));
        return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
    }
}
