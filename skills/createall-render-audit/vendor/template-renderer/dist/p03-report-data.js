export function irEvidence(ir) {
    const { sourceType, irVersion, irSha256, layoutMode, supportedWidthsPx, sampleNodesFlaggedCount } = ir;
    return { sourceType, irVersion, irSha256, layoutMode, supportedWidthsPx, screenCount: ir.screens.length, sampleNodesFlaggedCount };
}
export function reportMetrics(samples) {
    const runs = samples.flatMap(s => s.renders).filter(run => run.qa !== null);
    const slices = runs.flatMap(r => r.slices);
    return {
        sampleCount: samples.length, psdCount: samples.filter(s => s.format === 'PSD').length,
        specialFormatCount: samples.filter(s => s.status === 'SPECIAL_FORMAT').length,
        renderedWidths: [...new Set(runs.map(r => r.width))].sort((a, b) => a - b),
        renderCount: runs.length, zeroCutCount: runs.filter(r => r.slices.length && r.cutViolations === 0).length,
        cutViolations: runs.reduce((n, r) => n + (r.cutViolations ?? 0), 0),
        sliceCount: slices.length, within1024KbCount: slices.filter(s => s.byteLength <= 1024 * 1024).length,
        layoutQaPassedCount: runs.filter(r => r.qa?.layoutQaPassed).length,
        publicationPassedCount: runs.filter(r => r.qa?.passed).length,
        maxSliceBytes: slices.reduce((max, s) => Math.max(max, s.byteLength), 0),
    };
}
//# sourceMappingURL=p03-report-data.js.map