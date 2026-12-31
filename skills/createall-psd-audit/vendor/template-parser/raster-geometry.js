import { LOADED_MODULE_RULES, LOADED_SEMANTIC_TAXONOMY_RULES } from './rules-loader.js';
const cfg = LOADED_SEMANTIC_TAXONOMY_RULES.rasterGeometry;
const { dag } = LOADED_MODULE_RULES;
export function isSmartPhoto(b) {
    return b.isImageSlotCandidate && (b.layerOpacity ?? 1) >= cfg.smartMinOpacity
        && (b.opaqueRatio ?? 1) >= cfg.smartMinOpaqueRatio;
}
function rect(left, top, right, bottom) {
    return Object.freeze({ left, top, right, bottom, width: right - left, height: bottom - top });
}
// 仅使用已解码、校验通过的预览。透明度统计针对原层，裁框与分栏只使用画布内像素。
export function measureRasterGeometry(pixels, source, box, canvasWidth, layerOpacity, allowCrop, kind) {
    if (!pixels || !box.width || !box.height)
        return;
    const { width, height, data } = pixels;
    if (!(data instanceof Uint8ClampedArray || data instanceof Uint8Array)
        || width !== source.width || height !== source.height || data.length !== width * height * 4)
        return;
    const corners = [0, width - 1, width * (height - 1), width * height - 1];
    const transparentCorners = corners.filter(i => data[i * 4 + 3] <= cfg.alphaThreshold).length;
    // 宽画布上的矮双拼按自身像素下限判断，不套用单张照片的最小高宽比。
    const split = allowCrop && kind === 'RASTER' && box.width >= canvasWidth * cfg.splitMinWidthRatio
        && box.height >= cfg.splitMinHeightPx;
    const crop = split || allowCrop && box.width >= canvasWidth * dag.minPhotoWidthRatio
        && box.height >= canvasWidth * dag.minPhotoHeightRatio;
    const columns = split ? new ColumnProfile(box) : undefined;
    let opaque = 0, ink = 0, left = box.right, right = box.left, top = box.bottom, bottom = box.top;
    const alpha = cfg.alphaThreshold, white = cfg.whiteThreshold;
    for (let y = source.top, i = 0; y < source.bottom; y++) {
        for (let x = source.left; x < source.right; x++, i += 4) {
            if (data[i + 3] <= alpha)
                continue;
            opaque++;
            if (!crop || x < box.left || x >= box.right || y < box.top || y >= box.bottom
                || data[i] > white && data[i + 1] > white && data[i + 2] > white)
                continue;
            ink++;
            if (x < left)
                left = x;
            if (x >= right)
                right = x + 1;
            if (y < top)
                top = y;
            bottom = y + 1;
            columns?.add(x - box.left, y - box.top);
        }
    }
    const metrics = { layerOpacity, opaqueRatio: opaque / (width * height), transparentCorners };
    if (kind === 'SMART_OBJECT' && (layerOpacity < cfg.smartMinOpacity || metrics.opaqueRatio < cfg.smartMinOpaqueRatio)) {
        return Object.freeze(metrics);
    }
    const panels = columns?.panels(canvasWidth);
    const tight = (panels || right - left >= canvasWidth * dag.minPhotoWidthRatio && bottom - top >= canvasWidth * dag.minPhotoHeightRatio)
        && ink >= (right - left) * (bottom - top) * cfg.minContentDensity
        && Math.max(left - box.left, top - box.top, box.right - right, box.bottom - bottom) >= cfg.minMarginPx;
    return Object.freeze({ ...metrics, ...(tight ? { tightContentBBox: rect(left, top, right, bottom) } : {}),
        ...(panels ? { splitSubRects: panels } : {}) });
}
// 单次扫描生成行列投影，占 O(宽度 + 高度) 空间。每行只记左右最远的前景坐标。
class ColumnProfile {
    box;
    ink;
    upper;
    lower;
    top;
    bottom;
    rowLeft;
    rowRight;
    band;
    constructor(box) {
        this.box = box;
        this.ink = new Uint32Array(box.width);
        this.upper = new Uint32Array(box.width);
        this.lower = new Uint32Array(box.width);
        this.top = new Uint32Array(box.width).fill(box.height);
        this.bottom = new Uint32Array(box.width);
        this.rowLeft = new Uint32Array(box.height).fill(box.width);
        this.rowRight = new Uint32Array(box.height);
        this.band = Math.floor(box.height * cfg.bandHeightRatio);
    }
    add(x, y) {
        this.ink[x]++;
        if (y < this.band)
            this.upper[x]++;
        if (y >= this.box.height - this.band)
            this.lower[x]++;
        if (y < this.top[x])
            this.top[x] = y;
        this.bottom[x] = y + 1;
        if (x < this.rowLeft[y])
            this.rowLeft[y] = x;
        this.rowRight[y] = x + 1;
    }
    panel(from, to, canvasWidth) {
        const b = this.box;
        let left = to, right = from, top = b.height, bottom = 0, upper = 0, lower = 0;
        for (let x = from; x < to; x++) {
            if (!this.ink[x])
                continue;
            left = Math.min(left, x);
            right = x + 1;
            top = Math.min(top, this.top[x]);
            bottom = Math.max(bottom, this.bottom[x]);
            upper += this.upper[x];
            lower += this.lower[x];
        }
        if (right - left < canvasWidth * cfg.minPanelWidthRatio || bottom - top < cfg.minPanelHeightPx
            || Math.min(upper, lower) < this.band * (right - left) * cfg.minBandDensity)
            return;
        // 另一条稍有噪点的分栏缝也可能意味着三列拼贴，不能把两列合称一个独立图槽。
        let run = 0;
        const margin = Math.ceil(canvasWidth * cfg.minPanelWidthRatio);
        for (let x = left + margin; x < right - margin; x++) {
            run = this.ink[x] <= b.height * cfg.secondarySeamMaxInkRatio ? run + 1 : 0;
            if (run >= cfg.secondarySeamMinPx)
                return;
        }
        // 两列中任一列还有上下叠图便不能单独替换。靠近边缘的短题注不算第二张图。
        const inset = Math.min(cfg.minPanelHeightPx, Math.ceil((bottom - top) * cfg.stackMinSideRatio));
        run = 0;
        for (let y = top; y < bottom; y++) {
            const empty = from === 0 ? this.rowLeft[y] >= to : this.rowRight[y] <= from;
            if (empty) {
                run++;
                continue;
            }
            if (run >= cfg.minSeamPx && y - run - top >= inset && bottom - y >= inset)
                return;
            run = 0;
        }
        return rect(left + b.left, top + b.top, right + b.left, bottom + b.top);
    }
    panels(canvasWidth) {
        const { width, height } = this.box;
        const gaps = [];
        let start = -1;
        for (let x = 0; x <= width; x++) {
            if (x < width && this.ink[x] <= height * cfg.maxSeamInkRatio
                && Math.max(this.upper[x], this.lower[x]) <= this.band * cfg.maxSeamInkRatio) {
                if (start < 0)
                    start = x;
                continue;
            }
            if (start < 0)
                continue;
            // 两段真正的空缝之间若只夹一条细分隔线，保留分隔线在源层，不并入任一图槽。
            if (start > 0 && x < width && x - start >= cfg.minSeamPx) {
                const previous = gaps.at(-1);
                if (previous && start - previous.end <= cfg.maxDividerPx)
                    previous.end = x;
                else
                    gaps.push({ start, end: x });
            }
            start = -1;
        }
        const central = gaps.filter(g => Math.min(g.end, Math.floor(width * cfg.seamEndRatio))
            - Math.max(g.start, Math.ceil(width * cfg.seamStartRatio)) >= cfg.minSeamPx);
        if (central.length !== 1)
            return;
        const seam = central[0];
        const left = this.panel(0, seam.start, canvasWidth);
        const right = this.panel(seam.end, width, canvasWidth);
        if (!left || !right)
            return;
        const shorter = Math.min(left.height, right.height);
        const overlap = Math.min(left.bottom, right.bottom) - Math.max(left.top, right.top);
        if (shorter < Math.max(left.height, right.height) * cfg.minHeightSimilarity
            || overlap < shorter * cfg.minVerticalOverlapRatio)
            return;
        return Object.freeze([left, right]);
    }
}
//# sourceMappingURL=raster-geometry.js.map