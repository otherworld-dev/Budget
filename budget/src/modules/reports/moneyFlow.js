/**
 * Pure data transform for the Money Flow (Sankey) report (#366).
 *
 * Turns the period's income and expenses by category into a flow graph a
 * Sankey chart can render directly, Firefly III cashflow style: income
 * categories on the left flow into a central "Cash Flow" node, which fans
 * back out on the right into expense parent categories and further into the
 * subcategories below them that were spent in, however deep. Money with no
 * category is a band of its own. The gap between income and expenses
 * becomes a Surplus node (income > expenses, flowing out of center) or a
 * Deficit node (expenses > income, flowing into center).
 *
 * No DOM, no Chart.js here -- ReportsModule.js owns fetching and rendering.
 */
import { translate as t } from '@nextcloud/l10n';
import { semanticColour } from '../../utils/amountColours.js';
import { roundMoney } from '../../utils/money.js';

export const CENTER_KEY = 'center';
export const SURPLUS_KEY = 'surplus';
export const DEFICIT_KEY = 'deficit';

// Functions, not constants: the colour scheme can change after this module loads.
const defaultIncomeColor = () => semanticColour('positive', '#2e7d32');  // matches the green used for income elsewhere in Reports
const defaultExpenseColor = () => semanticColour('negative', '#c62828'); // matches the red used for expenses elsewhere in Reports
const surplusColor = () => semanticColour('positive', '#2e7d32');
const deficitColor = () => semanticColour('negative', '#c62828');
const UNCATEGORISED_COLOR = '#9e9e9e';
const CENTER_COLOR = '#2196f3';          // matches the blue used for the net cash-flow line

/**
 * Netted "spent" values can be negative when refunds outweighed spending in
 * the period; that's not a flow in the diagram, so treat it as zero.
 * @param {number|string} value
 * @returns {number}
 */
function clampSpent(value) {
    const amount = parseFloat(value);
    if (!Number.isFinite(amount) || amount <= 0) return 0;
    return amount;
}

/**
 * Walk parentId links up to the top-level ancestor. Guards against a cycle
 * (shouldn't happen, but a pure function should never loop forever on bad data).
 * @param {object} category
 * @param {Map<number, object>} categoriesById
 * @returns {object}
 */
function topLevelAncestor(category, categoriesById) {
    let current = category;
    const seen = new Set();
    while (current.parentId != null && !seen.has(current.id)) {
        seen.add(current.id);
        const parent = categoriesById.get(current.parentId);
        if (!parent) break;
        current = parent;
    }
    return current;
}

/**
 * The two sides of the diagram from the Income & Expenses report, which
 * counts exactly what Cash Flow counts, so the surplus is the same. What came
 * back to an expense category is taken off its spending, and the other way
 * round for income. Two kinds of row are marked `own`, to stand alone on the
 * side they are given: a category that got more back than it cost, and one
 * the viewer can't see (another user's, in a shared account).
 *
 * @param {{income?: {data?: Array}, expenses?: {data?: Array}}} report
 * @param {Array<{id:number, type:string}>} categories
 * @returns {{income: Array<object>, expenses: Array<object>}}
 */
export function moneyFlowRows(report, categories) {
    const types = new Map((categories || []).map(cat => [cat.id, cat.type]));
    const nets = new Map(); // category id -> what came in less what went out
    const income = [];
    const expenses = [];
    const read = (rows, side, sign) => (rows || []).forEach(row => {
        const amount = parseFloat(row.total) || 0;
        if (row.uncategorized) {
            side.push({ uncategorized: true, spent: amount });
            return;
        }
        const id = Number(row.id);
        const net = nets.get(id) || { name: row.name, color: row.color, amount: 0 };
        net.amount += sign * amount;
        nets.set(id, net);
    });
    read(report?.income?.data, income, 1);
    read(report?.expenses?.data, expenses, -1);

    nets.forEach(({ name, color, amount }, categoryId) => {
        const net = roundMoney(amount, 8);
        if (net === 0) return;
        const own = types.get(categoryId) !== (net > 0 ? 'income' : 'expense');
        (net > 0 ? income : expenses).push({ categoryId, spent: Math.abs(net), name, color, ...(own ? { own } : {}) });
    });
    return { income, expenses };
}

/**
 * @param {Array<{categoryId:number, spent:number|string, name?:string, color?:string|null, own?:boolean, uncategorized?:boolean}>} incomeRows
 *   What came in, by category (moneyFlowRows()).
 * @param {Array<{categoryId:number, spent:number|string, name?:string, color?:string|null, own?:boolean, uncategorized?:boolean}>} expenseRows
 *   What was spent, by category.
 * @param {Array<{id:number, name:string, type:string, parentId:number|null, color?:string|null}>} categories
 *   The app's flat category list (this.app.categories), used to resolve each
 *   row's category type/parent/name/color and to filter each side by type,
 *   except for the rows marked `own`.
 * @returns {{
 *   flows: Array<{from:string, to:string, flow:number}>,
 *   labels: Record<string,string>,
 *   colors: Record<string,string>,
 *   totals: {income:number, expenses:number, surplus:number}
 * }}
 */
export function buildMoneyFlows(incomeRows, expenseRows, categories) {
    const categoriesById = new Map((categories || []).map(cat => [cat.id, cat]));

    const flows = [];
    const labels = { [CENTER_KEY]: t('budget', 'Cash Flow') };
    const colors = { [CENTER_KEY]: CENTER_COLOR };

    // Rows that belong to no branch of this side's categories: money with no
    // category, and the ones moneyFlowRows() marks `own`
    const standAlone = (rows, prefix, defaultColor) => {
        let total = 0;
        (rows || []).forEach(row => {
            if (!row.uncategorized && !row.own) return;
            const amount = clampSpent(row.spent);
            if (amount <= 0) return;
            const key = row.uncategorized ? `${prefix}:none` : `${prefix}:own:${row.categoryId}`;
            flows.push(prefix === 'in'
                ? { from: key, to: CENTER_KEY, flow: amount }
                : { from: CENTER_KEY, to: key, flow: amount });
            labels[key] = row.uncategorized ? t('budget', 'Uncategorized') : row.name;
            colors[key] = row.uncategorized ? UNCATEGORISED_COLOR : (row.color || defaultColor());
            total += amount;
        });
        return total;
    };

    // ----- Income: roll every subcategory's spending into its top-level parent -----
    const incomeTotals = new Map(); // top-level categoryId -> amount
    const incomeMeta = new Map();   // top-level categoryId -> { name, color }

    (incomeRows || []).forEach(row => {
        const category = categoriesById.get(row.categoryId);
        if (row.own || !category || category.type !== 'income') return; // filter by type
        const amount = clampSpent(row.spent);
        if (amount <= 0) return;

        const top = topLevelAncestor(category, categoriesById);
        incomeTotals.set(top.id, (incomeTotals.get(top.id) || 0) + amount);
        if (!incomeMeta.has(top.id)) {
            incomeMeta.set(top.id, { name: top.name, color: top.color });
        }
    });

    let totalIncome = 0;
    incomeTotals.forEach((amount, categoryId) => {
        const key = `in:${categoryId}`;
        const meta = incomeMeta.get(categoryId);
        flows.push({ from: key, to: CENTER_KEY, flow: amount });
        labels[key] = meta.name;
        colors[key] = meta.color || defaultIncomeColor();
        totalIncome += amount;
    });
    totalIncome += standAlone(incomeRows, 'in', defaultIncomeColor);

    // ----- Expenses: each parent's own spending, fanned out to the subcategories below it with spending -----
    const expenseSpend = new Map(); // categoryId -> clamped own spending
    (expenseRows || []).forEach(row => {
        const category = categoriesById.get(row.categoryId);
        if (row.own || !category || category.type !== 'expense') return; // filter by type
        expenseSpend.set(row.categoryId, clampSpent(row.spent));
    });

    const childrenByParent = new Map();
    (categories || []).forEach(cat => {
        if (cat.type === 'expense' && cat.parentId != null) {
            if (!childrenByParent.has(cat.parentId)) childrenByParent.set(cat.parentId, []);
            childrenByParent.get(cat.parentId).push(cat);
        }
    });

    // "Top-level" = no parent, or the parent isn't itself an expense category
    // (defensive against malformed data -- a real cross-type parent shouldn't happen).
    const topLevelExpenseCategories = (categories || []).filter(cat => {
        if (cat.type !== 'expense') return false;
        if (cat.parentId == null) return true;
        const parent = categoriesById.get(cat.parentId);
        return !parent || parent.type !== 'expense';
    });

    let totalExpenses = 0;
    const branchTotal = (category) => (expenseSpend.get(category.id) || 0)
        + (childrenByParent.get(category.id) || []).reduce((sum, child) => sum + branchTotal(child), 0);
    const drawBranch = (category, fromKey) => {
        const amount = branchTotal(category);
        if (amount <= 0) return 0; // no activity anywhere in this branch this period

        const key = `out:${category.id}`;
        flows.push({ from: fromKey, to: key, flow: amount });
        labels[key] = category.name;
        colors[key] = category.color || defaultExpenseColor();
        (childrenByParent.get(category.id) || []).forEach(child => drawBranch(child, key));
        return amount;
    };
    topLevelExpenseCategories.forEach(category => {
        totalExpenses += drawBranch(category, CENTER_KEY);
    });
    totalExpenses += standAlone(expenseRows, 'out', defaultExpenseColor);

    // ----- Surplus / deficit -----
    const surplus = roundMoney(totalIncome - totalExpenses, 8);
    if (surplus > 0) {
        flows.push({ from: CENTER_KEY, to: SURPLUS_KEY, flow: surplus });
        labels[SURPLUS_KEY] = t('budget', 'Surplus');
        colors[SURPLUS_KEY] = surplusColor();
    } else if (surplus < 0) {
        flows.push({ from: DEFICIT_KEY, to: CENTER_KEY, flow: -surplus });
        labels[DEFICIT_KEY] = t('budget', 'Deficit');
        colors[DEFICIT_KEY] = deficitColor();
    }

    return {
        flows,
        labels,
        colors,
        totals: { income: totalIncome, expenses: totalExpenses, surplus },
    };
}
