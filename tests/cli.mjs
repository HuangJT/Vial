/**
 * CLI 与 MCP 验证（普通 Node，无浏览器）
 *
 *   node tests/cli.mjs            v2 CLI + MCP
 *   node tests/cli.mjs --v1       额外校验 v1 令牌（需先跑 tests/v1-ego.mjs 生成 tmp-cli-e2e/token.txt）
 */
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { webcrypto } from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const Core = require(path.join(ROOT, 'src/core/crypto.cjs')).useCrypto(webcrypto);
const CLI = path.join(ROOT, 'bin/vial.mjs');
const MCP = path.join(ROOT, 'mcp/vial-mcp-server.mjs');
const TMP = path.join(ROOT, 'tmp-cli-e2e');
const doV1 = process.argv.includes('--v1');

let fail = 0;
const ok = (c, m) => {
  console.log((c ? '  ✅ ' : '  ❌ ') + m);
  if (!c) fail++;
};
const cli = (args, env = {}) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', env: { ...process.env, ...env }, cwd: ROOT });

/* ---------------------------------------------------------- v1 令牌 */
if (doV1) {
  console.log('\n■ v1 密钥模式（CLI 解密浏览器产出的令牌）');
  const token = fs.readFileSync(path.join(TMP, 'token.txt'), 'utf8').trim();
  const d = cli(['decrypt', token, '--key-dir', path.join(TMP, 'keys')]);
  ok(d.status === 0 && /\*\*\*/.test(d.stdout), 'decrypt 默认打码');
  const d2 = cli(['decrypt', token, '--key-dir', path.join(TMP, 'keys'), '--show', '--force']);
  ok(/v1_customer/.test(d2.stdout) && /V1#Pass-测试/.test(d2.stdout), 'decrypt --show 还原明文');
  const fg = cli(['forget', token, '--key-dir', path.join(TMP, 'keys')]);
  ok(fg.status === 0, 'forget 销毁私钥');
}

/* ---------------------------------------------------------- v2 CLI */
console.log('\n■ v2 口令模式（CLI decrypt，口令走环境变量）');
const PASS = 'Tq7#vK2mXp4!';
const req = await Core.createRequest({
  passphrase: PASS,
  rid: Core.b64u(Core._rand(10)),
  label: 'v2 CLI 验证',
  requester: 'probe',
  note: '',
  exp: Date.now() + 3600e3
});
const tok2 = await Core.sealForRequest({
  request: Core.decodeRequest(Core.encodeRequest(req)),
  payload: { v: 2, rid: req.rid, label: req.label, account: 'v2_customer', password: 'V2#Pass-测试', client_ts: Date.now() }
});

const noPass = cli(['decrypt', tok2]);
ok(noPass.status !== 0 && /PASSPHRASE/.test(noPass.stderr), '未提供口令时明确报错');
const wrong = cli(['decrypt', tok2], { CREDLINK_PASSPHRASE: 'WrongPass#9' });
ok(wrong.status !== 0 && /口令不正确/.test(wrong.stderr), '错误口令被拒绝');
const right = cli(['decrypt', tok2, '--show'], { CREDLINK_PASSPHRASE: PASS });
ok(/v2_customer/.test(right.stdout) && /V2#Pass-测试/.test(right.stdout), '正确口令还原明文');
const masked = cli(['decrypt', tok2], { CREDLINK_PASSPHRASE: PASS });
ok(masked.status === 0 && !/V2#Pass-测试/.test(masked.stdout), '默认打码，不回显明文');

/* ---------------------------------------------------------- MCP */
console.log('\n■ MCP Server');
function runMcp(msgs, env = {}) {
  const p = spawn(process.execPath, [MCP], { env: { ...process.env, VIAL_KEY_DIR: path.join(TMP, 'mcp-keys'), ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
  let out = '';
  p.stdout.on('data', (d) => (out += d));
  msgs.forEach((m, i) => setTimeout(() => p.stdin.write(JSON.stringify(m) + '\n'), 200 + i * 700));
  return new Promise((res) => {
    setTimeout(() => {
      p.kill();
      res(
        out
          .trim()
          .split('\n')
          .filter(Boolean)
          .map((l) => {
            try {
              return JSON.parse(l);
            } catch {
              return null;
            }
          })
          .filter(Boolean)
      );
    }, 200 + msgs.length * 700 + 3000);
  });
}

const msgs = await runMcp([
  { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'probe', version: '1' } } },
  { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
  { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'vial_request', arguments: { label: 'MCP 验证', requester: 'probe', ttl_minutes: 30, out_dir: TMP } } },
  { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'vial_status', arguments: {} } }
]);
const m1 = msgs.find((m) => m.id === 1);
const m2 = msgs.find((m) => m.id === 2);
const m3 = msgs.find((m) => m.id === 3);
const m4 = msgs.find((m) => m.id === 4);
ok(!!m1 && m1.result?.serverInfo?.name === 'vial', 'initialize 正常');
ok(!!m2 && (m2.result?.tools || []).length === 5, `tools/list 返回 ${m2 ? (m2.result?.tools || []).length : 0} 个工具`);
ok(!!m3 && /请求 ID/.test(m3.result?.content?.[0]?.text || ''), 'vial_request 生成请求');
ok(!!m4 && /有效|已过期/.test(m4.result?.content?.[0]?.text || ''), 'vial_status 列出请求');

// 未配置 VIAL_PAGE_URL 时必须明确说明「没有链接」并给出配置方法，
// 不能让 Agent 以为发出去的链接可用。
const noUrlText = m3?.result?.content?.[0]?.text || '';
ok(/没有生成可点击链接/.test(noUrlText), '未配 page_url 时明确提示没有链接');
ok(/VIAL_PAGE_URL/.test(noUrlText), '提示里给出 VIAL_PAGE_URL 配置方法');
ok(!/#clreq=/.test(noUrlText), '未配 page_url 时不产出 #clreq 链接');

// 设置 VIAL_PAGE_URL 后应默认生成可点击链接，并给出发给用户的话术
const withUrl = await runMcp(
  [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'probe', version: '1' } } },
    { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'vial_request', arguments: { label: 'URL 验证', requester: 'probe', out_dir: TMP } } }
  ],
  { VIAL_PAGE_URL: 'https://example.com/app.html' }
);
const urlText = withUrl.find((m) => m.id === 2)?.result?.content?.[0]?.text || '';
ok(/https:\/\/example\.com\/app\.html#clreq=/.test(urlText), 'VIAL_PAGE_URL 生效，默认生成 #clreq 链接');
ok(/复制回传码/.test(urlText), '给出用户可执行的下一步（复制回传码）');

// 显式传 page_url 应优先于环境变量
const explicit = await runMcp(
  [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'probe', version: '1' } } },
    {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'vial_request', arguments: { label: '显式 URL', requester: 'probe', out_dir: TMP, page_url: 'https://explicit.example/app.html' } }
    }
  ],
  { VIAL_PAGE_URL: 'https://env.example/app.html' }
);
const explicitText = explicit.find((m) => m.id === 2)?.result?.content?.[0]?.text || '';
ok(/https:\/\/explicit\.example\/app\.html#clreq=/.test(explicitText), '显式 page_url 优先于环境变量');
ok(!/env\.example/.test(explicitText), '环境变量未被误用');

console.log(fail ? `\n❌ 共 ${fail} 项未通过` : '\n✅ 全部通过');
process.exit(fail ? 1 : 0);
