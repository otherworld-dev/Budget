/**
 * Where the Money Flow report puts its categories (#519): a lane each with
 * room for the name, in the order chosen, with no bands crossing.
 */
import { describe, it, expect, vi } from 'vitest';

vi.mock('@nextcloud/l10n', () => ({ translate: (_app, text) => text }));

import { layoutMoneyFlow } from '../../src/modules/reports/moneyFlowLayout.js';
import { CENTER_KEY, SURPLUS_KEY } from '../../src/modules/reports/moneyFlow.js';

const flows = [
    { from: 'in:1', to: CENTER_KEY, flow: 900 },
    { from: 'in:2', to: CENTER_KEY, flow: 100 },
    { from: CENTER_KEY, to: 'out:small', flow: 50 },
    { from: CENTER_KEY, to: 'out:home', flow: 600 },
    { from: 'out:home', to: 'out:power', flow: 100 },
    { from: 'out:home', to: 'out:rent', flow: 500 },
    { from: CENTER_KEY, to: SURPLUS_KEY, flow: 350 },
];
const labels = {
    'in:1': 'Salary', 'in:2': 'Bank', 'out:small': 'Apples', 'out:home': 'Home',
    'out:power': 'Power', 'out:rent': 'Rent', [SURPLUS_KEY]: 'Surplus', [CENTER_KEY]: 'Cash Flow',
};
const amount = (key) => (flows.find(f => f.to === key) || flows.find(f => f.from === key)).flow;
const sorted = (layout, keys) => [...keys].sort((a, b) => layout.y[a] - layout.y[b]);

describe('layoutMoneyFlow', () => {
    it('puts the largest first, with the surplus at the end', () => {
        const layout = layoutMoneyFlow(flows, { labels });
        expect(sorted(layout, ['in:2', 'in:1'])).toEqual(['in:1', 'in:2']);
        expect(sorted(layout, [SURPLUS_KEY, 'out:small', 'out:home'])).toEqual(['out:home', 'out:small', SURPLUS_KEY]);
        expect(sorted(layout, ['out:power', 'out:rent'])).toEqual(['out:rent', 'out:power']);
    });

    it('sorts by name when asked to', () => {
        const layout = layoutMoneyFlow(flows, { labels, order: 'alpha' });
        expect(sorted(layout, ['in:1', 'in:2'])).toEqual(['in:2', 'in:1']);
        expect(sorted(layout, [SURPLUS_KEY, 'out:small', 'out:home'])).toEqual(['out:small', 'out:home', SURPLUS_KEY]);
        expect(sorted(layout, ['out:power', 'out:rent'])).toEqual(['out:power', 'out:rent']);
    });

    it('leaves every name its own space, however many categories there are', () => {
        const many = [{ from: 'in:1', to: CENTER_KEY, flow: 100000 }];
        const names = { 'in:1': 'Salary' };
        for (let i = 0; i < 80; i++) {
            many.push({ from: CENTER_KEY, to: `out:${i}`, flow: i === 0 ? 99000 : 1 });
            names[`out:${i}`] = `Category ${i}`;
        }
        ['compact', 'normal', 'wide'].forEach(spacing => {
            const layout = layoutMoneyFlow(many, { labels: names, spacing });
            const middles = many.slice(1).map(f => layout.y[f.to] + f.flow * layout.scale / 2).sort((a, b) => a - b);
            middles.slice(1).forEach((y, i) => expect(y - middles[i]).toBeGreaterThanOrEqual(16));
            expect(middles.at(-1)).toBeLessThan(layout.height);
        });
    });

    it('keeps subcategories in the lane of their parent, so bands do not cross', () => {
        const layout = layoutMoneyFlow(flows, { labels });
        expect(layout.y['out:small']).toBeGreaterThan(layout.y['out:power'] + amount('out:power') * layout.scale);
        expect(layout.y['out:small']).toBeGreaterThan(layout.y['out:home'] + amount('out:home') * layout.scale);
    });

    it('fills the height it is given when there is little to show, and no more', () => {
        const layout = layoutMoneyFlow(flows, { labels, minHeight: 900 });
        expect(layout.height).toBeGreaterThan(800);
        expect(layout.height).toBeLessThanOrEqual(900);
    });

    it('scales everything with the zoom', () => {
        const one = layoutMoneyFlow(flows, { labels });
        const two = layoutMoneyFlow(flows, { labels, zoom: 2 });
        expect(two.height).toBeCloseTo(one.height * 2);
        expect(two.scale).toBeCloseTo(one.scale * 2);
        expect(two.y['out:rent']).toBeCloseTo(one.y['out:rent'] * 2);
    });

    it('counts the columns, and copes with one side missing', () => {
        expect(layoutMoneyFlow(flows, { labels }).columns).toBe(4);
        expect(layoutMoneyFlow(flows.slice(0, 2), { labels }).columns).toBe(2);
        expect(layoutMoneyFlow([flows[2]], { labels }).columns).toBe(2);
    });
});
