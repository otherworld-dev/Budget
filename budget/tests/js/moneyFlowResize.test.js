import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

it('gives the Money Flow chart a vertical resize handle and a minimum height', () => {
    const template = readFileSync('templates/index.php', 'utf8');
    const section = template.slice(template.indexOf('<div id="report-moneyflow"'), template.indexOf('<!-- Year over Year Report -->'));
    const style = document.createElement('style');
    style.textContent = readFileSync('css/style.css', 'utf8');
    document.head.append(style);
    document.body.innerHTML = section;

    try {
        const chart = document.getElementById('report-moneyflow-chart-container');
        const css = getComputedStyle(chart);
        expect(chart.style.height).toBe('');
        const canvas = getComputedStyle(chart.querySelector('canvas'));
        expect(canvas.height).toBe('100%');
        expect(canvas.maxHeight).toBe('none');
        expect(css.height).toBe('480px');
        expect(css.minHeight).toBe('280px');
        expect(css.resize).toBe('vertical');
        expect(css.overflow).toBe('hidden');
    } finally {
        style.remove();
        document.body.replaceChildren();
    }
});
