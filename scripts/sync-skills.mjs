#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

function parseArgs(argv) {
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const t = argv[i];
    if (t.startsWith('--')) {
      const k = t.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--')) {
        flags[k] = next;
        i += 1;
      } else {
        flags[k] = true;
      }
    }
  }
  return flags;
}

function main() {
  const flags = parseArgs(process.argv.slice(2));
  const createAllRepo = path.resolve(
    String(flags['createall-repo'] || process.env.CREATEALL_REPO || path.resolve(REPO_ROOT, '..', 'createall-studio')),
  );
  const skillsSourceRoot = path.resolve(
    String(flags['skills-root'] || process.env.CREATEALL_SKILLS_SOURCE || path.resolve(REPO_ROOT, '..', 'skills')),
  );

  const packScript = path.join(skillsSourceRoot, 'createall-psd-audit', 'scripts', 'pack-standalone.mjs');
  if (!fs.existsSync(packScript)) {
    throw new Error(`找不到源打包脚本：${packScript}（可通过 --skills-root 指定本地 skills 源目录）`);
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'createall-skills-sync-'));
  const tmpZip = path.join(tmpDir, 'createall-psd-audit.zip');

  try {
    console.log('1. Packing sanitized standalone skill from createall-studio ...');
    execFileSync('node', [packScript, '--repo', createAllRepo, '--out', tmpZip], { stdio: 'inherit' });

    const targetSkillDir = path.join(REPO_ROOT, 'skills', 'createall-psd-audit');
    fs.mkdirSync(path.join(REPO_ROOT, 'skills'), { recursive: true });
    fs.rmSync(targetSkillDir, { recursive: true, force: true });

    console.log('2. Unpacking verified skill tree into skills/createall-psd-audit/ ...');
    execFileSync('unzip', ['-q', tmpZip, '-d', path.join(REPO_ROOT, 'skills')]);

    console.log('3. Running isolated doctor check inside synced skill ...');
    execFileSync('node', ['scripts/run-audit.mjs', 'doctor'], {
      cwd: targetSkillDir,
      stdio: 'inherit',
      env: { ...process.env, CREATEALL_REPO: '' },
    });

    console.log('Synced skills/createall-psd-audit successfully!');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main();
