import { figmaTemplateToTemplateIR } from '../figma-adapter.js';
const box = (height, y = 0) => ({ x: 24, y, width: 702, height });
function text(id, value, size, y = 0, height = Math.ceil(size * 1.5)) {
    return { id, type: 'TEXT', bbox: box(height, y), text: value, fontSizePx: size,
        lineHeightPx: Math.ceil(size * 1.4), fontWeight: size >= 30 ? 600 : 400, colorHex: '#243931' };
}
function frame(id, children, height = 40, backgroundHex = '#FFFFFF') {
    return { type: 'FRAME', id, layoutMode: 'AUTO_LAYOUT', width: 750, height, gapPx: 18, backgroundHex, children };
}
function compile(id, ...frames) {
    return figmaTemplateToTemplateIR({ templateHash: 'p03-fixture-' + id, templateCode: id, width: 750, frames });
}
export function syntheticCopyIr() {
    const first = frame('intro', [
        text('intro-title', '日常衣橱    /    轻量棉质衬衫', 38, 70),
        text('copy', '肩线微落，袖口留有余量。', 26, 194, 54),
        text('next', '01   版型与穿着', 32, 330),
        text('fit', '直身剪裁，单穿或叠穿都能保留活动空间。', 23, 418),
        text('detail', '弧形下摆    ·    双针明线    ·    天然果实扣', 22, 650),
    ], 810, '#F0F3EE');
    const second = frame('material', [
        text('fabric-title', '02   面料与护理', 32, 72),
        text('fabric', '平纹织面保留细微的棉结，水洗后触感更柔软。', 24, 162),
        text('care', '翻面装入洗衣袋，深浅色分开洗涤。', 24, 286),
        text('end', '尺码建议    /    参考平铺实测数据', 22, 590),
    ], 760, '#FCFAF5');
    return compile('双屏排版试样', { ...first, layoutMode: 'ABSOLUTE' }, { ...second, layoutMode: 'ABSOLUTE' });
}
const sizes = ['XS', 'S', 'M', 'L', 'XL', '2XL', '3XL'];
const measurements = ['胸围', '肩宽', '衣长', '袖长', '下摆围', '袖口围', '领围', '袖肥'];
function standard(rowCount, measurementCount, note) {
    const columns = [{ key: 'size', label: '尺码' },
        ...measurements.slice(0, measurementCount).map((label, i) => ({ key: 'm' + i, label })),
        ...(note ? [{ key: 'note', label: '测量说明' }] : [])];
    const rows = sizes.slice(0, rowCount).map((size, i) => {
        const values = [96 + i * 4, 42 + i, 66 + i * 2, 57 + i, 98 + i * 4, 20 + i, 37 + i, 36 + i * 2];
        return { size, ...Object.fromEntries(values.slice(0, measurementCount).map((v, k) => ['m' + k, v])),
            note: i === 2 ? '平铺测量时请将衣身自然摊平，从后领接缝垂直量至下摆。肩宽按左右肩缝之间的距离测量，手工测量可能存在一至两厘米差异。' : '—' };
    });
    return { columns, rows, variant: 'STANDARD', styleGene: { fontSizePx: 22, cellPaddingPx: 7,
            headerBackgroundHex: '#E7EFEA', headerTextHex: '#1F4031' } };
}
function matrix() {
    const weights = ['45–50', '50–55', '55–60', '60–65', '65–70', '70–75', '75–80'];
    return { variant: 'VIP_HEIGHT_WEIGHT_MATRIX',
        columns: [{ key: 'height', label: '身高' }, ...weights.map(label => ({ label, key: label }))],
        rows: Array.from({ length: 6 }, (_, i) => ({ height: 155 + i * 5,
            ...Object.fromEntries(weights.map((key, k) => [key, sizes[Math.min(6, Math.floor((k * 2 + i) / 3))] ?? '—'])) })),
        styleGene: { fontSizePx: 20, cellPaddingPx: 6, headerBackgroundHex: '#EFEDE6' } };
}
function table(id, props) {
    return { id, type: 'COMPONENT', componentId: 'CMP-01', bbox: box(20), props };
}
export function sizeTableIr(width) {
    const changes = width === 790 ? [] : width === 750
        ? [text('change', '删减试样   /   5 个尺码 · 6 项测量', 22), table('reduced', standard(5, 6, false))]
        : [text('change', '增加试样   /   7 个尺码 · 8 项测量', 22), table('expanded', standard(7, 8, false))];
    return compile('尺码对照-' + width, frame('tables', [
        text('standard-label', '成衣平铺尺寸   /   厘米', 26), table('standard', standard(6, 7, true)),
        text('vip-label', '选码参考   /   身高（厘米）× 体重（公斤）', 22), table('vip', matrix()), ...changes,
    ]));
}
export function washcareIr(codes, backgroundHex) {
    return compile('洗护对照', frame('symbols', [
        { id: 'wash', type: 'COMPONENT', componentId: 'CMP-02', props: { codes, backgroundHex, sizePx: 64 },
            bbox: box(154) },
    ], 166, backgroundHex));
}
// Original vector flat sketch. All paths, stitches and buttons are embedded in the fixture.
const jacket = `<svg viewBox="0 0 702 586">
  <rect width="702" height="586" fill="#E8E9E3"/>
  <ellipse cx="351" cy="531" rx="218" ry="12" fill="#D7DAD1"/>
  <g stroke="#33483F" stroke-width="2" stroke-linejoin="round">
    <path fill="#617468" d="M290 66L212 100Q181 110 166 165L91 446 158 466 218 280 209 504Q348 526 493 504L484 280 544 466 611 446 536 165Q525 118 490 100L413 66Z"/>
    <path fill="#55695C" d="M211 102Q232 168 218 280L158 466 91 446 166 165Q181 110 211 102ZM491 102Q470 168 484 280L544 466 611 446 536 165Q521 110 491 102Z"/>
    <path fill="#44594D" d="M290 67L313 45H389L413 67 351 149Z"/>
    <path fill="#77877C" d="M313 45L351 133 289 162 272 76ZM389 45L351 133 413 162 430 76Z"/>
    <path fill="#617468" d="M337 138L351 133 365 138V515H337Z"/>
    <path fill="#758578" d="M91 446L158 466 149 500 82 478ZM611 446L544 466 553 500 620 478Z"/>
    <path fill="#5A6E61" d="M238 202H320V294L279 309 238 294ZM382 202H464V294L423 309 382 294Z"/>
    <path fill="#77877C" d="M237 200H321V228L279 240 237 228ZM381 200H465V228L423 240 381 228Z"/>
    <path d="M236 416L291 351M466 416L411 351" fill="none" stroke-width="6"/>
    <path d="M214 494Q352 513 488 494M343 146V508M358 146V508M104 444L182 162M598 444L520 162" fill="none" stroke="#B4BAA6" stroke-width="1.4" stroke-dasharray="4 4"/>
    ${[172, 230, 288, 346, 404, 462].map(y => `<circle cx="351" cy="${y}" r="6" fill="#D3D3C3"/>`).join('')}
    <circle cx="279" cy="222" r="5" fill="#D3D3C3"/><circle cx="423" cy="222" r="5" fill="#D3D3C3"/>
  </g></svg>`;
export function apparelFigmaIr() {
    return compile('FIELD-07', frame('product', [
        text('brand', 'FIELD   /   07                                      城市日常系列', 20),
        { id: 'shirt', type: 'VECTOR', bbox: box(586), svgMarkup: jacket },
        text('name', '水洗斜纹工装外套', 40), text('description', '苔绿色   ·   宽松直身   ·   双贴袋设计', 24),
        { id: 'divider', type: 'SVG', bbox: box(14), svgMarkup: '<svg viewBox="0 0 702 14"><path d="M0 7H702" stroke="#A6B2A9" stroke-width="2"/></svg>' },
        text('sizing', '成衣尺寸   /   厘米', 26), table('garment-size', standard(6, 7, false)),
        text('washing', '日常洗护', 26),
        { id: 'care', type: 'COMPONENT', componentId: 'CMP-02', bbox: box(90),
            props: { codes: ['WASH_30_GENTLE', 'BLEACH_DO_NOT', 'DRY_LINE_SHADE', 'IRON_LOW_110', 'PRO_NO_DRYCLEAN'] } },
        text('instruction', '深浅色分开洗涤，整理衣形后悬挂阴干。', 22),
    ]));
}
//# sourceMappingURL=demo-fixtures.js.map