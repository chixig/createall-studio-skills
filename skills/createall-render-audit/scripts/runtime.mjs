import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = fileURLToPath(new URL('../', import.meta.url));
export const POLICY = path.join(ROOT, 'policy', 'render-audit-policy.json');
export const DEFAULT_REPO = path.resolve(ROOT, '../../createall-studio');
export const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'));
export const sha256 = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
export const indexFile = dir => path.join(dir, 'dist', 'index.js');
export const isFile = file => fs.statSync(file, { throwIfNoEntry: false })?.isFile() === true;

export function requireNode20() {
  if (Number(process.versions.node.split('.')[0]) < 20) {
    throw new Error('需要 Node.js 20 或更高版本。当前为 ' + process.version);
  }
}

export function repoEngines(repo) {
  return {
    renderer: path.join(repo, 'packages', 'template-renderer'),
    parser: path.join(repo, 'packages', 'template-parser'),
  };
}

export function bundleEngines(vendor) {
  return {
    renderer: path.join(vendor, 'template-renderer'),
    parser: path.join(vendor, 'node_modules', '@createall-studio', 'template-parser'),
  };
}

export function resolveRuntime(repoFlag) {
  const vendor = path.join(ROOT, 'vendor');
  const manifest = path.join(vendor, 'bundle-manifest.json');
  const bundleManifest = isFile(manifest) ? readJson(manifest) : null;
  const env = process.env.CREATEALL_REPO;
  // An explicit repository has priority. An empty environment value disables discovery.
  const candidates = repoFlag !== undefined ? [repoFlag] : env === '' ? [] : [env, DEFAULT_REPO].filter(Boolean);
  for (const candidate of candidates) {
    const repo = path.resolve(candidate);
    const engines = repoEngines(repo);
    if (isFile(indexFile(engines.renderer)) && isFile(indexFile(engines.parser))) {
      return { mode: 'DEV_LINKED', ...engines, entry: indexFile(engines.renderer), bundleManifest };
    }
  }
  if (repoFlag !== undefined) throw new Error('--repo 缺少已构建的 template-renderer 或 template-parser 的 dist/index.js。');
  const engines = bundleEngines(vendor);
  const entry = path.join(engines.renderer, 'index.js');
  if (!isFile(entry) || !isFile(indexFile(engines.renderer)) || !isFile(indexFile(engines.parser))) {
    const reason = env === '' ? 'CREATEALL_REPO 为空，已强制独立模式。' : '未发现已构建的主仓。';
    throw new Error(reason + '请完整解压独立包（保留 vendor），或指定 --repo 指向已构建的主仓。');
  }
  return { mode: 'STANDALONE_BUNDLE', ...engines, entry, bundleManifest };
}

const expectedRules = {
  renderer: ['render_policy.json', 'slice_rules.json', 'font_fallback_map.json', 'washcare_gb8685_map.json'],
  parser: ['bucket-rules.json', 'font-rules.json', 'fake-text-keywords.json', 'vision-audit-policy.json'],
};

export function engineInfo(ctx) {
  const info = {};
  for (const key of Object.keys(expectedRules)) {
    const file = indexFile(ctx[key]);
    info[key] = {
      version: readJson(path.join(ctx[key], 'package.json')).version,
      indexModifiedAt: fs.statSync(file).mtime.toISOString(),
      indexSha256: sha256(file),
    };
  }
  return info;
}

// Compare both directions so a renamed, removed or newly added rule is visible.
function compareFields(mirror, source, rows, prefix = '') {
  const record = x => x !== null && typeof x === 'object' && !Array.isArray(x);
  if (record(mirror) && record(source)) {
    for (const key of new Set([...Object.keys(mirror), ...Object.keys(source)])) {
      compareFields(mirror[key], source[key], rows, prefix ? prefix + '.' + key : key);
    }
    return;
  }
  rows.push({ field: prefix, mirror: mirror ?? null, source: source ?? null,
    match: JSON.stringify(mirror) === JSON.stringify(source) });
}

export function checkDrift(ctx) {
  const { schemaVersion, updatedAt, repoDefaultPath, ...mirror } = readJson(POLICY);
  const standalone = ctx.mode === 'STANDALONE_BUNDLE';
  const issues = [], fields = [], rules = {};
  const engines = engineInfo(ctx);
  if (repoDefaultPath !== '') issues.push('repoDefaultPath 必须为空');
  for (const [key, names] of Object.entries(expectedRules)) {
    const dir = path.join(ctx[key], 'rules');
    const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter(name => name.endsWith('.json')) : [];
    for (const name of new Set([...names, ...files])) {
      const file = path.join(dir, name), label = key + '/' + name;
      rules[label] = isFile(file) ? sha256(file) : null;
      if (!rules[label]) { issues.push('缺少 ' + label); continue; }
      try {
        const data = readJson(file);
        if (label === 'renderer/render_policy.json') compareFields(mirror, data, fields);
      } catch { issues.push('无效 JSON ' + label); }
    }
  }
  for (const item of fields) if (!item.match) issues.push('阈值漂移 ' + item.field);
  const bundle = ctx.bundleManifest;
  if (standalone) {
    if (!bundle) issues.push('缺少 bundle-manifest.json，无法核验独立包');
    else {
      if (bundle.bundleVersion !== schemaVersion) issues.push('独立包版本与 Skill 版本不一致');
      for (const [key, prefix] of [['renderer', 'templateRenderer'], ['parser', 'templateParser']]) {
        if (engines[key].version !== bundle[prefix + 'Version']) issues.push(key + ' 版本不符');
        if (engines[key].indexSha256 !== bundle[prefix + 'IndexSha256']) issues.push(key + ' 入口 SHA-256 不符');
      }
      for (const name of new Set([...Object.keys(rules), ...Object.keys(bundle.rulesSha256 ?? {})])) {
        if (rules[name] !== bundle.rulesSha256?.[name]) issues.push('规则 SHA-256 不符 ' + name);
      }
    }
  }
  return { ok: issues.length === 0, mode: ctx.mode, schemaVersion, updatedAt,
    scope: standalone ? 'BUNDLE_ONLY' : 'LOCAL_REPO', engines, rules, compared: fields.length, fields, issues,
    bundleManifest: bundle ?? null };
}
