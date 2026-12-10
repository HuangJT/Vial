/**
 * Vial 官网页与 MCP 文档页验证（ego 驱动）
 *
 * 运行：ego-browser nodejs -e "await import('file:///C:/.../vial/tests/site-ego.mjs')"
 */
import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

// 相对本文件解析仓库根目录，避免写死绝对路径后测到旧副本
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SITE = `${ROOT}/site`;
const PORT = 8795;

let fail = 0;
const results = [];
const ok = (c, m) => {
  results.push((c ? '  ✅ ' : '  ❌ ') + m);
  if (!c) fail++;
  console.log((c ? '  OK   ' : '  FAIL ') + m);
};

const files = {
  '/': 'index.html',
  '/index.html': 'index.html',
  '/mcp.html': 'mcp.html',
  '/app.html': 'app.html',
  '/assets/tokens.css': 'assets/tokens.css',
  '/assets/site.css': 'assets/site.css',
  '/assets/logo.svg': 'assets/logo.svg',
  '/vial-mcp.zip': 'vial-mcp.zip'
};
const server = http.createServer(async (req, res) => {
  const p = req.url.split('?')[0];
  const f = files[p];
  if (!f) {
    res.writeHead(404);
    res.end('nf');
    return;
  }
  try {
    const buf = await fs.readFile(`${SITE}/${f}`);
    const type = f.endsWith('.css')
      ? 'text/css'
      : f.endsWith('.svg')
        ? 'image/svg+xml'
        : f.endsWith('.zip')
          ? 'application/zip'
          : 'text/html; charset=utf-8';
    res.writeHead(200, { 'content-type': type });
    res.end(buf);
  } catch (e) {
    res.writeHead(500);
    res.end(String(e.message));
  }
});
await new Promise((r) => server.listen(PORT, '127.0.0.1', r));
const BASE = `http://127.0.0.1:${PORT}`;

const task = await taskSpace('vial-site');
const page = task.page('p1');

/* ---------------------------------------------------------- 官网内容 */
console.log('\n■ 官网首页内容');
await page.goto(`${BASE}/`);
const home = await page.evaluate(() => document.body.innerText.replace(/\s+/g, ' '));
const need = [
  ['主标题', '把密码装进瓶里，不留在聊天里。'],
  ['徽章', '无服务端'],
  ['主按钮', '我要索取密码'],
  ['次按钮', 'AI 客户端接入'],
  ['痛点 1', '群聊会记住一切'],
  ['痛点 2', '邮件会留存多年'],
  ['痛点 3', 'AI 会把它写进上下文'],
  ['步骤 1', '设置口令，复制链接发给对方'],
  ['步骤 2', '对方在浏览器里填写'],
  ['步骤 3', '你打开链接，输入口令查看'],
  ['安全 1', '链接可以公开'],
  ['安全 2', '对方不需要知道口令'],
  ['安全 3', '没有服务器'],
  ['对比', '方案对比'],
  ['限制 1', '没有阅后即焚'],
  ['限制 2', '口令可被离线爆破'],
  ['页脚', '© 2026 Vial 瓶中信']
];
for (const [label, text] of need) ok(home.includes(text), `${label}：${text}`);
ok(!home.includes('创建密信'), '无「创建密信」残留');
ok(!home.includes('2025'), '无 2025 残留');

/* ---------------------------------------------------------- MCP 内容 */
console.log('\n■ MCP 文档页内容');
await page.goto(`${BASE}/mcp.html`);
const mcp = await page.evaluate(() => document.body.innerText.replace(/\s+/g, ' '));
for (const [label, text] of [
  ['Hero 标题', '让 AI 索要密码，但密码不进对话'],
  ['工具 vial_request', 'vial_request'],
  ['工具 vial_status', 'vial_status'],
  ['工具 vial_use', 'vial_use'],
  ['工具 vial_reveal', 'vial_reveal'],
  ['工具 vial_forget', 'vial_forget'],
  ['客户端 WorkBuddy', 'WorkBuddy'],
  ['客户端 Claude Code', 'Claude Code'],
  ['客户端 Codex', 'Codex'],
  ['客户端 Cursor', 'Cursor'],
  ['用法示例', '用法示例'],
  ['示例令牌', 'cl1.'],
  ['安全约定', '安全约定'],
  ['规则 01', '口令与私钥永不进入聊天'],
  ['规则 02', '优先用 vial_use'],
  ['规则 03', '用完调用 vial_forget'],
  ['规则 04', '提醒对方改密码'],
  ['排错', '排错'],
  ['页脚', '© 2026 Vial 瓶中信'],
  // 安装步骤必须可照做：前置条件、验证方法、链接 vs 附件的关键开关
  ['Node 版本要求', 'Node ≥ 18'],
  ['方式一', '让 Agent 自己装'],
  ['方式二', '手动配置'],
  ['zip 下载', 'vial-mcp.zip'],
  ['验证安装', '验证装好了'],
  ['重启提示', '新开一个回合'],
  ['验证方法', 'vial_status'],
  ['VIAL_PAGE_URL 说明', 'VIAL_PAGE_URL'],
  ['Agent Skill 安装', 'Agent Skill']
]) {
  ok(mcp.includes(text), `${label}：${text}`);
}

// 四个客户端配置都必须带 VIAL_PAGE_URL，否则 Agent 只能发附件
const cfgHasUrl = await page.evaluate(() =>
  ['cfg-workbuddy', 'cfg-claude', 'cfg-codex', 'cfg-cursor'].map((id) => {
    const el = document.getElementById(id);
    return { id, has: !!el && el.textContent.includes('VIAL_PAGE_URL') };
  })
);
cfgHasUrl.forEach((c) => ok(c.has, `${c.id} 配置含 VIAL_PAGE_URL`));

// 「让 Agent 自己装」的提示词必须用当前域名，且 zip 真的能下载
const auto = await page.evaluate(() => {
  const el = document.getElementById('cfg-auto');
  return { text: el ? el.textContent : '' };
});
ok(auto.text.length > 200, '自动安装提示词已生成');
ok(auto.text.includes(`${BASE}/vial-mcp.zip`), '提示词里的 zip 地址指向当前域名');
ok(auto.text.includes('VIAL_PAGE_URL'), '提示词要求配置 VIAL_PAGE_URL');
ok(/解压/.test(auto.text) && /mcp\/vial-mcp-server\.mjs/.test(auto.text), '提示词说明解压后的入口路径');

// zip 必须真的能下载（否则方式一整条路径是空的）
const zipRes = await page.fetch(`${BASE}/vial-mcp.zip`, { method: 'HEAD' }).catch(() => null);
ok(!!zipRes && zipRes.status === 200, `vial-mcp.zip 可下载（HTTP ${zipRes ? zipRes.status : 'ERR'}）`);

/* 复制按钮 */
console.log('\n■ 复制按钮');
await page.goto(`${BASE}/mcp.html`);
const copyOk = await page.evaluate(() => {
  const btn = document.querySelector('[data-copy-target="cfg-workbuddy"]');
  if (!btn) return { found: false };
  btn.click();
  return { found: true, text: btn.textContent };
});
ok(copyOk.found, '复制按钮存在');
await page.waitForTimeout(300);
const after = await page.evaluate(() => document.querySelector('[data-copy-target="cfg-workbuddy"]').textContent);
ok(/已复制|已选中/.test(after), '点击后有反馈 → ' + after);

/* 链接可达 */
console.log('\n■ 链接可达');
const links = await page.evaluate(() => [...document.querySelectorAll('a[href]')].map((a) => a.getAttribute('href')));
const internal = [...new Set(links.filter((h) => h && !h.startsWith('#') && !h.startsWith('http')))];
for (const href of internal) {
  const target = href.split('#')[0] || 'index.html';
  const r = await page.fetch(`${BASE}/${target}`);
  ok(r.status === 200, `${href} → HTTP ${r.status}`);
}

/* 移动端审计 */
console.log('\n■ 移动端 375px 审计');
await page.cdp('Emulation.setDeviceMetricsOverride', { width: 375, height: 812, deviceScaleFactor: 2, mobile: true });
const AUDIT = `(() => {
  const res = { innerW: window.innerWidth, scrollW: document.documentElement.scrollWidth, overflow: false, smallTargets: [], wide: [] };
  res.overflow = res.scrollW > res.innerW + 1;
  document.querySelectorAll('button, a[href], [role="button"]').forEach((el) => {
    const r = el.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) return;
    if (r.height < 43 || r.width < 43) res.smallTargets.push((el.textContent || el.tagName).trim().slice(0, 16) + ' ' + Math.round(r.width) + 'x' + Math.round(r.height));
  });
  document.querySelectorAll('*').forEach((el) => {
    const r = el.getBoundingClientRect();
    if (r.width > res.innerW + 2 && r.height > 0) res.wide.push(el.tagName + '.' + String(el.className || '').slice(0, 24) + ' ' + Math.round(r.width));
  });
  return res;
})()`;
for (const [name, url] of [['官网', '/'], ['MCP 文档', '/mcp.html']]) {
  await page.goto(`${BASE}${url}`);
  await page.waitForTimeout(300);
  const a = await page.evaluate(AUDIT);
  ok(!a.overflow, `${name} 无横向溢出（${a.scrollW}px）`);
  ok(a.smallTargets.length === 0, `${name} 触控区 ≥44px` + (a.smallTargets.length ? ' → ' + a.smallTargets.slice(0, 3).join('; ') : ''));
  ok(a.wide.length === 0, `${name} 无超宽元素` + (a.wide.length ? ' → ' + a.wide.slice(0, 3).join('; ') : ''));
}
// 移动端对比表应切换为堆叠卡片
await page.goto(`${BASE}/`);
await page.waitForTimeout(300);
const cmp = await page.evaluate(() => ({
  table: getComputedStyle(document.querySelector('.cmp-table')).display,
  cards: getComputedStyle(document.querySelector('.cmp-cards')).display
}));
ok(cmp.table === 'none' && cmp.cards === 'block', `移动端对比区切换为堆叠卡片（表格 ${cmp.table} / 卡片 ${cmp.cards}）`);

// 移动端文档表应切换为卡片，且「作用」列不再被挤成每行两三个字
await page.goto(`${BASE}/mcp.html`);
await page.waitForTimeout(300);
const doc = await page.evaluate(() => {
  const tables = [...document.querySelectorAll('.doc-table')];
  return tables.map((t) => {
    const firstRow = t.querySelectorAll('tbody tr')[0];
    const actionTd = firstRow.children[1];
    const fs = parseFloat(getComputedStyle(actionTd).fontSize);
    const w = actionTd.getBoundingClientRect().width;
    return {
      table: getComputedStyle(t).display,
      thead: getComputedStyle(t.querySelector('thead')).display,
      rows: t.querySelectorAll('tbody tr').length,
      // 作用列每行大约能放几个字
      charsPerLine: Math.floor(w / fs),
      // 卡片内不应残留表格的固定列宽
      keyWidth: Math.round(firstRow.querySelector('.col-key').getBoundingClientRect().width),
      contentWidth: Math.round(firstRow.getBoundingClientRect().width)
    };
  });
});
doc.forEach((d, i) => {
  ok(d.table === 'block' && d.thead === 'none', `文档表 ${i + 1} 切换为卡片（表格 ${d.table} / 表头 ${d.thead}）`);
  ok(d.charsPerLine >= 12, `文档表 ${i + 1}「作用」列每行 ≥12 字（实测约 ${d.charsPerLine} 字）`);
  ok(d.keyWidth < d.contentWidth, `文档表 ${i + 1} 首列不再占用固定列宽（${d.keyWidth}px / 内容区 ${d.contentWidth}px）`);
});

// 桌面端必须仍是表格
await page.cdp('Emulation.clearDeviceMetricsOverride');
await page.goto(`${BASE}/mcp.html`);
await page.waitForTimeout(300);
const desk = await page.evaluate(() => {
  const t = document.querySelector('.doc-table');
  return { table: getComputedStyle(t).display, thead: getComputedStyle(t.querySelector('thead')).display };
});
ok(desk.table === 'table' && desk.thead === 'table-header-group', `桌面端仍为表格（表格 ${desk.table} / 表头 ${desk.thead}）`);


await page.cdp('Emulation.clearDeviceMetricsOverride');

server.close();
await task.finish({ keep: false }).catch(() => {});

console.log('\n================ 汇总 ================');
console.log(results.join('\n'));
console.log(fail ? `\n❌ 共 ${fail} 项未通过` : '\n✅ 全部通过');
if (fail) throw new Error(`${fail} 项未通过`);
