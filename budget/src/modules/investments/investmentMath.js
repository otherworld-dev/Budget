/**
 * The bits of the Investments page that can be worked out without the page
 * (#500). Real figures all come from the server; the total shown while a
 * trade is typed in is only a preview of what it will book.
 */
import { translate as t } from '@nextcloud/l10n';

/** For translated text the page escapes itself, or sets as plain text */
export const AS_TEXT = { escape: false, sanitize: false };

export function typeLabel(type) {
    return {
        buy: t('budget', 'Buy'),
        sell: t('budget', 'Sell'),
        dividend: t('budget', 'Dividend'),
        fee: t('budget', 'Fee'),
        split: t('budget', 'Stock split'),
    }[type] || t('budget', 'Unknown');
}

/** Which boxes of the transaction dialog a type uses. */
export function fieldsFor(type) {
    const trade = type === 'buy' || type === 'sell';
    return {
        quantity: trade,
        price: trade,
        fees: trade,
        tax: trade || type === 'dividend',
        amount: type === 'dividend' || type === 'fee',
        ratio: type === 'split',
        cash: type !== 'split',
        // A custody fee is usually for the whole portfolio
        securityOptional: type === 'fee',
    };
}

/**
 * What a typed-in transaction does to the cash account, negative for money
 * out. Null while something it needs is missing.
 *
 * @param {object} data form values, as text
 * @returns {number|null}
 */
export function cashPreview(data) {
    const number = value => (value === '' || value === null || value === undefined ? 0 : Number(value));
    const has = value => value !== '' && value !== null && value !== undefined && Number.isFinite(Number(value));
    const fees = number(data.fees);
    const tax = number(data.tax);
    switch (data.type) {
    case 'buy':
        return has(data.quantity) && has(data.price) ? -(data.quantity * data.price + fees + tax) : null;
    case 'sell':
        return has(data.quantity) && has(data.price) ? data.quantity * data.price - fees - tax : null;
    case 'dividend':
        return has(data.amount) ? data.amount - tax : null;
    case 'fee':
        return has(data.amount) ? -data.amount : null;
    default:
        return null;
    }
}

/**
 * A quantity or a price as the user writes numbers, without the trailing
 * zeros the server sends. Works on the text, so no digit is lost.
 *
 * @param {string|null} value plain decimal text
 * @param {object} settings
 * @param {number} [minDecimals=0] decimals kept even when they are zero
 * @returns {string}
 */
export function formatUnits(value, settings, minDecimals = 0) {
    if (value === null || value === undefined || value === '') {
        return '--';
    }
    const text = String(value);
    const negative = text.startsWith('-');
    const [whole, rest = ''] = text.replace('-', '').split('.');
    const fraction = rest.replace(/0+$/, '').padEnd(minDecimals, '0');
    const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, settings?.number_format_thousands_sep ?? ',');
    return (negative ? '-' : '') + grouped + (fraction ? (settings?.number_format_decimal_sep || '.') + fraction : '');
}

/** Plain text for an edit box: no trailing zeros, always a dot. */
export function forInput(value) {
    if (value === null || value === undefined || value === '') {
        return '';
    }
    const text = String(value);
    return text.includes('.') ? text.replace(/\.?0+$/, '') : text;
}

/** The gain as a percentage of what was paid, or null when nothing was. */
export function gainPercent(gain, cost) {
    return Number(cost) > 0 ? (Number(gain) / Number(cost)) * 100 : null;
}

/**
 * What the dialog offers to do about the cash.
 *
 * @param {object|null} entry the transaction being edited, null for a new one
 * @returns {Array<{mode: string, label: string}>} the first is the default
 */
export function cashChoices(entry) {
    if (entry?.transactionId) {
        return entry.cashCreated
            ? [
                { mode: 'keep', label: t('budget', 'Keep the cash transaction, and change it with this one') },
                { mode: 'none', label: t('budget', 'Delete the cash transaction') },
                { mode: 'link', label: t('budget', 'Delete it and link one that is already in the account') },
            ]
            : [
                { mode: 'keep', label: t('budget', 'Keep the linked transaction') },
                { mode: 'none', label: t('budget', 'Remove the link') },
                { mode: 'link', label: t('budget', 'Link another transaction') },
            ];
    }
    return [
        { mode: 'none', label: t('budget', 'Do nothing in the cash account') },
        { mode: 'create', label: t('budget', 'Add a matching transaction to it') },
        { mode: 'link', label: t('budget', 'Link one that is already there') },
    ];
}
