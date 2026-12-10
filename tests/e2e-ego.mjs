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
import { fileURLToPath } from 'node:url';

// 用相对本文件的位置解析仓库根目录：写死绝对路径会随工作副本搬移而失效，
// 导致测试静默地去测另一份旧代码（曾经发生过）。
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PAGE_FILE = `${ROOT}/site/app.html`;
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
const server = http.createServer((req, res) => {
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end(html);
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
ok(refs.length === 0, '零外链资源（src/href 为 0）' + (refs.length ? ' → ' + refs.join(', ') : ''));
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
const fieldOrder = await page.evaluate(() =>
  Array.from(document.querySelectorAll('#fields input, #fields textarea')).map((el) => el.id)
);
ok(
  fieldOrder.join(',') === 'f_account,f_password,f_password_confirm,f_system,f_note',
  `填写页字段顺序为账号→密码→再次输入→系统/网址→备注（${fieldOrder.join(' → ')}）`
);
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
  await page.goto(BASE);
  await installAlertHook(page);
  await page.click('#tab-' + tab);
  await page.waitForTimeout(300);
  const a = await page.evaluate(AUDIT);
  ok(!a.overflow, `${tab} 无横向溢出（${a.scrollW}px）`);
  ok(a.smallTargets.length === 0, `${tab} 触控区 ≥44px` + (a.smallTargets.length ? ' → ' + a.smallTargets.slice(0, 3).join('; ') : ''));
  ok(a.smallInputs.length === 0, `${tab} 输入框 ≥16px` + (a.smallInputs.length ? ' → ' + a.smallInputs.slice(0, 3).join('; ') : ''));
  ok(a.wide.length === 0, `${tab} 无超宽元素` + (a.wide.length ? ' → ' + a.wide.slice(0, 3).join('; ') : ''));
}

// 口令行必须纵向：输入框占满，两个按钮依次整行；第二个口令框等宽且有提示
await page.goto(BASE);
await page.waitForSelector('#c_pass');
const rows = await page.evaluate(() => {
  const b = (id) => document.getElementById(id).getBoundingClientRect();
  return {
    passW: Math.round(b('c_pass').width),
    pass2W: Math.round(b('c_pass2').width),
    genW: Math.round(b('c_gen').width),
    showW: Math.round(b('c_show').width),
    passY: Math.round(b('c_pass').y),
    genY: Math.round(b('c_gen').y),
    showY: Math.round(b('c_show').y),
    hint: document.getElementById('c_matchHint') ? document.getElementById('c_matchHint').textContent : null,
    pass2Placeholder: document.getElementById('c_pass2').placeholder
  };
});
ok(rows.passW >= 280 && Math.abs(rows.passW - rows.pass2W) <= 2, `两个口令框等宽且占满内容区（${rows.passW}px / ${rows.pass2W}px）`);
ok(rows.genY > rows.passY && rows.showY > rows.genY, '移动端按钮纵向排列在口令框下方');
ok(rows.genW >= 280 && rows.showW >= 280, `按钮整行可点（${rows.genW}px / ${rows.showW}px）`);
ok(/请再次输入/.test(rows.pass2Placeholder || ''), '二次口令框有明确占位提示');

await page.fill('#c_pass', 'Abcdefg1');
await page.fill('#c_pass2', 'Abcdefg2');
await page.waitForTimeout(100);
const mismatch = await page.evaluate(() => document.getElementById('c_matchHint').textContent);
ok(/不一致/.test(mismatch), '二次口令输入后实时提示一致性');

await page.cdp('Emulation.clearDeviceMetricsOverride');

/* 8. 本机记忆 / 记住口令 / 自动链接 / 随机口令 */
console.log('\n■ 8. 本机记忆与随机口令');
await page.goto(BASE);
await page.evaluate(() => localStorage.clear());
await page.reload();
await page.waitForSelector('#c_pass');
const hasBaseField = await page.evaluate(() => !!document.getElementById('c_base'));
ok(!hasBaseField, '页面地址输入框已移除');

await page.fill('#c_label', '记忆测试用途');
await page.fill('#c_requester', '李四');
await page.fill('#c_note', '记忆测试说明');
await page.waitForTimeout(150);
await page.reload();
await page.waitForSelector('#c_label');
const mem = await page.evaluate(() => ({
  label: document.getElementById('c_label').value,
  requester: document.getElementById('c_requester').value,
  note: document.getElementById('c_note').value
}));
ok(mem.label === '记忆测试用途' && mem.requester === '李四' && mem.note === '记忆测试说明', '用途 / 称呼 / 给对方的话自动回填');

await page.click('#c_gen');
const gen = await page.evaluate(() => {
  const p = document.getElementById('c_pass').value;
  const kinds = [/[0-9]/, /[a-z]/, /[A-Z]/, /[^A-Za-z0-9\s]/].filter((r) => r.test(p)).length;
  return { pass: p, len: p.length, kinds: kinds, strength: document.getElementById('c_strength').textContent };
});
ok(gen.len === 16 && gen.kinds === 4, `随机生成 16 位四类字符（${gen.pass}，${gen.kinds} 类）`);
ok(/16 位随机口令/.test(gen.strength), '随机生成文案同步为 16 位');

await page.click('#c_remember');
const modalOn = await page.evaluate(() => !document.getElementById('rememberModal').classList.contains('hide'));
ok(modalOn, '勾选记住口令弹出同风格确认框');
await page.click('#rememberCancel');
const cancelled = await page.evaluate(() => ({
  checked: document.getElementById('c_remember').checked,
  hidden: document.getElementById('rememberModal').classList.contains('hide'),
  stored: localStorage.getItem('vial.rememberPass')
}));
ok(!cancelled.checked && cancelled.hidden && !cancelled.stored, '取消后不保存口令');

await page.click('#c_remember');
await page.click('#rememberConfirm');
const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('vial.rememberPass') || 'null'));
ok(!!stored && stored.pass === gen.pass && stored.exp - Date.now() > 6.9 * 86400000, '确认后口令明文存入本机并设 7 天过期');

await page.reload();
await page.waitForSelector('#c_pass');
const restored = await page.evaluate(() => ({
  pass: document.getElementById('c_pass').value,
  pass2: document.getElementById('c_pass2').value,
  checked: document.getElementById('c_remember').checked,
  strength: document.getElementById('c_strength').textContent
}));
ok(restored.pass === gen.pass && restored.pass2 === gen.pass && restored.checked, '刷新后自动回填已记住的口令');
ok(/已从本机恢复口令/.test(restored.strength), '恢复口令时给出本机设备提示');

await page.click('#c_create');
await page.waitForTimeout(2200);
const autoLink = await page.evaluate(() => document.getElementById('c_outLink').value);
ok(autoLink.startsWith(BASE + '#r='), '移除页面地址后仍自动生成当前页面请求链接');

await page.evaluate(() => localStorage.clear());

/* 9. v1 密钥模式的 #clreq= 请求链接（CLI --page-url 的产物） */
console.log('\n■ 9. #clreq= 请求链接（v1 密钥模式）');
{
  const cfg = {
    v: 1,
    rid: 'TESTRIDclreq01',
    exp: Date.now() + 3600_000,
    fp: 'TESTfp012345678',
    pub: 'BLpjkWbZLbspdIWCkHyY1af_3Ocp3BtIy0jXXPG6X3y9D535bY08aiXFF7HtrB6YZwz6zrtne243AgD0HR5NTeU',
    label: 'clreq 回归',
    requester: '张工',
    note: '仅查看日志',
    fields: ['system', 'account', 'password', 'note']
  };
  const b64 = Buffer.from(JSON.stringify(cfg), 'utf8').toString('base64url');

  await page.goto(`${BASE}#clreq=${b64}`);
  await installAlertHook(page);
  await page.waitForSelector('#f_account', { timeout: 15000 });
  const cl = await page.evaluate(() => ({
    hashCleared: !location.hash.includes('clreq'),
    tabsHidden: document.getElementById('tabs').classList.contains('hide'),
    formVisible: !document.getElementById('formBox').classList.contains('hide'),
    pasteHidden: document.getElementById('reqPasteBox').classList.contains('hide'),
    label: document.getElementById('rLabel').textContent,
    requester: document.getElementById('rRequester').textContent,
    note: document.getElementById('rNote').textContent,
    // 指纹不再展示给填写者：索取方一侧本来也看不到自己的指纹，口头核对无法执行
    noFp: !document.getElementById('rFp'),
    noFpBanner: !/公钥指纹/.test(document.getElementById('reqBox').innerText),
    err: document.getElementById('errBox').textContent
  }));
  ok(cl.hashCleared, '读取后立刻抹掉地址栏 #clreq 片段');
  ok(cl.tabsHidden && cl.formVisible && cl.pasteHidden, '直接进入填写模式（隐藏 tabs 与粘贴框）');
  ok(cl.label === 'clreq 回归' && cl.requester === '张工' && cl.note === '仅查看日志', '显示用途 / 请求方 / 说明');
  ok(cl.noFp && cl.noFpBanner, '不展示公钥指纹与核对提示');
  ok(!cl.err, '无错误提示');

  // 填完应产出 cl1 令牌（v1 用接收方公钥加密）
  await page.fill('#f_account', 'clreq_customer');
  await page.fill('#f_password', 'C1#req-测试-88');
  await page.fill('#f_password_confirm', 'C1#req-测试-88');
  await page.click('#f_submit');
  const v1tok = await pollValue(page, () => document.getElementById('f_outCode').value);
  ok(!!v1tok && v1tok.startsWith('cl1.'), `产出 cl1 令牌（${v1tok ? v1tok.length : 0} 字符）`);
  ok(!!v1tok && !v1tok.includes('clreq_customer') && !v1tok.includes('C1#req'), '令牌不含明文账号密码');

  // v1 是密钥模式，没有口令也没有「我要查看密码」页：文案不能沿用 v2 的说法
  const v1w = await page.evaluate(() => ({
    text: document.getElementById('f_result').innerText.replace(/\s+/g, ' '),
    lead: document.getElementById('f_resultLead').textContent,
    codeLabel: document.getElementById('f_outCodeLabel').textContent
  }));
  ok(!/口令/.test(v1w.text), 'v1 回传区不再提到口令');
  ok(!/我要查看密码/.test(v1w.text), 'v1 回传区不再提到「我要查看密码」');
  ok(/粘贴到对话里/.test(v1w.codeLabel), 'v1 提示把回传码粘贴回对话');

  // 本地文件 / 非 http 场景下没有可点击链接，不应留一个空输入框
  const linkState = await page.evaluate(() => ({
    labelHidden: document.getElementById('f_outLinkLabel').classList.contains('hide'),
    boxHidden: document.getElementById('f_outLink').classList.contains('hide'),
    btnHidden: document.getElementById('f_copyLink').classList.contains('hide')
  }));
  if (linkState.labelHidden) {
    ok(linkState.boxHidden && linkState.btnHidden, '无链接时整块隐藏（标签 / 输入框 / 按钮）');
  }

  // 损坏的 #clreq 链接应给出明确提示，而不是静默停在空白页
  await page.goto(`${BASE}#clreq=%%%broken%%%`);
  await page.waitForTimeout(400);
  const bad = await page.evaluate(() => ({
    err: document.getElementById('errBox').textContent,
    errVisible: !document.getElementById('errBox').classList.contains('hide'),
    formVisible: !document.getElementById('formBox').classList.contains('hide')
  }));
  ok(bad.errVisible && /损坏/.test(bad.err), '损坏的 #clreq 给出明确报错 → ' + bad.err.slice(0, 24));
  ok(!bad.formVisible, '损坏时不显示填写表单');

  // 过期链接应被拒绝
  const expired = { ...cfg, rid: 'TESTRIDclreq02', exp: Date.now() - 1000 };
  const eb64 = Buffer.from(JSON.stringify(expired), 'utf8').toString('base64url');
  await page.goto(`${BASE}#clreq=${eb64}`);
  await page.waitForTimeout(400);
  const exp = await page.evaluate(() => ({
    err: document.getElementById('errBox').textContent,
    formVisible: !document.getElementById('formBox').classList.contains('hide')
  }));
  ok(/已过期/.test(exp.err), '过期 #clreq 被拒 → ' + exp.err.slice(0, 24));
  ok(!exp.formVisible, '过期时不显示填写表单');

  // 同一标签页内换一条链接（hashchange）应重新路由
  const second = { ...cfg, rid: 'TESTRIDclreq03', label: '第二条链接' };
  const sb64 = Buffer.from(JSON.stringify(second), 'utf8').toString('base64url');
  await page.goto(`${BASE}#clreq=${b64}`);
  await page.waitForSelector('#f_account', { timeout: 15000 });
  await page.evaluate((h) => { location.hash = h; }, `#clreq=${sb64}`);
  await page.waitForTimeout(500);
  const sw = await page.evaluate(() => ({
    label: document.getElementById('rLabel').textContent,
    formVisible: !document.getElementById('formBox').classList.contains('hide')
  }));
  ok(sw.label === '第二条链接' && sw.formVisible, '同一标签页换链接后重新进入填写模式');

  await page.evaluate(() => localStorage.clear());
}

/* 10. 运行时健康 */
console.log('\n■ 10. 运行时健康');
const errs = await page.events().catch(() => []);
const exceptions = (errs || []).filter((e) => e.type === 'exception' || e.method === 'Runtime.exceptionThrown');
ok(exceptions.length === 0, '无未捕获异常' + (exceptions.length ? ' → ' + JSON.stringify(exceptions[0]).slice(0, 120) : ''));

server.close();
await task.finish({ keep: false }).catch(() => {});

console.log('\n================ 汇总 ================');
console.log(results.join('\n'));
console.log(fail ? `\n❌ 共 ${fail} 项未通过` : '\n✅ 全部通过');
if (fail) throw new Error(`${fail} 项未通过`);
