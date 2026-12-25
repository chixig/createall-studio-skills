import { constants } from 'node:fs';
import { lstat, mkdir, open, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { safeAssetPath } from '../markup.js';
function isolated(condition, detail) {
    if (!condition)
        throw new Error('BLIND_TEST_ISOLATION_VIOLATION: ' + detail);
}
export function assertSeparateRoots(...roots) {
    for (const [i, root] of roots.entries())
        for (const other of roots.slice(i + 1)) {
            const outside = (a, b) => {
                const r = relative(a, b);
                return r === '..' || r.startsWith('..' + sep);
            };
            isolated(outside(root, other) && outside(other, root), 'overlapping input or output directories');
        }
}
// Only manifest literals generate paths. P02 filePath, slug and jsonFile never select a file.
export function sampleSlug(index, entry) {
    return String(index + 1).padStart(2, '0') + '-' + entry.relPath.replace(/^服装类目\//, '')
        .replace(/\.(psd|psb)$/i, '').replace(/[\/\\、\s]+/g, '-').replace(/[^a-zA-Z0-9\u4e00-\u9fff_-]/g, '');
}
export function verifySummary(summary, validation) {
    const manifest = validation.sanitizedManifest;
    isolated(summary.schemaVersion === 'p02-batch.v4' && summary.manifestVersion === manifest.manifestVersion &&
        summary.manifestSha256 === validation.manifestSha256 && summary.blindTestIsolationVerified === true &&
        summary.sampleCount === 9 && Array.isArray(summary.samples) && summary.samples.length === manifest.samples.length, 'P02 summary identity');
    return manifest.samples.map((entry, i) => {
        const slug = sampleSlug(i, entry);
        const row = summary.samples.find(s => s.manifestId === entry.id);
        isolated(row && row.index === i + 1 && row.slug === slug && row.relativePath === entry.relPath &&
            row.jsonFile === 'samples/' + slug + '.json' && row.role === entry.role && row.format === entry.expectedFormat &&
            row.status === entry.expectedStatus && row.specialFormatReason === entry.expectedSpecialFormatReason &&
            row.width === entry.expectedWidth && row.height === entry.expectedHeight, entry.id + ' P02 summary mismatch');
        return { entry, slug, jsonFile: 'samples/' + slug + '.json',
            previewRel: entry.relPath.replace(/\.(psd|psb)$/i, '.jpg') };
    });
}
// Check the exact physical relative path again at read time, including previews and P02 JSON.
export async function checkedPath(root, rel) {
    isolated(rel.split('/').every(part => /^[\p{L}\p{N}_-][\p{L}\p{N}_.、-]*$/u.test(part)), 'invalid relative path');
    const expected = resolve(root, rel);
    const physical = await realpath(expected);
    isolated(relative(root, physical).normalize('NFC') === rel.normalize('NFC'), 'physical path mismatch: ' + rel);
    const stat = await lstat(physical);
    isolated(stat.isFile() && stat.nlink === 1, 'expected a unique regular file: ' + rel);
    return physical;
}
export async function readChecked(root, rel) {
    const physical = await checkedPath(root, rel);
    const handle = await open(physical, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
        const stat = await handle.stat();
        isolated(stat.isFile() && stat.nlink === 1, 'file changed: ' + rel);
        return await handle.readFile();
    }
    finally {
        await handle.close();
    }
}
export async function loadInspection(p02, member) {
    const d = JSON.parse((await readChecked(p02, member.jsonFile)).toString('utf8'));
    const { entry } = member;
    isolated(d.schemaVersion === 'p02.v4' && d.relativePath === entry.relPath && d.sampleRole === entry.role &&
        d.status === entry.expectedStatus && d.specialFormatReason === entry.expectedSpecialFormatReason &&
        d.header.format === entry.expectedFormat && d.header.width === entry.expectedWidth && d.header.height === entry.expectedHeight &&
        d.digestKind === 'FILE_CONTENT_SHA256' && /^[a-f0-9]{64}$/i.test(d.sourceDigest), entry.id + ' inspection mismatch');
    return d;
}
// Resolve the existing ancestor before creating directories, so an output symlink cannot lead into the corpus.
export async function outputRoot(path, corpus, p02) {
    let ancestor = resolve(path);
    while (true) {
        try {
            await lstat(ancestor);
            break;
        }
        catch (error) {
            if (error.code !== 'ENOENT' || ancestor === dirname(ancestor))
                throw error;
            ancestor = dirname(ancestor);
        }
    }
    const root = resolve(await realpath(ancestor), relative(ancestor, path));
    assertSeparateRoots(root, corpus, p02);
    return root;
}
export function outputWriter(root) {
    return async (rel, data) => {
        const file = join(root, safeAssetPath(rel));
        await mkdir(root, { recursive: true });
        let folder = root;
        for (const segment of rel.split('/').slice(0, -1)) {
            folder = join(folder, segment);
            try {
                await mkdir(folder);
            }
            catch (error) {
                if (error.code !== 'EEXIST')
                    throw error;
            }
            if (!(await lstat(folder)).isDirectory())
                throw new Error('Unsafe report folder: ' + folder);
        }
        const tmp = file + '.partial-' + process.pid;
        await writeFile(tmp, data, { flag: 'wx' });
        try {
            await rename(tmp, file);
        }
        finally {
            await rm(tmp, { force: true });
        }
    };
}
//# sourceMappingURL=golden-input.js.map