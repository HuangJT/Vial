#!/usr/bin/env node
/**
 * 测试总入口
 *   node tests/run.mjs          跑全部（密码学单测 + ego 端到端）
 *   node tests/run.mjs crypto   只跑密码学单测
 *   node tests/run.mjs e2e      只跑端到端（需要 ego-browser）
 */
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const which = process.argv[2] || 'all';
const importUrl = 'file:///' + path.join(ROOT, 'tests/e2e-ego.mjs').replace(/\\/g, '/');

function run(title, cmd, args) {
  console.log(`\n──────── ${title} ────────`);
  const r = spawnSync(cmd, args, { stdio: 'inherit', cwd: ROOT });
  return r.status === 0;
}

let pass = true;

if (which === 'all' || which === 'crypto') {
  pass = run('密码学单元测试', process.execPath, [path.join(ROOT, 'tests/crypto.test.mjs')]) && pass;
}

const ego = (title, file) => run(title, 'ego-browser', ['nodejs', '-e', `await import('file:///${path.join(ROOT, 'tests', file).replace(/\\/g, '/')}')`]);

if (which === 'all' || which === 'e2e') pass = ego('功能页端到端（ego）', 'e2e-ego.mjs') && pass;
if (which === 'all' || which === 'site') pass = ego('官网与 MCP 页（ego）', 'site-ego.mjs') && pass;
if (which === 'all' || which === 'cli') pass = run('CLI 与 MCP', process.execPath, [path.join(ROOT, 'tests/cli.mjs')]) && pass;

console.log(pass ? '\n✅ 全部测试通过' : '\n❌ 有测试未通过');
process.exit(pass ? 0 : 1);
