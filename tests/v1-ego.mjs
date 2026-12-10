/**
 * v1 密钥模式的浏览器部分（ego 驱动）
 *
 * 前置：先在普通 shell 里执行
 *   node bin/vial.mjs new --label "v1 端到端" --requester probe --out tmp-cli-e2e --key-dir tmp-cli-e2e/keys --json > tmp-cli-e2e/req.json
 *
 * 本脚本：打开生成的内嵌配置页 → 填写 → 把 cl1 令牌写入 tmp-cli-e2e/token.txt
 */
import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

// 相对本文件解析仓库根目录，避免写死绝对路径后测到旧副本
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = `${ROOT}/tmp-cli-e2e`;
const PORT = 8797;

const req = JSON.parse(await fs.readFile(`${TMP}/req.json`, 'utf8'));
const file = req.page_path.split(/[\\/]/).pop();

const server = http.createServer(async (r, res) => {
  const p = r.url.split('?')[0].replace(/^\//, '');
  try {
    const buf = await fs.readFile(`${TMP}/${p}`);
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(buf);
  } catch {
    res.writeHead(404);
    res.end('nf');
  }
});
await new Promise((r) => server.listen(PORT, '127.0.0.1', r));

let fail = 0;
const results = [];
const ok = (c, m) => {
  results.push((c ? '  ✅ ' : '  ❌ ') + m);
  if (!c) fail++;
  console.log((c ? '  OK   ' : '  FAIL ') + m);
};

const task = await taskSpace('vial-v1');
const page = task.page('p1');
await page.goto(`http://127.0.0.1:${PORT}/${file}`);
await page.waitForSelector('#f_account', { timeout: 15000 });

const label = await page.evaluate(() => document.getElementById('rLabel').textContent);
ok(label === 'v1 端到端', '内嵌配置页自动进入填写模式');

await page.fill('#f_account', 'v1_customer');
await page.fill('#f_password', 'V1#Pass-测试');
await page.fill('#f_password_confirm', 'V1#Pass-测试');
await page.click('#f_submit');

let token = null;
for (let i = 0; i < 120; i++) {
  token = await page.evaluate(() => document.getElementById('f_outCode').value || null);
  if (token) break;
  await page.waitForTimeout(150);
}
ok(!!token && token.startsWith('cl1.'), `浏览器产出 cl1 令牌（${token ? token.length : 0} 字符）`);
ok(!!token && !token.includes('v1_customer') && !token.includes('V1#Pass'), '令牌不含明文账号密码');

if (token) await fs.writeFile(`${TMP}/token.txt`, token, 'utf8');

server.close();
await task.finish({ keep: false }).catch(() => {});

console.log('\n================ 汇总 ================');
console.log(results.join('\n'));
console.log(fail ? `\n❌ 共 ${fail} 项未通过` : '\n✅ 全部通过');
if (fail) throw new Error(`${fail} 项未通过`);
