/** Serialized into the offline document. Keep all runtime dependencies inside this function. */
export function preparePage(qa, stage) {
    const root = stage ?? document;
    const all = (root, selector) => Array.from(root.querySelectorAll(selector));
    const screens = all(root, '.screen');
    const id = (el) => el.closest('[data-layer-id]')?.dataset.layerId ?? '';
    const report = {
        totalHeight: 0, screenBounds: [0], noCutZones: [], imageSlotZones: [], textOverflows: [], siblingOverlaps: [],
        brokenImages: [], unmappedWashcare: [], sampleNodesFlaggedCount: 0, minFontSizeWarnings: [], passed: false,
        componentMinFontSizeWarnings: [], templateMinFontSizeWarnings: [], layoutQaPassed: false,
    };
    // Restore design coordinates before each measurement. FLOW uses native column layout.
    for (const screen of screens) {
        const baseHeight = Number(screen.dataset.baseHeight);
        screen.style.minHeight = baseHeight + 'px';
        if (screen.dataset.layout === 'FLOW')
            continue;
        const foreground = all(screen, '.foreground');
        for (const el of foreground) {
            el.style.top = Number(el.dataset.baseY) + 'px';
            // Fit unmodified single-line PSD point text without wrapping when fallback fonts are slightly wider.
            if (el.dataset.unmodifiedPsd === 'true' && el.dataset.pointText === 'true') {
                const stretch = Number(el.dataset.stretchX || '1');
                const align = el.dataset.align || 'left';
                const origin = (align === 'right' ? 'right' : align === 'center' ? 'center' : 'left') + ' top';
                const designWidth = Number(el.dataset.designWidth || el.offsetWidth || '0');
                el.style.transform = stretch !== 1 ? 'scaleX(' + stretch + ')' : '';
                if (stretch !== 1)
                    el.style.transformOrigin = origin;
                const natural = el.scrollWidth;
                if (designWidth > 0 && natural > designWidth * 1.015) {
                    const fit = Math.max(0.72, designWidth / natural);
                    el.style.transform = 'scaleX(' + (stretch * fit).toFixed(4) + ')';
                    el.style.transformOrigin = origin;
                }
            }
        }
        const items = foreground.map(el => ({
            el, x: el.offsetLeft, y: Number(el.dataset.baseY), width: el.offsetWidth,
            designHeight: Number(el.dataset.baseHeight), height: Math.ceil(el.getBoundingClientRect().height),
            unmodified: el.dataset.unmodifiedPsd === 'true', shift: 0,
        })).sort((a, b) => a.y - b.y);
        let required = baseHeight;
        for (const [i, item] of items.entries()) {
            for (let j = 0; j < i; j++) {
                const above = items[j];
                if (!above || above.y >= item.y || above.x + above.width <= item.x || item.x + item.width <= above.x)
                    continue;
                // Unmodified PSD nodes have ink-box vs CSS line-box differences that must never trigger a layout cascade.
                const growth = above.unmodified ? 0 : Math.max(0, above.height - above.designHeight);
                if (!growth && !above.shift)
                    continue;
                // Preserve authored vertical gaps, propagating expansion once along each intersecting column.
                const gap = Math.max(0, item.y - above.y - above.designHeight);
                item.shift = Math.max(item.shift, above.y + above.shift + above.height + gap - item.y);
            }
            item.el.style.top = item.y + item.shift + 'px';
            if (!item.unmodified || item.shift > 0) {
                required = Math.max(required, item.y + item.shift + item.height, baseHeight + item.shift + Math.max(0, item.height - item.designHeight));
            }
        }
        screen.style.minHeight = required + 'px';
    }
    const origin = (stage ?? document.body).getBoundingClientRect().top;
    for (const screen of screens) {
        const rect = screen.getBoundingClientRect();
        const screenIndex = Number(screen.dataset.screenIndex);
        report.screenBounds.push(Math.round(rect.bottom - origin));
        function zone(el, r, kind) {
            if (r.height > 0 && r.width > 0)
                report.noCutZones.push({
                    top: Math.floor(r.top - origin), bottom: Math.ceil(r.bottom - origin), kind, screenIndex, layerId: id(el),
                });
        }
        const belowFloor = (el) => parseFloat(getComputedStyle(el).fontSize) < qa.minFontSizeFloorPx;
        function checkOverflow(el) {
            const overflow = Math.max(0, (el.scrollWidth - el.clientWidth) / Math.max(1, el.clientWidth), (el.scrollHeight - el.clientHeight) / Math.max(1, el.clientHeight));
            if (overflow > qa.maxTextOverflowRatio)
                report.textOverflows.push({ layerId: id(el), ratio: overflow });
        }
        for (const el of all(screen, '.text-node')) {
            const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
            const range = document.createRange();
            for (let node = walker.nextNode(); node; node = walker.nextNode()) {
                range.selectNodeContents(node);
                for (const r of Array.from(range.getClientRects()))
                    zone(el, r, 'TEXT_LINE');
            }
            if ((el.dataset.unmodifiedPsd !== 'true' || el.dataset.pointText !== 'true') &&
                !(el.dataset.unmodifiedPsd === 'true' && el.style.writingMode === 'vertical-rl'))
                checkOverflow(el);
            if ([el, ...all(el, 'span')].some(belowFloor))
                report.templateMinFontSizeWarnings.push(id(el));
        }
        for (const el of all(screen, '.layer-image-slot')) {
            const r = el.getBoundingClientRect();
            if (r.height > 0 && r.height <= 1440 && r.width > 0) {
                report.imageSlotZones?.push({ top: Math.floor(r.top - origin), bottom: Math.ceil(r.bottom - origin) });
            }
        }
        for (const component of all(screen, '[data-component-id]')) {
            const key = id(component) || component.dataset.componentId || '';
            if ([component, ...all(component, '*')].some(belowFloor))
                report.componentMinFontSizeWarnings.push(key);
            for (const el of [component, ...all(component, 'td,th')])
                checkOverflow(el);
        }
        for (const el of all(screen, '[data-no-cut-row="true"]'))
            zone(el, el.getBoundingClientRect(), 'TABLE_ROW');
        for (const el of all(screen, '[data-no-cut-group="true"]'))
            zone(el, el.getBoundingClientRect(), 'WASHCARE_GROUP');
        for (const el of all(screen, '[data-protected-text]'))
            zone(el, el.getBoundingClientRect(), 'PROTECTED_TEXT');
        const screenRect = screen.getBoundingClientRect();
        const boxes = all(screen, '.foreground').map(el => {
            const r = el.getBoundingClientRect();
            // For unmodified PSD text whose CSS line-box has invisible half-leading taller than the original tight ink box,
            // measure sibling overlaps against the authored ink box so subheadings directly under large titles don't false-flag.
            const isCleanPsd = el.dataset.unmodifiedPsd === 'true' &&
                Math.abs(parseFloat(el.style.top || '0') - Number(el.dataset.baseY || '0')) < 0.5;
            if (isCleanPsd) {
                const inkH = Number(el.dataset.baseHeight || r.height);
                const top = el.dataset.inkY !== undefined
                    ? screenRect.top + Number(el.dataset.inkY)
                    : r.top + Math.max(0, (r.height - inkH) / 2);
                return { el, isCleanPsd, box: { left: r.left, right: r.right, top, bottom: top + inkH, width: r.width, height: inkH } };
            }
            return { el, isCleanPsd, box: r };
        });
        for (const [i, first] of boxes.entries()) {
            const a = first.box;
            for (const second of boxes.slice(i + 1)) {
                // Two unmodified, unshifted PSD layers overlapping (e.g. dotted rule text over body copy) are authored in the PSD.
                if (first.isCleanPsd && second.isCleanPsd)
                    continue;
                const b = second.box;
                const w = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left));
                const h = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
                const ratio = w * h / Math.max(1, Math.min(a.width * a.height, b.width * b.height));
                if (ratio > qa.maxSiblingOverlapRatio)
                    report.siblingOverlaps.push({ first: id(first.el), second: id(second.el), ratio });
            }
        }
    }
    report.totalHeight = Math.ceil((stage ?? document.body).getBoundingClientRect().height);
    for (const img of Array.from(stage ? stage.querySelectorAll('img') : document.images)) {
        if (!img.complete || img.naturalWidth === 0)
            report.brokenImages.push(id(img) || img.alt);
    }
    for (const el of all(root, '[data-missing-image]'))
        report.brokenImages.push(id(el));
    report.unmappedWashcare = all(root, '[data-washcare-status="UNMAPPED"]').map(el => el.textContent ?? '');
    report.sampleNodesFlaggedCount = all(root, '[data-is-template-sample="true"]').length;
    report.minFontSizeWarnings = [...report.templateMinFontSizeWarnings, ...report.componentMinFontSizeWarnings];
    report.layoutQaPassed = !report.textOverflows.length && !report.siblingOverlaps.length && !report.brokenImages.length &&
        !report.unmappedWashcare.length && !report.componentMinFontSizeWarnings.length;
    report.passed = report.layoutQaPassed && !report.sampleNodesFlaggedCount && !report.minFontSizeWarnings.length;
    return report;
}
//# sourceMappingURL=browser-prepare.js.map