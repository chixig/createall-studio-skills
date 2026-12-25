import { computeRelativeLuminance, parseHexRgb, renderWashcareSvg, resolveWashcareContrast, UnknownWashcareCodeError } from '../components/washcare-gb8685.js';
import { renderHtmlFromTemplateIR } from '../html-builder.js';
import { hashTemplateIR } from '../ir-compiler.js';
import { irEvidence } from '../p03-report-data.js';
import { RENDERER_RULES } from '../rules-loader.js';
import { SUPPORTED_WIDTHS } from '../types.js';
import { saveSlices, strictPdd } from './audit.js';
import { apparelFigmaIr, sizeTableIr, syntheticCopyIr, washcareIr } from './demo-fixtures.js';
async function snapshot(chrome, write, name, html, width) {
    const { bytes, height, qa, tables, blockedRequests } = await chrome.captureFullImageWithChrome(html, width, 'png');
    if (blockedRequests.length || !qa.layoutQaPassed || qa.siblingOverlaps.length || qa.textOverflows.length) {
        throw new Error('Demo QA failed: ' + name + ' ' + JSON.stringify(qa));
    }
    const file = 'demos/' + name + '.png';
    await write(file, bytes);
    return { file, width, height, qa, tables };
}
async function slicedDemo(chrome, write, name, html) {
    const image = await snapshot(chrome, write, name, html, 750);
    const result = await chrome.renderAndSliceWithChrome(html, { width: 750, ...strictPdd });
    if (!result.qa.layoutQaPassed || result.qa.totalHeight !== image.height ||
        JSON.stringify(result.qa.screenBounds) !== JSON.stringify(image.qa.screenBounds) ||
        JSON.stringify(result.qa.noCutZones) !== JSON.stringify(image.qa.noCutZones)) {
        throw new Error('Inconsistent demo geometry: ' + name);
    }
    const slices = await saveSlices(write, 'demos/' + name, 750, result);
    return { ...image, cutViolations: result.cutViolations, slices };
}
export function copyExample(ir, backdrops) {
    const tree = ir.widthTrees[750];
    const candidates = tree?.screens.flatMap((screen, idx) => screen.renderMode === 'STATIC_PROTECTED' ? [] :
        screen.textNodes.filter(n => n.overlayMode === 'DOM_TEXT' && n.renderVisibleInDom)
            .map(target => ({ screen, idx, target }))) ?? [];
    const choice = candidates.find(c => c.target.fontSizePx >= RENDERER_RULES.renderPolicy.autoQa.minFontSizeFloorPx)
        ?? candidates[0];
    if (tree && choice) {
        const { screen, idx, target } = choice;
        const next = tree.screens[idx + 1];
        const selected = next && screen.height + next.height <= 3000 ? [screen, next] : [screen];
        const selectedBackdrops = selected.map(s => {
            const backdrop = backdrops.find(b => b.screenIndex === s.screenIndex);
            if (!backdrop)
                throw new Error(`G01 screen ${s.screenIndex} is missing its backdrop`);
            return backdrop;
        });
        // Only the display origin moves. PSD source rows still identify each verified backdrop.
        const screens = selected.map(s => ({ ...s, top: s.top - screen.top }));
        const height = screens.reduce((total, s) => total + s.height, 0);
        const textIds = new Set(screens.flatMap(s => s.textNodes.map(n => n.layerId)));
        const fontWarning = 'FONT_BELOW_FLOOR:';
        const warnings = tree.warnings.filter(w => !w.startsWith(fontWarning) || textIds.has(w.slice(fontWarning.length)));
        const mini = { ...ir, screens: ir.screens.slice(idx, idx + screens.length),
            widthTrees: { 750: { ...tree, screens, height, warnings } }, sampleNodesFlaggedCount: 0,
            degradationSummary: { EDITABLE_DOM: 0, HYBRID_STATIC_BACKDROP: 0, STATIC_PROTECTED: 0 } };
        for (const s of screens) {
            mini.degradationSummary[s.renderMode]++;
            mini.sampleNodesFlaggedCount += s.nodes.filter(n => 'isTemplateSample' in n && n.isTemplateSample).length;
        }
        mini.irSha256 = hashTemplateIR(mini);
        const numbers = screens.map(s => s.screenIndex).join('、');
        return { source: 'PSD', note: `01-男装-10 · 第 ${numbers} 屏 · ${target.layerId}`,
            ir: mini, backdrops: selectedBackdrops, layerId: target.layerId };
    }
    return { source: 'SYNTHETIC', note: '双屏合成演示。01-男装-10 无可编辑活字屏，保留原有保护策略。',
        ir: syntheticCopyIr(), backdrops: [], layerId: 'copy' };
}
export async function longCopyDemo(chrome, write, ir, backdrops, assetUrlResolver) {
    const example = copyExample(ir, backdrops);
    const { source, note, layerId } = example;
    const render = (value) => renderHtmlFromTemplateIR(example.ir, { width: 750,
        backdrops: example.backdrops, assetUrlResolver, textOverrides: value ? { [layerId]: value } : undefined });
    const copy = ['肩线自然下落，给肩背留出余量。', '扣上袖口，抬手时仍然活动自如。',
        '下摆两侧的弧度收得很浅，单穿时自然垂落。', '降温时，可以在里面叠穿一件薄针织衫。',
        '喜欢利落的轮廓，也可以把前摆轻轻收进裤腰。', '选码时请参考下方的成衣尺寸。'].join('\n');
    const before = await slicedDemo(chrome, write, 'copy-before', render());
    const after = await slicedDemo(chrome, write, 'copy-after', render(copy));
    const deltaHeightPx = after.height - before.height;
    if (deltaHeightPx <= 0)
        throw new Error('Long copy did not expand the page: ' + note);
    const prev = before.qa.screenBounds, curr = after.qa.screenBounds;
    const expectedBounds = (example.ir.widthTrees[750]?.screens.length ?? 0) + 1;
    if (prev.length !== expectedBounds || curr.length !== expectedBounds) {
        throw new Error('Long copy screen count mismatch: ' + note);
    }
    if (prev.length >= 3 && curr.length >= 3 && (prev[1] === undefined || curr[1] === undefined || !(curr[1] > prev[1]))) {
        throw new Error('Long copy did not move the next screen: ' + note);
    }
    return { source, note, before, after, beforeHeight: before.height, afterHeight: after.height, deltaHeightPx };
}
export async function completeDemos(chrome, write, longCopy, psdId) {
    const sizeTables = [];
    for (const width of SUPPORTED_WIDTHS) {
        const html = renderHtmlFromTemplateIR(sizeTableIr(width), { width });
        const image = await snapshot(chrome, write, 'size-' + width, html, width);
        const [standard, matrix, changed] = image.tables;
        if (standard?.variant !== 'STANDARD' || standard.rowCount !== 6 || standard.columnCount !== 9 ||
            !standard.wrappedCells || matrix?.variant !== 'VIP_HEIGHT_WEIGHT_MATRIX' ||
            matrix.rowCount !== 6 || matrix.columnCount !== 8 ||
            (width === 750 && (changed?.rowCount !== 5 || changed.columnCount !== 7)) ||
            (width === 1200 && (changed?.rowCount !== 7 || changed.columnCount !== 9)) ||
            image.tables.some(t => t.resolvedFontSize < 18 || t.tableSplitCount < 1)) {
            throw new Error('CMP-01 measurement failed: ' + JSON.stringify(image.tables));
        }
        sizeTables.push(image);
    }
    const codes = RENDERER_RULES.washcare.symbols.map(s => s.code);
    if (new Set(codes).size !== 16)
        throw new Error('Expected 16 washcare symbols');
    const images = [];
    for (const [name, backgroundHex, expected] of [['light', '#F7F8FA', '#1F2329'], ['dark', '#1F2329', '#FFFFFF']]) {
        const luminance = computeRelativeLuminance(...parseHexRgb(backgroundHex));
        const foregroundHex = resolveWashcareContrast(luminance).hex;
        const html = renderHtmlFromTemplateIR(washcareIr(codes, backgroundHex), { width: 750 });
        if (foregroundHex !== expected || codes.some(code => !html.includes(renderWashcareSvg(code, { backgroundHex })))) {
            throw new Error('CMP-02 contrast or code mismatch');
        }
        const image = await snapshot(chrome, write, 'wash-' + name, html, 750);
        images.push({ ...image, backgroundHex, foregroundHex, luminance });
    }
    let rejected;
    try {
        renderWashcareSvg('WASH_99_INVALID');
    }
    catch (error) {
        if (!(error instanceof UnknownWashcareCodeError))
            throw error;
        rejected = { input: error.unknownCode, code: error.code, name: error.name };
    }
    if (rejected?.code !== 'UNKNOWN_WASHCARE_CODE')
        throw new Error('Unknown washcare error was not observed');
    const ir = apparelFigmaIr();
    const figma = await slicedDemo(chrome, write, 'figma', renderHtmlFromTemplateIR(ir, { width: 750 }));
    return { longCopy, sizeTables, washcare: { codes, images, rejected }, figma: { ...figma, ir: irEvidence(ir), psdId } };
}
//# sourceMappingURL=demos.js.map