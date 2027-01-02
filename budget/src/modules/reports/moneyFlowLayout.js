/**
 * Where everything goes in the Money Flow (Sankey) report (#519).
 *
 * The chart library gives every chart the same height and squeezes the gaps
 * to fit, so the names run into each other once there are more than a few
 * categories. Here each category gets a lane with room for its name, and the
 * chart is as tall as its lanes need. A parent's lane is the one its
 * subcategories share, and every band runs from one column to the next, so
 * no two of them cross.
 */
import { SankeyController } from 'chartjs-chart-sankey';
import { CENTER_KEY, SURPLUS_KEY, DEFICIT_KEY } from './moneyFlow.js';

/** Height of the thickest column's bands together, before gaps, at 100% */
const FLOW_HEIGHT = 320;
/** Room for one line of text, at 100% */
const LABEL_HEIGHT = 16;
/** Gap between two categories, at 100% */
export const SPACINGS = { compact: 4, normal: 12, wide: 28 };
export const ZOOM = { min: 0.5, max: 3, step: 0.25 };

const LAST = new Set([SURPLUS_KEY, DEFICIT_KEY]);

/**
 * @param {Array<{from:string, to:string, flow:number}>} flows a tree on each
 *   side of the center node, as buildMoneyFlows() makes them
 * @param {{labels: Record<string,string>, order?: string, spacing?: string, zoom?: number, minHeight?: number}} options
 *   order: 'amount' (largest first) or 'alpha'; minHeight: what the chart
 *   fills at 100% when its categories need less
 * @returns {{height:number, scale:number, columns:number, y:Record<string,number>}}
 *   height in pixels, scale in pixels per unit of money, and the top of each
 *   node in pixels
 */
export function layoutMoneyFlow(flows, { labels, order = 'amount', spacing = 'normal', zoom = 1, minHeight = 0 }) {
    const gap = SPACINGS[spacing] ?? SPACINGS.normal;
    const amounts = new Map();
    const incoming = [];
    const children = new Map();
    flows.forEach(({ from, to, flow }) => {
        if (to === CENTER_KEY) {
            incoming.push(from);
            amounts.set(from, flow);
            return;
        }
        amounts.set(to, flow);
        if (!children.has(from)) children.set(from, []);
        children.get(from).push(to);
    });
    const sum = (keys) => keys.reduce((total, key) => total + amounts.get(key), 0);
    const outgoing = children.get(CENTER_KEY) || [];
    const centerAmount = Math.max(sum(incoming), sum(outgoing));

    const compare = (a, b) => {
        if (LAST.has(a) !== LAST.has(b)) return LAST.has(a) ? 1 : -1;
        const byName = String(labels[a]).localeCompare(String(labels[b]));
        return order === 'alpha' ? byName : (amounts.get(b) - amounts.get(a)) || byName;
    };
    incoming.sort(compare);
    children.forEach(keys => keys.sort(compare));

    const place = (flowHeight) => {
        const scale = centerAmount > 0 ? flowHeight / centerAmount : 1;
        const bar = (key) => amounts.get(key) * scale;
        const lanes = new Map();
        const laneOf = (key) => {
            const below = (children.get(key) || []).reduce((total, child) => total + laneOf(child), 0);
            const lane = Math.max(bar(key) + gap, LABEL_HEIGHT + gap, below);
            lanes.set(key, lane);
            return lane;
        };
        const total = (keys) => keys.reduce((height, key) => height + laneOf(key), 0);
        const left = total(incoming);
        const right = total(outgoing);
        const height = Math.max(left, right, centerAmount * scale);

        const y = { [CENTER_KEY]: (height - centerAmount * scale) / 2 };
        const stack = (keys, top) => keys.forEach(key => {
            const lane = lanes.get(key);
            y[key] = top + (lane - bar(key)) / 2;
            const below = children.get(key) || [];
            stack(below, top + (lane - below.reduce((used, child) => used + lanes.get(child), 0)) / 2);
            top += lane;
        });
        stack(incoming, (height - left) / 2);
        stack(outgoing, (height - right) / 2);
        return { height, scale, y };
    };

    let placed = place(FLOW_HEIGHT);
    // Lanes grow by no more than the bands do, so this never overshoots
    if (placed.height < minHeight) placed = place(FLOW_HEIGHT + minHeight - placed.height);

    const depth = (key) => 1 + Math.max(0, ...(children.get(key) || []).map(depth));
    Object.keys(placed.y).forEach(key => { placed.y[key] *= zoom; });
    return {
        height: placed.height * zoom,
        scale: placed.scale * zoom,
        columns: depth(CENTER_KEY) + (incoming.length ? 1 : 0),
        y: placed.y,
    };
}

/** The library's Sankey chart, with its nodes where layoutMoneyFlow() put them. */
export class MoneyFlowController extends SankeyController {
    parseObjectData(meta, data, start, count) {
        const layout = this.options.moneyFlowLayout;
        const parsed = super.parseObjectData(meta, data, start, count);
        if (!layout) return parsed;

        const tops = layout.y;
        this._nodes.forEach(node => {
            node.y = tops[node.key] / layout.scale;
            [node.from, node.to].forEach(links => {
                let used = 0;
                links.sort((a, b) => tops[a.key] - tops[b.key]).forEach(link => {
                    link.addY = used;
                    used += link.flow;
                });
            });
        });
        this._maxY = layout.height / layout.scale;

        const top = (node, links, key) => node.y + links.find(link => link.key === key).addY;
        parsed.forEach(flow => {
            const { from, to } = flow._custom;
            flow.y = top(from, from.to, to.key);
            flow._custom.y = top(to, to.from, from.key);
        });
        return parsed;
    }
}
MoneyFlowController.id = 'moneyFlow';
MoneyFlowController.descriptors = {
    ...SankeyController.descriptors,
    moneyFlowLayout: { _scriptable: false, _indexable: false },
};
