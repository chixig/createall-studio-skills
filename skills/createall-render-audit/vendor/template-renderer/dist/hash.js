import { createHash } from 'node:crypto';
/** JSON object key order is immaterial. Array order and string contents are significant. */
export function canonicalJson(value) {
    const ancestors = new Set();
    function encode(item) {
        if (item === null || typeof item === 'boolean' || typeof item === 'string')
            return JSON.stringify(item);
        if (typeof item === 'number' && Number.isFinite(item))
            return JSON.stringify(item);
        if (typeof item !== 'object')
            throw new TypeError('Unsupported canonical JSON value');
        if (ancestors.has(item))
            throw new TypeError('Cyclic canonical JSON');
        ancestors.add(item);
        try {
            if (Array.isArray(item))
                return '[' + Array.from(item, v => v === undefined ? 'null' : encode(v)).join(',') + ']';
            if (Object.getPrototypeOf(item) !== Object.prototype && Object.getPrototypeOf(item) !== null) {
                throw new TypeError('Expected a plain JSON object');
            }
            const record = item;
            return '{' + Object.keys(record).sort().filter(k => record[k] !== undefined)
                .map(k => JSON.stringify(k) + ':' + encode(record[k])).join(',') + '}';
        }
        finally {
            ancestors.delete(item);
        }
    }
    return encode(value);
}
export function sha256(bytes) {
    return createHash('sha256').update(bytes).digest('hex');
}
export function canonicalSha256(value) { return sha256(canonicalJson(value)); }
//# sourceMappingURL=hash.js.map