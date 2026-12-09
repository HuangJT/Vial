/**
 * Vial 端到端测试 —— 用 ego-browser 驱动真实浏览器
 *
 * 运行：ego-browser nodejs -e "await import('file:///C:/.../vial/tests/e2e-ego.mjs')"
 *
 * 注意（ego 约定）：
 *  - 脚本运行在 Node.js，不是页面里；浏览器端 JS 必须放进 page.evaluate()
 *  - 不继承 shell 环境变量、不在 shell 的 cwd，所以全部用绝对路径
 *  - 每个 page.evaluate 的回调里不能引用外部变量，需要传参
 */
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';

const ROOT = require('node:path').resolve(require('node:path').dirname(require('node:url').fileURLToPath(require('node:url').pathToFileURL(__filename).href)), '..');
const SITE = `${ROOT}/site`;
const PAGE_FILE = `${SITE}/app.html`;
const PASS = 'Tq7#vK2mXp4!';
const PORT = 8793;

let fail = 0;
const results = [];
const ok = (c, m) => {
  results.push((c ? '  ✅ ' : '  ❌ ') + m);
  if (!c) fail++;
  console.log((c ? '  OK   ' : '  FAIL ') + m);
};

/* ---------------------------------------------------------- 本地服务 */

const html = await fs.readFile(PAGE_FILE, 'utf8');
const server = http.createServer(async (req, res) => {
  let rel = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (rel === '/' || rel === '') rel = '/index.html';
  const siteRoot = path.resolve(SITE);
  const file = path.resolve(siteRoot, '.' + rel);
  if (!file.startsWith(siteRoot + path.sep) || !fsSync.existsSync(file) || !fsSync.statSync(file).isFile()) {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('not found');
    return;
  }
  const ext = path.extname(file);
  const type = ext === '.html' ? 'text/html; charset=utf-8' : ext === '.css' ? 'text/css; charset=utf-8' : 'application/octet-stream';
  res.writeHead(200, { 'content-type': type });
  res.end(await fs.readFile(file));
});
await new Promise((r) => server.listen(PORT, '0.0.0.0', r));
const lanIp = Object.values(os.networkInterfaces())
  .flat()
  .find((i) => i && i.family === 'IPv4' && !i.internal)?.address;

const BASE = `http://127.0.0.1:${PORT}/app.html`;
const INSECURE = lanIp ? `http://${lanIp}:${PORT}/app.html` : null;

/* ------------------------------------------------------------ 工具 */

async function installAlertHook(page) {
  await page.evaluate(() => {
    window.__alerts = [];
    window.alert = (m) => {
      window.__alerts.push(String(m));
    };
  });
}

async function pollValue(page, expr, timeout = 30000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    const v = await page.evaluate(expr);
    if (v) return v;
    await page.waitForTimeout(120);
  }
  return null;
}

/* ------------------------------------------------------------ 主流程 */

const task = await taskSpace('vial-e2e');
const page = task.page('p1');
console.log('task space:', task.spaceId, 'page:', page.label);

/* 1. 安全断言（静态） */
console.log('\n■ 1. 构建产物安全断言');
const refs = [...html.matchAll(/(?:src|href)\s*=\s*["']([^"']+)["']/g)].map((m) => m[1]);
const externalRefs = refs.filter((r) => /^(?:https?:)?\/\//i.test(r) || r.startsWith('/'));
ok(externalRefs.length === 0, '零外链资源（无 http/https/协议相对引用）' + (externalRefs.length ? ' → ' + externalRefs.join(', ') : ''));
ok(refs.every((r) => !/^(?:[a-z]+:)?\/\//i.test(r) && !r.startsWith('/')), '站内引用均为相对链接');
ok(/connect-src 'none'/.test(html), "CSP connect-src 'none'");
ok(/default-src 'none'/.test(html), "CSP default-src 'none'");
ok(!/\bfetch\(|XMLHttpRequest|sendBeacon|new Image\(|importScripts/.test(html), '无任何网络调用');
ok(html.includes('VialCore'), '密码学核心已内联');
ok(/至少 2 类/.test(html), '口令规则文案为「至少 2 类」');
ok(!html.includes('/*__VIAL_'), '构建占位符已全部替换');
ok(!/linear-gradient|radial-gradient/i.test(html), '无渐变');
ok(!/box-shadow:\s*(?!none)/i.test(html), '无重阴影');

/* 2. 口令规则 */
console.log('\n■ 2. 口令规则与一致性校验');
for (const weak of ['abcdefgh', 'ABCDEFGH', '12345678', 'Abcdef1']) {
  await page.goto(BASE);
  await installAlertHook(page);
  await page.fill('#c_pass', weak);
  await page.fill('#c_pass2', weak);
  await page.fill('#c_label', 'x');
  await page.click('#c_create');
  await page.waitForTimeout(500);
  const r = await page.evaluate(() => ({ alert: (window.__alerts || [])[0] || null, out: document.getElementById('c_outCode').value || '' }));
  ok(!r.out && !!r.alert, `"${weak}" 被拒 → ${(r.alert || '').slice(0, 44)}`);
}

await page.goto(BASE);
await installAlertHook(page);
await page.fill('#c_pass', 'abcdefg1');
await page.fill('#c_pass2', 'abcdefg1');
await page.fill('#c_label', 'x');
await page.click('#c_create');
await page.waitForTimeout(500);
const twoKind = await page.evaluate(() => ({
  alert: (window.__alerts || [])[0] || null,
  out: document.getElementById('c_outCode').value || ''
}));
ok(!!twoKind.out && !twoKind.alert, '两类字符口令 "abcdefg1" 被接受');

await page.goto(BASE);
await installAlertHook(page);
await page.fill('#c_pass', PASS);
await page.fill('#c_pass2', 'Tq7#vK2mXp4?');
await page.fill('#c_label', 'x');
await page.click('#c_create');
await page.waitForTimeout(400);
const mm = await page.evaluate(() => (window.__alerts || [])[0] || null);
ok(/不一致/.test(mm || ''), '两次口令不一致被拦');

/* 3. 三角色全流程 */
console.log('\n■ 3. 三角色全流程（索取 → 填写 → 查看）');
await page.goto(BASE);
await installAlertHook(page);
await page.fill('#c_pass', PASS);
await page.fill('#c_pass2', PASS);
await page.fill('#c_label', '排查订单同步异常');
await page.fill('#c_requester', '张工 · 技术支持');
await page.fill('#c_note', '仅用于查看日志');
await page.fill('#c_ttl', '120');
await page.click('#c_create');

const code = await pollValue(page, () => document.getElementById('c_outCode').value);
ok(!!code && code.startsWith('clr1.'), `① 生成请求码（${code ? code.length : 0} 字符）`);
ok(!!code && !code.includes(PASS), '请求码不含口令明文');

await page.goto(`${BASE}#r=${code}`);
await installAlertHook(page);
await page.waitForSelector('#f_account', { timeout: 15000 });
const meta = await page.evaluate(() => document.getElementById('rLabel').textContent + ' | ' + document.getElementById('rRequester').textContent);
await page.fill('#f_system', 'https://web.qinsilk.com/is/admin/');
await page.fill('#f_account', 'demo_customer_a');
await page.fill('#f_password', 'P@ssw0rd-测试-123');
await page.fill('#f_password_confirm', 'P@ssw0rd-测试-123');
await page.fill('#f_note', '临时只读账号');
await page.click('#f_submit');

const token = await pollValue(page, () => document.getElementById('f_outCode').value);
ok(!!token && token.startsWith('cl2.'), `② 生成回传码（${token ? token.length : 0} 字符）`);
ok(!!token && !token.includes('demo_customer_a') && !token.includes('P@ssw0rd'), '回传码不含明文账号密码');
ok(/排查订单同步异常/.test(meta), '填写页显示用途与请求方');

async function tryView(pass) {
  await page.goto(`${BASE}#c=${token}`);
  await installAlertHook(page);
  await page.waitForSelector('#v_pass', { timeout: 15000 });
  await page.fill('#v_pass', pass);
  await page.click('#v_btn');
  const start = Date.now();
  while (Date.now() - start < 30000) {
    const r = await page.evaluate(() => {
      const box = document.getElementById('v_box');
      if (!box.classList.contains('hide')) {
        return {
          ok: true,
          acc: document.getElementById('v_account').textContent,
          pwd: document.getElementById('v_password').textContent,
          label: document.getElementById('v_label').textContent,
          sys: document.getElementById('v_system').textContent,
          note: document.getElementById('v_note').textContent
        };
      }
      const e = document.getElementById('v_err');
      if (!e.classList.contains('hide') && e.textContent) return { ok: false, err: e.textContent };
      return null;
    });
    if (r) return r;
    await page.waitForTimeout(150);
  }
  return { ok: false, err: 'TIMEOUT' };
}

const s3 = await tryView(PASS);
ok(s3.ok, '③ 正确口令解密成功' + (s3.ok ? '' : ' → ' + s3.err));
if (s3.ok) {
  ok(s3.acc === 'demo_customer_a', '账号还原');
  ok(s3.pwd === 'P@ssw0rd-测试-123', '密码还原（含中文）');
  ok(s3.label === '排查订单同步异常', '用途可见');
  ok(s3.sys === 'https://web.qinsilk.com/is/admin/', '系统可见');
  ok(s3.note === '临时只读账号', '备注可见');
}

/* 4. 错误口令与篡改 */
console.log('\n■ 4. 错误口令与令牌篡改');
const s4 = await tryView('WrongPass#9');
ok(!s4.ok && /口令不正确/.test(s4.err || ''), '错误口令被拒');

const parts = token.split('.');
parts[10] = parts[10].slice(0, 5) + (parts[10][5] === 'A' ? 'B' : 'A') + parts[10].slice(6);
const tampered = parts.join('.');
await page.goto(`${BASE}#c=${tampered}`);
await installAlertHook(page);
await page.waitForSelector('#v_pass', { timeout: 15000 });
await page.fill('#v_pass', PASS);
await page.click('#v_btn');
await page.waitForTimeout(2500);
const s5 = await page.evaluate(() => {
  const e = document.getElementById('v_err');
  return { err: !e.classList.contains('hide') ? e.textContent : null, shown: !document.getElementById('v_box').classList.contains('hide') };
});
ok(!s5.shown && !!s5.err, '篡改后无法解密 → ' + (s5.err || '').slice(0, 40));

/* 5. 手动粘贴 + 标签页内换链接 */
console.log('\n■ 5. 手动粘贴与标签页内换链接');
await page.goto(BASE);
await installAlertHook(page);
await page.click('#tab-fill');
await page.fill('#reqPaste', code);
await page.click('#reqLoad');
await page.waitForSelector('#f_account', { timeout: 15000 });
const s6 = await page.evaluate(() => document.getElementById('rLabel').textContent);
ok(s6 === '排查订单同步异常', '手动粘贴请求码可载入');

await page.goto(BASE);
await installAlertHook(page);
await page.click('#tab-view');
await page.fill('#v_paste', token);
await page.click('#v_load');
await page.waitForSelector('#v_pass', { timeout: 15000 });
ok(true, '手动粘贴回传码可进入口令输入');

await page.goto(BASE);
await installAlertHook(page);
const before = await page.evaluate(() => !document.getElementById('sec-create').classList.contains('hide'));
await page.evaluate((c) => {
  location.hash = 'r=' + c;
}, code);
await page.waitForSelector('#f_account', { timeout: 15000 });
const s8 = await page.evaluate(() => ({
  after: !document.getElementById('sec-fill').classList.contains('hide'),
  hashCleaned: location.hash === ''
}));
ok(before && s8.after, '标签页内换链接会自动复位并重新路由');
ok(s8.hashCleaned, '读取后已抹除地址栏片段');

/* 6. 非安全上下文 */
console.log('\n■ 6. 非安全上下文（按钮必须有响应）');
if (!INSECURE) {
  console.log('  ⚠️  未找到局域网 IP，跳过');
} else {
  await page.goto(INSECURE);
  await installAlertHook(page);
  const r = await page.evaluate(async () => {
    const $ = (id) => document.getElementById(id);
    const out = { secure: window.isSecureContext, subtle: !!(window.crypto && window.crypto.subtle) };
    out.bootWarnHidden = $('bootWarn').classList.contains('hide');
    out.diagShown = !$('diagBox').classList.contains('hide');
    $('tab-fill').click();
    out.tabWorks = !$('sec-fill').classList.contains('hide');
    $('tab-create').click();
    $('c_pass').value = 'Tq7#vK2mXp4!';
    $('c_pass').dispatchEvent(new Event('input'));
    $('c_pass2').value = 'Tq7#vK2mXp4!';
    $('c_label').value = 'x';
    $('c_create').click();
    await new Promise((res) => setTimeout(res, 500));
    out.alert = (window.__alerts || [])[0] || null;
    out.noToken = !$('c_outCode').value;
    $('diagCopy').click();
    await new Promise((res) => setTimeout(res, 200));
    out.diagHint = $('diagHint').textContent;
    return out;
  });
  console.log(`     isSecureContext=${r.secure} crypto.subtle=${r.subtle}`);
  ok(r.bootWarnHidden, '脚本已运行（静态提示已撤掉）');
  ok(r.diagShown, '自动显示诊断卡片');
  ok(r.tabWorks, '标签按钮可切换（不再无响应）');
  ok(/Web Crypto/.test(r.alert || '') && /双击/.test(r.alert || ''), '点加密按钮弹出明确指引');
  ok(r.noToken, '不会静默产出错误内容');
  ok(/已复制|已为您选中|手动选中/.test(r.diagHint || ''), '复制诊断信息有兜底');
}

/* 7. 移动端 375px 审计 */
console.log('\n■ 7. 移动端 375px 审计');
await page.cdp('Emulation.setDeviceMetricsOverride', { width: 375, height: 812, deviceScaleFactor: 2, mobile: true });
const AUDIT = `(() => {
  const res = { innerW: window.innerWidth, scrollW: document.documentElement.scrollWidth, overflow: false, smallTargets: [], smallInputs: [], wide: [] };
  res.overflow = res.scrollW > res.innerW + 1;
  document.querySelectorAll('button, a[href], [role="button"], input[type="checkbox"], summary').forEach((el) => {
    const r = el.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) return;
    if (r.height < 43 || r.width < 43) res.smallTargets.push((el.textContent || el.tagName).trim().slice(0, 16) + ' ' + Math.round(r.width) + 'x' + Math.round(r.height));
  });
  document.querySelectorAll('input, textarea, select').forEach((el) => {
    const fs = parseFloat(getComputedStyle(el).fontSize);
    if (fs < 15.5) res.smallInputs.push((el.name || el.id || el.type || 'input') + ' ' + fs + 'px');
  });
  document.querySelectorAll('*').forEach((el) => {
    const r = el.getBoundingClientRect();
    if (r.width > res.innerW + 2 && r.height > 0) res.wide.push(el.tagName + '.' + String(el.className || '').slice(0, 24) + ' ' + Math.round(r.width));
  });
  return res;
})()`;
for (const tab of ['create', 'fill', 'view']) {
  await page.goto(BASE + '?v=d'); // 强制桌面版，避免设备仿真触发自动切换
  await installAlertHook(page);
  await page.click('#tab-' + tab);
  await page.waitForTimeout(300);
  const a = await page.evaluate(AUDIT);
  ok(!a.overflow, `${tab} 无横向溢出（${a.scrollW}px）`);
  ok(a.smallTargets.length === 0, `${tab} 触控区 ≥44px` + (a.smallTargets.length ? ' → ' + a.smallTargets.slice(0, 3).join('; ') : ''));
  ok(a.smallInputs.length === 0, `${tab} 输入框 ≥16px` + (a.smallInputs.length ? ' → ' + a.smallInputs.slice(0, 3).join('; ') : ''));
  ok(a.wide.length === 0, `${tab} 无超宽元素` + (a.wide.length ? ' → ' + a.wide.slice(0, 3).join('; ') : ''));
}
await page.cdp('Emulation.clearDeviceMetricsOverride');

/* 8. 运行时健康 */
console.log('\n■ 8. 运行时健康');
const errs = await page.events().catch(() => []);
const exceptions = (errs || []).filter((e) => e.type === 'exception' || e.method === 'Runtime.exceptionThrown');
ok(exceptions.length === 0, '无未捕获异常' + (exceptions.length ? ' → ' + JSON.stringify(exceptions[0]).slice(0, 120) : ''));

/* 9. 独立移动版（4 页）与版本切换 */
console.log('\n■ 9. 独立移动版与自动切换');
const M = BASE.replace(/\/app\.html$/, '') + '/m';
const mobileHtml = await fs.readFile(`${SITE}/m/request.html`, 'utf8');
const homeHtml = await fs.readFile(`${SITE}/m/index.html`, 'utf8');
ok(/navigator\.userAgent/.test(html) && /navigator\.userAgent/.test(mobileHtml) && /navigator\.userAgent/.test(homeHtml), '桌面页与移动页都含自动切换脚本');
ok(/\{"role":"request"\}/.test(mobileHtml), '移动索取页注入 role=request');
ok(/\{\s*"role":"fill"\s*\}/.test(await fs.readFile(`${SITE}/m/fill.html`, 'utf8')), '移动填写页注入 role=fill');
ok(/\{\s*"role":"view"\s*\}/.test(await fs.readFile(`${SITE}/m/view.html`, 'utf8')), '移动查看页注入 role=view');

await page.goto(`${M}/request.html?v=m`);
await installAlertHook(page);
const m0 = await page.evaluate(() => ({
  path: location.pathname,
  navShown: !document.getElementById('mobileNav').classList.contains('hide'),
  tabsHidden: document.getElementById('tabs').classList.contains('hide'),
  toDesktop: !document.getElementById('toDesktop').classList.contains('hide'),
  base: document.getElementById('c_base').value
}));
ok(/\/m\/request\.html$/.test(m0.path), '移动索取页在 ?v=m 下不被重定向');
ok(m0.navShown && m0.tabsHidden, '移动版显示独立导航、隐藏三标签');
ok(m0.toDesktop, '移动版提供「桌面版」入口');
ok(/\/m\/fill\.html$/.test(m0.base), '移动索取页生成指向 fill.html 的链接');

await page.fill('#c_pass', PASS);
await page.fill('#c_pass2', PASS);
await page.fill('#c_label', '移动端走查');
await page.fill('#c_requester', '张工');
await page.click('#c_create');
const mReqCode = await pollValue(page, "document.getElementById('c_outCode').value");
const mReqLink = await page.evaluate(() => document.getElementById('c_outLink').value);
ok(!!mReqCode && !mReqCode.includes(PASS), '移动索取页生成请求码且不含口令明文');
ok(/\/m\/fill\.html#r=/.test(mReqLink), '请求链接指向独立移动填写页');

await page.goto(`${M}/fill.html?v=m#r=${mReqCode}`);
await page.waitForSelector('#f_account', { timeout: 15000 });
await installAlertHook(page);
await page.fill('#f_system', '移动后台');
await page.fill('#f_account', 'mobile_user');
await page.fill('#f_password', 'MobileP@ss-测试');
await page.fill('#f_password_confirm', 'MobileP@ss-测试');
await page.click('#f_submit');
const mBackCode = await pollValue(page, "document.getElementById('f_outCode').value");
const mBackLink = await page.evaluate(() => document.getElementById('f_outLink').value);
ok(!!mBackCode && !/MobileP@ss/.test(mBackCode), '移动填写页生成回传码且不含明文');
ok(/\/m\/view\.html#c=/.test(mBackLink), '回传链接指向独立移动查看页');

await page.goto(`${M}/view.html?v=m#c=${mBackCode}`);
await page.waitForSelector('#v_pass', { timeout: 15000 });
await page.fill('#v_pass', PASS);
await page.click('#v_btn');
let mView = '';
for (let i = 0; i < 40; i++) {
  await page.waitForTimeout(250);
  mView = await page.evaluate(() => document.getElementById('v_password').textContent);
  if (mView === 'MobileP@ss-测试') break;
}
ok(mView === 'MobileP@ss-测试', '移动查看页输入口令后解密成功' + (mView === 'MobileP@ss-测试' ? '' : ' → ' + mView));

await page.goto(`${M}/index.html?v=m`);
await installAlertHook(page);
const mHome = await page.evaluate(() => ({
  hero: document.querySelector('.hero h1') ? document.querySelector('.hero h1').textContent.replace(/\s+/g, '') : '',
  links: [...document.querySelectorAll('a[href]')].map((a) => a.getAttribute('href'))
}));
ok(/把密码装进瓶里/.test(mHome.hero), '移动首页展示品牌主标题');
ok(['./request.html', './fill.html', './view.html', '../app.html?v=d'].every((h) => mHome.links.includes(h)), '移动首页四个入口齐全');

await page.goto(BASE + '?v=d');
await installAlertHook(page);
const d0 = await page.evaluate(() => ({
  path: location.pathname,
  toMobile: !document.getElementById('toMobile').classList.contains('hide'),
  navHidden: document.getElementById('mobileNav').classList.contains('hide')
}));
ok(/\/app\.html$/.test(d0.path) && d0.toMobile && d0.navHidden, '桌面页在 ?v=d 下保持桌面版并显示「移动版」入口');

server.close();
await task.finish({ keep: false }).catch(() => {});

console.log('\n================ 汇总 ================');
console.log(results.join('\n'));
console.log(fail ? `\n❌ 共 ${fail} 项未通过` : '\n✅ 全部通过');
if (fail) throw new Error(`${fail} 项未通过`);
