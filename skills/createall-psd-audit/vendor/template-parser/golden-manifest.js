import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
const FROZEN_ENTRIES = Object.freeze([
    Object.freeze({
        id: 'G01',
        role: '男装-标准活字750/790',
        relPath: '服装类目/男装/10.psd',
        expectedFormat: 'PSD',
        expectedStatus: 'OK',
        expectedSpecialFormatReason: null,
        expectedWidth: 790,
        expectedHeight: 12754,
    }),
    Object.freeze({
        id: 'G02',
        role: '男装-复杂混合图层',
        relPath: '服装类目/男装/1.psd',
        expectedFormat: 'PSD',
        expectedStatus: 'OK',
        expectedSpecialFormatReason: null,
        expectedWidth: 790,
        expectedHeight: 14415,
    }),
    Object.freeze({
        id: 'G03',
        role: '男装-宽版/大尺寸',
        relPath: '服装类目/男装/13.psd',
        expectedFormat: 'PSD',
        expectedStatus: 'OK',
        expectedSpecialFormatReason: null,
        expectedWidth: 790,
        expectedHeight: 18451,
    }),
    Object.freeze({
        id: 'G04',
        role: '女装-标准活字',
        relPath: '服装类目/女装/11.psd',
        expectedFormat: 'PSD',
        expectedStatus: 'OK',
        expectedSpecialFormatReason: null,
        expectedWidth: 790,
        expectedHeight: 13546,
    }),
    Object.freeze({
        id: 'G05',
        role: '女装-复杂特效/智能对象',
        relPath: '服装类目/女装/1.psd',
        expectedFormat: 'PSD',
        expectedStatus: 'OK',
        expectedSpecialFormatReason: null,
        expectedWidth: 750,
        expectedHeight: 9282,
    }),
    Object.freeze({
        id: 'G06',
        role: '童装-标准活字',
        relPath: '服装类目/童装/11.psd',
        expectedFormat: 'PSD',
        expectedStatus: 'OK',
        expectedSpecialFormatReason: null,
        expectedWidth: 790,
        expectedHeight: 11866,
    }),
    Object.freeze({
        id: 'G07',
        role: '童装-复杂混合',
        relPath: '服装类目/童装/1.psd',
        expectedFormat: 'PSD',
        expectedStatus: 'OK',
        expectedSpecialFormatReason: null,
        expectedWidth: 790,
        expectedHeight: 10532,
    }),
    Object.freeze({
        id: 'G08',
        role: '内衣/家居服-扩展品类',
        relPath: '服装类目/内衣、内裤/内衣/1.psd',
        expectedFormat: 'PSD',
        expectedStatus: 'OK',
        expectedSpecialFormatReason: null,
        expectedWidth: 790,
        expectedHeight: 7358,
    }),
    Object.freeze({
        id: 'G09',
        role: '极端格式-PSB/非8bit测试',
        relPath: '服装类目/内衣、内裤/内裤/2.psb',
        expectedFormat: 'PSB',
        expectedStatus: 'SPECIAL_FORMAT',
        expectedSpecialFormatReason: 'PSB_FORMAT_DEFERRED_TO_SIDECAR',
        expectedWidth: 790,
        expectedHeight: 12999,
    }),
]);
/**
 * 深冻结的首批 9 份黄金样本清单（物理隔离其余 98 份留出盲测集）。
 * R3-012：基准摘要改为独立硬编码常量，不再现场自算自证；序列化前强制抽取纯数据快照以免疫 toJSON() 欺骗；
 * 物理路径校验同时强制根内真实相对路径逐字匹配冻结成员且物理实体唯一（阻断根内软链替身与 G01->G02 重复指向）。
 */
export const FROZEN_P02_GOLDEN_MANIFEST = Object.freeze({
    manifestVersion: 'p02-golden-9.v2',
    defaultCorpusRootDir: '/Volumes/U397/详情页PSD',
    expectedSampleCount: 9,
    samples: FROZEN_ENTRIES,
});
/** 独立硬编码锚定的 9 份黄金成员规范快照 SHA-256（任何成员改动/角色篡改均立即失效，R3-012） */
export const CANONICAL_GOLDEN_MANIFEST_SHA256 = '84fc04cf0302bb97d4117a4ca693209ce2db2075a4894fe51bf5a7f635ac02ef';
function assertPrimitiveString(val, field) {
    if (typeof val !== 'string') {
        throw new Error(`BLIND_TEST_ISOLATION_VIOLATION: ${field} must be a primitive string`);
    }
    return val;
}
function assertPrimitiveSafeInt(val, field) {
    if (typeof val !== 'number' || !Number.isSafeInteger(val) || val < 0) {
        throw new Error(`BLIND_TEST_ISOLATION_VIOLATION: ${field} must be a non-negative integer`);
    }
    return val;
}
/**
 * 抽取不可变纯原始值快照（彻底免疫根对象及嵌套字段自定义 toJSON() 与动态 getter，R3-012）。
 */
export function snapshotGoldenManifest(manifest) {
    if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
        throw new Error('BLIND_TEST_ISOLATION_VIOLATION: manifest must be a plain object');
    }
    const manifestVersion = assertPrimitiveString(manifest.manifestVersion, 'manifestVersion');
    if (manifestVersion !== 'p02-golden-9.v2') {
        throw new Error(`BLIND_TEST_ISOLATION_VIOLATION: unsupported manifestVersion "${manifestVersion}"`);
    }
    const defaultCorpusRootDir = assertPrimitiveString(manifest.defaultCorpusRootDir, 'defaultCorpusRootDir');
    const expectedSampleCount = assertPrimitiveSafeInt(manifest.expectedSampleCount, 'expectedSampleCount');
    const rawSamples = manifest.samples;
    if (!Array.isArray(rawSamples)) {
        throw new Error('BLIND_TEST_ISOLATION_VIOLATION: manifest.samples must be an array');
    }
    const snappedSamples = [];
    for (let i = 0; i < rawSamples.length; i += 1) {
        const s = rawSamples[i];
        if (!s || typeof s !== 'object' || Array.isArray(s)) {
            throw new Error(`BLIND_TEST_ISOLATION_VIOLATION: manifest.samples[${i}] must be a plain object`);
        }
        const id = assertPrimitiveString(s.id, `samples[${i}].id`);
        const role = assertPrimitiveString(s.role, `samples[${i}].role`);
        const relPath = assertPrimitiveString(s.relPath, `samples[${i}].relPath`);
        const expectedFormat = assertPrimitiveString(s.expectedFormat, `samples[${i}].expectedFormat`);
        if (expectedFormat !== 'PSD' && expectedFormat !== 'PSB') {
            throw new Error(`BLIND_TEST_ISOLATION_VIOLATION: samples[${i}].expectedFormat invalid "${expectedFormat}"`);
        }
        const expectedStatus = assertPrimitiveString(s.expectedStatus, `samples[${i}].expectedStatus`);
        if (expectedStatus !== 'OK' && expectedStatus !== 'SPECIAL_FORMAT') {
            throw new Error(`BLIND_TEST_ISOLATION_VIOLATION: samples[${i}].expectedStatus invalid "${expectedStatus}"`);
        }
        const rawReason = s.expectedSpecialFormatReason;
        let expectedSpecialFormatReason;
        if (rawReason === null) {
            expectedSpecialFormatReason = null;
        }
        else if (rawReason === 'PSB_FORMAT_DEFERRED_TO_SIDECAR') {
            expectedSpecialFormatReason = 'PSB_FORMAT_DEFERRED_TO_SIDECAR';
        }
        else {
            throw new Error(`BLIND_TEST_ISOLATION_VIOLATION: samples[${i}].expectedSpecialFormatReason invalid`);
        }
        const expectedWidth = assertPrimitiveSafeInt(s.expectedWidth, `samples[${i}].expectedWidth`);
        const expectedHeight = assertPrimitiveSafeInt(s.expectedHeight, `samples[${i}].expectedHeight`);
        snappedSamples.push(Object.freeze({
            id,
            role,
            relPath,
            expectedFormat,
            expectedStatus,
            expectedSpecialFormatReason,
            expectedWidth,
            expectedHeight,
        }));
    }
    return Object.freeze({
        manifestVersion: 'p02-golden-9.v2',
        defaultCorpusRootDir,
        expectedSampleCount: expectedSampleCount,
        samples: Object.freeze(snappedSamples),
    });
}
export function computeManifestSha256(manifest) {
    const snap = snapshotGoldenManifest(manifest);
    return crypto.createHash('sha256').update(JSON.stringify(snap)).digest('hex');
}
export function validateFrozenGoldenManifest(manifest, corpusRootDir, options = {}) {
    const snap = snapshotGoldenManifest(manifest);
    if (snap.expectedSampleCount !== 9 || snap.samples.length !== 9) {
        throw new Error(`BLIND_TEST_ISOLATION_VIOLATION: frozen golden set must contain exactly 9 entries, got ${snap.samples.length}`);
    }
    const manifestSha256 = crypto.createHash('sha256').update(JSON.stringify(snap)).digest('hex');
    if (manifestSha256 !== CANONICAL_GOLDEN_MANIFEST_SHA256) {
        throw new Error(`BLIND_TEST_ISOLATION_VIOLATION: manifest digest mismatch (${manifestSha256.slice(0, 12)} !== ${CANONICAL_GOLDEN_MANIFEST_SHA256.slice(0, 12)}); substituted or tampered golden member list is forbidden`);
    }
    const rootResolved = path.resolve(corpusRootDir);
    const verifyDisk = options.verifyRealPathOnDisk ?? false;
    let rootReal = null;
    if (verifyDisk) {
        if (!fs.existsSync(rootResolved)) {
            throw new Error(`BLIND_TEST_ISOLATION_VIOLATION: corpus root does not exist: ${rootResolved}`);
        }
        rootReal = fs.realpathSync(rootResolved);
    }
    const seenRel = new Set();
    const seenIds = new Set();
    const seenRealPaths = new Set();
    const seenPhysicalEntities = new Set();
    const resolvedPaths = [];
    for (const s of snap.samples) {
        if (!s.relPath || path.isAbsolute(s.relPath) || s.relPath.includes('..')) {
            throw new Error(`BLIND_TEST_ISOLATION_VIOLATION: unsafe relative path "${s.relPath}"`);
        }
        const normalizedRel = path.posix.normalize(s.relPath.replace(/\\/g, '/'));
        if (seenRel.has(normalizedRel) || seenIds.has(s.id)) {
            throw new Error(`BLIND_TEST_ISOLATION_VIOLATION: duplicate manifest entry "${s.id}" / "${normalizedRel}"`);
        }
        seenRel.add(normalizedRel);
        seenIds.add(s.id);
        const abs = path.resolve(rootResolved, normalizedRel);
        const relCheck = path.relative(rootResolved, abs);
        if (relCheck.startsWith('..') || path.isAbsolute(relCheck)) {
            throw new Error(`BLIND_TEST_ISOLATION_VIOLATION: path escapes corpus root "${abs}"`);
        }
        if (verifyDisk && rootReal !== null) {
            if (!fs.existsSync(abs)) {
                throw new Error(`BLIND_TEST_ISOLATION_VIOLATION: frozen golden sample missing on disk: ${abs}`);
            }
            const targetReal = fs.realpathSync(abs);
            const realRelRaw = path.relative(rootReal, targetReal);
            if (realRelRaw.startsWith('..') || path.isAbsolute(realRelRaw)) {
                throw new Error(`BLIND_TEST_ISOLATION_VIOLATION: symlink target "${targetReal}" escapes corpus real root "${rootReal}"`);
            }
            // R3-012：严格要求解析后的根内真实相对路径与冻结成员声明路径完全一致（阻断根内软链指向留出盲测样本或其他黄金样本！）
            const realRelNormalized = path.posix.normalize(realRelRaw.replace(/\\/g, '/')).normalize('NFC');
            const expectedNormalized = normalizedRel.normalize('NFC');
            if (realRelNormalized !== expectedNormalized) {
                throw new Error(`BLIND_TEST_ISOLATION_VIOLATION: physical real path "${realRelNormalized}" does not match frozen entry "${expectedNormalized}" (intra-root symlink substitution blocked)`);
            }
            // R9-027：除规范路径外同步校验 statSync 常规文件类型与 dev:ino 物理实体唯一性，彻底拦截硬链接重复替身！
            const targetStat = fs.statSync(targetReal);
            if (!targetStat.isFile()) {
                throw new Error(`BLIND_TEST_ISOLATION_VIOLATION: frozen golden sample "${targetReal}" is not a regular file`);
            }
            if (seenRealPaths.has(targetReal)) {
                throw new Error(`BLIND_TEST_ISOLATION_VIOLATION: duplicate physical file target "${targetReal}" across manifest entries`);
            }
            const physicalEntityKey = `${targetStat.dev}:${targetStat.ino}`;
            if (seenPhysicalEntities.has(physicalEntityKey)) {
                throw new Error(`BLIND_TEST_ISOLATION_VIOLATION: duplicate physical file entity (hardlink dev:ino=${physicalEntityKey}) for "${targetReal}" across manifest entries`);
            }
            seenRealPaths.add(targetReal);
            seenPhysicalEntities.add(physicalEntityKey);
            resolvedPaths.push(targetReal);
        }
        else {
            resolvedPaths.push(abs);
        }
    }
    return {
        manifestSha256,
        canonicalBaselineMatched: true,
        physicalRealPathChecked: verifyDisk,
        sanitizedManifest: snap,
        resolvedPaths,
    };
}
//# sourceMappingURL=golden-manifest.js.map