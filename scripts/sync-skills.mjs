#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const REPO_ROOT = fileURLToPath(new URL('../', import.meta.url));
const skills = [
  { id: 'psd', name: 'createall-psd-audit', cli: 'run-audit.mjs', doctorArgs: ['--standalone'] },
  { id: 'render', name: 'createall-render-audit', cli: 'run-render-audit.mjs', doctorArgs: [] },
];

function extract(zip, dir) {
  fs.mkdirSync(dir, { recursive: true });
  if (process.platform === 'win32') execFileSync('tar.exe', ['-xf', zip, '-C', dir]);
  else execFileSync('unzip', ['-q', zip, '-d', dir]);
}

function doctor(skill, target) {
  // P02 also searches cwd ancestors, so explicitly disable that fallback in addition to clearing the env.
  const args = [path.join('scripts', skill.cli), 'doctor', '--format', 'json', ...skill.doctorArgs];
  let stdout;
  try {
    stdout = execFileSync(process.execPath, args, { cwd: target, encoding: 'utf8',
      env: { ...process.env, CREATEALL_REPO: '' }, stdio: ['ignore', 'pipe', 'inherit'] });
  } catch (error) {
    if (error.stdout) console.error(error.stdout);
    throw error;
  }
  const report = JSON.parse(stdout);
  if (report.mode !== 'STANDALONE_BUNDLE' || report.ok !== true ||
      (skill.id === 'render' && report.status !== 'PASS')) {
    throw new Error(skill.name + ' 独立自检失败\n' + stdout);
  }
  console.log(skill.name + ' · doctor PASS · ' + report.mode);
}

function main() {
  if (Number(process.versions.node.split('.')[0]) < 20) throw new Error('需要 Node.js >= 20。');
  const string = { type: 'string' };
  const { values: flags } = parseArgs({ options: { 'createall-repo': string, 'skills-root': string, only: string } });
  const selected = skills.filter(s => flags.only === undefined || flags.only === s.id);
  if (!selected.length) throw new Error('--only 仅支持 psd 或 render。省略时同步两个 Skill。');
  const createAllRepo = path.resolve(flags['createall-repo'] || process.env.CREATEALL_REPO ||
    path.join(REPO_ROOT, '..', 'createall-studio'));
  const source = path.resolve(flags['skills-root'] || process.env.CREATEALL_SKILLS_SOURCE || path.join(REPO_ROOT, '..', 'skills'));
  const destination = path.join(REPO_ROOT, 'skills');
  // Stage on the same volume for rename/rollback. Never remove an existing release before a successful pack.
  const work = fs.mkdtempSync(path.join(REPO_ROOT, '.sync-skills-'));
  const changes = [];
  let preserve = false;
  try {
    for (const skill of selected) {
      const script = path.join(source, skill.name, 'scripts', 'pack-standalone.mjs');
      if (!fs.existsSync(script)) throw new Error('找不到源打包脚本 ' + script + '，请检查 --skills-root。');
      const zip = path.join(work, skill.name + '.zip');
      console.log('正在打包 ' + skill.name);
      execFileSync(process.execPath, [script, '--repo', createAllRepo, '--out', zip], { stdio: 'inherit' });
      const stage = path.join(work, skill.id);
      extract(zip, stage);
      const entries = fs.readdirSync(stage);
      if (entries.length !== 1 || entries[0] !== skill.name || !fs.lstatSync(path.join(stage, skill.name)).isDirectory()) {
        throw new Error('独立包顶层目录不符 ' + skill.name);
      }
    }
    fs.mkdirSync(destination, { recursive: true });
    for (const skill of selected) {
      const target = path.join(destination, skill.name);
      const backup = path.join(work, skill.name + '.previous');
      const previous = fs.lstatSync(target, { throwIfNoEntry: false });
      if (previous && !previous.isDirectory()) throw new Error('目标不是普通目录 ' + target);
      if (previous) fs.renameSync(target, backup);
      const change = { target, backup, previous, installed: false };
      changes.push(change);
      fs.renameSync(path.join(work, skill.id, skill.name), target);
      change.installed = true;
      doctor(skill, target);
    }
    console.log('同步完成 ' + selected.map(s => 'skills/' + s.name).join('、'));
  } catch (error) {
    for (const change of changes.reverse()) {
      try {
        if (change.installed) fs.renameSync(change.target, change.backup + '.rejected');
        if (change.previous) fs.renameSync(change.backup, change.target);
      } catch (restoreError) {
        preserve = true;
        console.error('恢复失败，已保留工作目录 ' + work + '\n' + restoreError.message);
      }
    }
    throw error;
  } finally {
    if (!preserve) fs.rmSync(work, { recursive: true, force: true, maxRetries: 3 });
  }
}

try { main(); }
catch (error) { console.error('[sync-skills] ' + error.message); process.exitCode = 1; }
