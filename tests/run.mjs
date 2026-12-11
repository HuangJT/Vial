#!/usr/bin/env node
/**
 * 测试总入口
 *   node tests/run.mjs            跑全部（密码学 + i18n + ego 端到端 + CLI）
 *   node tests/run.mjs crypto     只跑密码学单测
 *   node tests/run.mjs i18n       只跑 i18n 静态校验
 *   node tests/run.mjs e2e        只跑功能页端到端（需要 ego-browser）
 *   node tests/run.mjs site       只跑官网与 MCP 页（需要 ego-browser）
 *   node tests/run.mjs i18n-e2e   只跑 i18n 三页面三语言（需要 ego-browser）
 *   node tests/run.mjs cli        只跑 CLI 与 MCP
 */
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const which = process.argv[2] || 'all';

function run(title, cmd, args) {
  console.log(`\n──────── ${title} ────────`);
  const r = spawnSync(cmd, args, { stdio: 'inherit', cwd: ROOT });
  return r.status === 0;
}

let pass = true;

if (which === 'all' || which === 'crypto') {
  pass = run('密码学单元测试', process.execPath, [path.join(ROOT, 'tests/crypto.test.mjs')]) && pass;
}

if (which === 'all' || which === 'i18n') {
  pass = run('i18n 静态校验', process.execPath, [path.join(ROOT, 'tests/i18n.mjs')]) && pass;
}

const ego = (title, file) => run(title, 'ego-browser', ['nodejs', '-e', `await import('file:///${path.join(ROOT, 'tests', file).replace(/\\/g, '/')}')`]);

if (which === 'all' || which === 'e2e') pass = ego('功能页端到端（ego）', 'e2e-ego.mjs') && pass;
if (which === 'all' || which === 'site') pass = ego('官网与 MCP 页（ego）', 'site-ego.mjs') && pass;
if (which === 'all' || which === 'i18n-e2e') pass = ego('i18n 三页面三语言（ego）', 'i18n-ego.mjs') && pass;
if (which === 'all' || which === 'cli') pass = run('CLI 与 MCP', process.execPath, [path.join(ROOT, 'tests/cli.mjs')]) && pass;

console.log(pass ? '\n✅ 全部测试通过' : '\n❌ 有测试未通过');
process.exit(pass ? 0 : 1);
