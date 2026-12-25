import { RENDERER_RULES } from '../rules-loader.js';
import { escapeHtml, hexColor, positive } from '../markup.js';
function emWidth(value) {
    return Array.from(value).reduce((sum, char) => sum + (/^[\x00-\x7f]$/.test(char) ? 0.6 : 1), 0);
}
export function renderSizeTableHtml(props) {
    const { columns, rows, styleGene: gene = {}, variant = 'STANDARD' } = props;
    const { layout, autoQa: { minFontSizeFloorPx: floor } } = RENDERER_RULES.renderPolicy;
    const width = positive(props.width ?? 750, 'table width');
    if (!columns.length || new Set(columns.map(c => c.key)).size !== columns.length || columns.some(c => !c.key)) {
        throw new Error('Missing or duplicate size table key');
    }
    if (variant !== 'STANDARD' && variant !== 'VIP_HEIGHT_WEIGHT_MATRIX')
        throw new Error('Invalid variant');
    const align = gene.align ?? 'center';
    if (!['left', 'center', 'right'].includes(align))
        throw new Error('Invalid alignment');
    const padding = gene.cellPaddingPx ?? 8;
    if (!Number.isFinite(padding) || padding < 0)
        throw new Error('Invalid padding');
    const color = hexColor(gene.textHex ?? layout.textHex), border = hexColor(gene.borderHex ?? '#D8DCE2');
    const header = hexColor(gene.headerBackgroundHex ?? '#F1F3F6'), headerText = hexColor(gene.headerTextHex ?? color);
    const body = hexColor(gene.backgroundHex ?? layout.backgroundHex);
    const cells = rows.map(row => columns.map(c => Object.hasOwn(row, c.key) ? String(row[c.key] ?? '') : ''));
    const metrics = columns.map((column, i) => {
        let longest = Math.max(1, emWidth(column.label));
        for (const row of cells)
            longest = Math.max(longest, emWidth(row[i] ?? ''));
        return { column, em: longest * positive(column.weight ?? 1, 'column weight') };
    });
    const key = metrics[0];
    if (!key)
        throw new Error('Missing size key');
    let font = Math.max(floor, Math.round(positive(gene.fontSizePx ?? layout.defaultFontSizePx, 'font size')));
    if (font > width)
        font = Math.max(floor, Math.floor(width));
    const cost = (c) => c.em * font + 2 * padding + 1;
    const total = (group) => group.reduce((sum, c) => sum + cost(c), 0);
    while (font > floor && total(metrics) > width)
        font--;
    const groups = [];
    let group = [key];
    for (const column of metrics.slice(1)) {
        if (group.length > 1 && total(group) + cost(column) > width) {
            groups.push(group);
            group = [key];
        }
        group.push(column);
    }
    groups.push(group);
    const indices = new Map(columns.map((c, i) => [c.key, i]));
    const tables = groups.map(parts => {
        // Reserve a glyph and the padding even when one free-form cell dominates the weights.
        const pad = Math.max(0, Math.min(padding, Math.floor((width / parts.length - font - 2) / 2)));
        const minimum = Math.min(width / parts.length, font + pad * 2 + 1);
        const remainder = width - minimum * parts.length;
        const sum = total(parts);
        const colgroup = parts.map(c => {
            const percent = 100 * (minimum + remainder * cost(c) / sum) / width;
            return `<col style="width:${percent.toFixed(6)}%">`;
        }).join('');
        const row = (cellsInRow) => {
            const tag = cellsInRow ? 'td' : 'th';
            const style = `box-sizing:border-box;padding:${pad}px;border:1px solid ${border};text-align:${align};white-space:normal;overflow-wrap:anywhere;word-break:break-word`;
            const values = parts.map(({ column }) => {
                const text = cellsInRow ? cellsInRow[indices.get(column.key) ?? -1] ?? '' : column.label;
                return `<${tag} style="${style}">${escapeHtml(text)}</${tag}>`;
            });
            return `<tr data-no-cut-row="true">${values.join('')}</tr>`;
        };
        return `<table style="width:100%;border-collapse:collapse;table-layout:fixed;font:inherit"><colgroup>${colgroup}</colgroup><thead style="background:${header};color:${headerText}">${row()}</thead><tbody>${cells.map(row).join('')}</tbody></table>`;
    });
    return `<div data-component-id="CMP-01" data-variant="${variant}" data-table-split-count="${groups.length}" data-resolved-font-size="${font}" style="width:100%;max-width:${width}px;color:${color};background:${body};font-size:${font}px;line-height:1.45">${tables.join('')}</div>`;
}
//# sourceMappingURL=size-table.js.map