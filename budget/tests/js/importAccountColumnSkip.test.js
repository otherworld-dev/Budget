/**
 * With an account column mapped, "Skip rows without an account" left the
 * preview as it was, so rows about to be skipped were still listed as new.
 */

import { describe, it, expect, vi } from 'vitest';

vi.mock('@nextcloud/l10n', () => ({
    translate: (_app, text) => text,
    translatePlural: (_app, singular) => singular,
}));

import ImportModule from '../../src/modules/import/ImportModule.js';

function pickNoAccount(hasAccountColumn) {
    document.body.innerHTML = '<select id="import-account"></select>';
    const mod = new ImportModule({ settings: {}, accounts: [] });
    mod.processImportData = vi.fn();
    mod.setupImportEventListeners();
    mod.currentImportStep = 3;
    mod.populateImportAccountSelect([{ id: 4, name: 'Current', type: 'checking' }], hasAccountColumn);
    const select = document.getElementById('import-account');
    select.value = '4';
    select.dispatchEvent(new Event('change'));
    mod.processImportData.mockClear();
    select.value = '';
    select.dispatchEvent(new Event('change'));
    return mod.processImportData.mock.calls.length;
}

describe('no account chosen for the import', () => {
    it('previews again when rows can be without one', () => {
        expect(pickNoAccount(true)).toBe(1);
    });

    it('does not when the file has no accounts of its own', () => {
        expect(pickNoAccount(false)).toBe(0);
    });
});
