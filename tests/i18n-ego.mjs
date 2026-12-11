/**
 * i18n 浏览器走查（ego 驱动）：三页面 × 三语言 × 来回切换。
 *
 * 运行：ego-browser nodejs -e "await import('file:///.../tests/i18n-ego.mjs')"
 */
import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SITE = `${ROOT}/site`;
const PORT = 8796;

let fail = 0;
const results = [];
const ok = (c, m) => {
  results.push((c ? '  ✅ ' : '  ❌ ') + m);
  if (!c) fail++;
  console.log((c ? '  OK   ' : '  FAIL ') + m);
};

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.zip': 'application/zip'
};

const server = http.createServer(async (req, res) => {
  let p = decodeURIComponent(req.url.split('?')[0]);
  if (p === '/') p = '/index.html';
  try {
    const buf = await fs.readFile(path.join(SITE, p));
    res.writeHead(200, { 'content-type': TYPES[path.extname(p)] || 'application/octet-stream' });
    res.end(buf);
  } catch {
    res.writeHead(404);
    res.end('nf');
  }
});
await new Promise((r) => server.listen(PORT, '127.0.0.1', r));
const BASE = `http://127.0.0.1:${PORT}`;

const task = await taskSpace('vial-i18n');
const page = task.page('p1');

const PAGES = [
  ['首页', '/index.html'],
  ['MCP 文档', '/mcp.html'],
  ['功能页', '/app.html']
];

/* ------------------------------------------------ 切换器存在与可操作 */
console.log('\n■ 语言切换器');
for (const [name, url] of PAGES) {
  await page.goto(`${BASE}${url}`);
  await page.waitForTimeout(300);
  const sw = await page.evaluate(() => {
    const btn = document.querySelector('.vial-lang__btn');
    const opts = [...document.querySelectorAll('[data-vial-lang]')];
    if (!btn) return { found: false };
    const r = btn.getBoundingClientRect();
    // 「右上角」不看距视口右缘多少（容器居中、视口很宽时那是个无意义的数），
    // 看它是不是导航/顶栏里最右侧的可见控件
    const bar = document.querySelector('.site-nav, .topbar');
    const controls = [...bar.querySelectorAll('a[href], button')].filter((el) => {
      const b = el.getBoundingClientRect();
      return b.width > 0 && b.height > 0;
    });
    const rightmost = controls.reduce((a, b) => (b.getBoundingClientRect().right > a.getBoundingClientRect().right ? b : a), controls[0]);
    return {
      found: true,
      label: btn.getAttribute('aria-label'),
      cur: btn.querySelector('.vial-lang__cur').textContent,
      options: opts.map((o) => o.textContent),
      w: Math.round(r.width),
      h: Math.round(r.height),
      top: Math.round(r.top),
      isLast: rightmost === btn || btn.contains(rightmost),
      barTop: Math.round(bar.getBoundingClientRect().top)
    };
  });
  ok(sw.found, `${name}：切换器已挂载`);
  ok(sw.options && sw.options.join('|') === '中文|English|日本語', `${name}：三个选项用母语自称（${sw.options}）`);
  ok(sw.h >= 43 && sw.w >= 43, `${name}：触控区 ≥44px（${sw.w}×${sw.h}）`);
  ok(sw.isLast, `${name}：切换器是导航最右侧的控件`);
  ok(sw.top < 120, `${name}：位于页面顶部（top=${sw.top}px）`);
}

/* -------------------------------------------------- 三语言内容与还原 */
console.log('\n■ 三语言内容');
const EXPECT = {
  '/index.html': {
    zh: ['把密码装进瓶里，不留在聊天里。', '我要索取密码', '方案对比'],
    en: ['A password in a vial, not in your chat.', 'I want to request a password', 'How it compares'],
    ja: ['パスワードは瓶の中。チャットには残さない。', 'パスワードを請求したい', '方式の比較']
  },
  '/mcp.html': {
    zh: ['让 AI 索要密码，但密码不进对话', '工具清单', '安全约定'],
    en: ['Let AI ask for passwords without the password entering the conversation', 'Tool list', 'Security rules'],
    ja: ['AI にパスワードを請求させ、パスワードは会話に入れない', 'ツール一覧', 'セキュリティ規約']
  },
  '/app.html': {
    zh: ['我要索取密码', '生成索取链接', '口令'],
    en: ['I want to request a password', 'Generate the request link', 'Passphrase', 'Encrypt and generate the return link'],
    ja: ['パスワードを請求したい', 'リクエストリンクを生成', 'パスフレーズ', '暗号化して返送リンクを生成']
  }
};

for (const [name, url] of PAGES) {
  await page.goto(`${BASE}${url}?lang=zh`);
  await page.waitForTimeout(300);
  const orig = await page.evaluate(() => document.body.innerHTML);
  const zhTags = await page.evaluate(() => ({
    strong: document.querySelectorAll('strong').length,
    code: document.querySelectorAll('code').length,
    opt: document.querySelectorAll('.opt').length,
    dot: document.querySelectorAll('.dot').length,
    chip: document.querySelectorAll('.chip').length,
    ruleNum: document.querySelectorAll('.rule-num').length,
    chatWho: document.querySelectorAll('.chat__who').length
  }));

  for (const lang of ['en', 'ja']) {
    // ego 的 page.evaluate 只收一个参数、且 app.html 的 CSP 禁 eval，
    // 所以整段写成字符串表达式（与 site-ego.mjs 的 AUDIT 同一做法）
    const got = await page.evaluate(`(() => {
      window.VialI18n.setLang('${lang}');
      // 先剔掉 <script>/<style>：内联词典本身就含 {0} 字面量，不剔除会误判成泄漏
      const c = document.body.cloneNode(true);
      c.querySelectorAll('script, style').forEach((n) => n.remove());
      const text = c.textContent.replace(/\\s+/g, ' ');
      const count = (sel) => document.querySelectorAll(sel).length;
      return {
        text: text,
        htmlLang: document.documentElement.getAttribute('lang'),
        title: document.title,
        leaked: (text.match(/\\{\\d+\\}/g) || []).length,
        tags: {
          strong: count('strong'),
          code: count('code'),
          opt: count('.opt'),
          dot: count('.dot'),
          chip: count('.chip'),
          ruleNum: count('.rule-num'),
          chatWho: count('.chat__who')
        }
      };
    })()`);

    for (const text of EXPECT[url][lang]) {
      ok(got.text.includes(text), `${name} [${lang}]：含「${text}」`);
    }
    ok(got.htmlLang === lang, `${name} [${lang}]：html lang=${got.htmlLang}`);
    ok(got.leaked === 0, `${name} [${lang}]：无 {n} 占位符泄漏（${got.leaked}）`);
    const tagDiff = Object.keys(zhTags).filter((k) => got.tags[k] !== zhTags[k]);
    ok(tagDiff.length === 0, `${name} [${lang}]：内联标签数量不变${tagDiff.length ? '（差异：' + tagDiff.map((k) => `${k} ${zhTags[k]}→${got.tags[k]}`).join(', ') + '）' : ''}`);
  }

  // 切回中文：必须与初始 DOM 完全一致
  const back = await page.evaluate(() => {
    window.VialI18n.setLang('zh');
    return {
      html: document.body.innerHTML,
      htmlLang: document.documentElement.getAttribute('lang'),
      title: document.title
    };
  });
  if (back.html !== orig) {
    let i = 0;
    while (i < orig.length && i < back.html.length && orig[i] === back.html[i]) i++;
    console.log('  ↳ 首个差异 @' + i);
    console.log('    初始: ' + JSON.stringify(orig.slice(Math.max(0, i - 60), i + 120)));
    console.log('    还原: ' + JSON.stringify(back.html.slice(Math.max(0, i - 60), i + 120)));
  }
  ok(back.html === orig, `${name}：切回中文后 DOM 与初始完全一致`);
  ok(back.htmlLang === 'zh-CN', `${name}：切回中文后 html lang=zh-CN`);
}

/* ------------------------------------------- 任意顺序切换都从快照出发 */
console.log('\n■ 乱序切换');
await page.goto(`${BASE}/app.html?lang=zh`);
await page.waitForTimeout(300);
const origApp = await page.evaluate(() => document.body.innerHTML);
const seq = ['en', 'ja', 'en', 'zh', 'ja', 'zh', 'en', 'zh'];
for (const lang of seq) {
  const r = await page.evaluate(`(() => {
    window.VialI18n.setLang('${lang}');
    const c = document.body.cloneNode(true);
    c.querySelectorAll('script, style').forEach((n) => n.remove());
    return {
      lang: window.VialI18n.lang(),
      leaked: (c.textContent.match(/\\{\\d+\\}/g) || []).length
    };
  })()`);
  ok(r.lang === lang && r.leaked === 0, `切到 ${lang}：语言正确且无占位符泄漏`);
}
const finalApp = await page.evaluate(() => {
  window.VialI18n.setLang('zh');
  return document.body.innerHTML;
});
ok(finalApp === origApp, '乱序切换 8 次后 DOM 与初始完全一致');

/* ------------------------------------------------ 动态文案跟随语言 */
console.log('\n■ 动态文案');
await page.goto(`${BASE}/app.html?lang=zh`);
await page.waitForTimeout(300);

// 口令强度行是按输入值算的
await page.evaluate(() => {
  document.getElementById('c_pass').value = 'Abc12345';
  document.getElementById('c_pass2').value = 'Abc12345';
  document.getElementById('c_pass').dispatchEvent(new Event('input'));
});
const zhStrength = await page.evaluate(() => document.getElementById('c_strength').textContent);
ok(/强度/.test(zhStrength) && /已命中/.test(zhStrength), `中文强度行：${zhStrength}`);

const enStrength = await page.evaluate(() => {
  window.VialI18n.setLang('en');
  return document.getElementById('c_strength').textContent;
});
ok(/Strength/.test(enStrength) && /matched/.test(enStrength), `英文强度行：${enStrength}`);
ok(!/强度|已命中/.test(enStrength), '英文强度行无中文残留');

const jaStrength = await page.evaluate(() => {
  window.VialI18n.setLang('ja');
  return document.getElementById('c_strength').textContent;
});
ok(/強度/.test(jaStrength) && /一致/.test(jaStrength), `日文强度行：${jaStrength}`);

const zhAgain = await page.evaluate(() => {
  window.VialI18n.setLang('zh');
  return document.getElementById('c_strength').textContent;
});
ok(zhAgain === zhStrength, '切回中文强度行与初始一致');

// 规则标签
const enRules = await page.evaluate(() => {
  window.VialI18n.setLang('en');
  return [...document.querySelectorAll('#c_rules > div')].map((d) => d.textContent);
});
ok(enRules.some((r) => /8 characters/.test(r)), `规则标签已翻译：${enRules.join(' | ')}`);

// 「显示 / 隐藏」按钮
const showBtn = await page.evaluate(() => {
  window.VialI18n.setLang('en');
  const b = document.getElementById('c_show');
  const before = b.textContent;
  b.click();
  return { before, after: b.textContent };
});
ok(showBtn.before === 'Show' && showBtn.after === 'Hide', `显示/隐藏按钮：${showBtn.before} → ${showBtn.after}`);

/* ------------------------------------------------ 载入请求不报错 */
console.log('\n■ 载入请求（曾因变量遮蔽 t() 抛错）');
await page.goto(`${BASE}/app.html?lang=zh`);
await page.waitForTimeout(300);
const loadErr = await page.evaluate(() => {
  const errors = [];
  window.addEventListener('error', (e) => errors.push(e.message));
  document.getElementById('tab-fill').click();
  const ta = document.getElementById('reqPaste');
  ta.value = '';
  document.getElementById('reqLoad').click();
  return { errors, hint: document.getElementById('reqPasteHint').textContent };
});
ok(loadErr.errors.length === 0, `空输入点「载入请求」不抛错（${loadErr.errors.join('; ') || '无'}）`);
ok(/请先粘贴/.test(loadErr.hint), `给出提示：${loadErr.hint}`);

const enLoad = await page.evaluate(() => {
  window.VialI18n.setLang('en');
  return document.getElementById('reqPasteHint').textContent;
});
ok(/paste the request link/i.test(enLoad), `提示随语言切换：${enLoad}`);

/* ------------------------------------------------ 复制链接带当前语言说明 */
console.log('\n■ 复制链接的说明文案');
await page.goto(`${BASE}/app.html?lang=zh`);
await page.waitForTimeout(300);
const share = await page.evaluate(async () => {
  // 直接测文案生成：把 c_outLink 伪造成 http 链接后点复制
  const link = 'https://example.com/app.html#r=FAKE';
  document.getElementById('c_outLink').value = link;
  const captured = [];
  navigator.clipboard.writeText = (t) => {
    captured.push(t);
    return Promise.resolve();
  };
  const zh = (document.getElementById('c_copyLink').click(), captured.pop());
  window.VialI18n.setLang('en');
  document.getElementById('c_outLink').value = link;
  document.getElementById('c_copyLink').click();
  await new Promise((r) => setTimeout(r, 50));
  const en = captured.pop();
  return { zh, en, link };
});
ok(share.zh && share.zh.startsWith('请打开这个链接') && share.zh.endsWith(share.link), '中文：说明在前、链接在后');
ok(share.en && /Please open this link/.test(share.en) && share.en.endsWith(share.link), `英文：说明已切换（${share.en && share.en.slice(0, 40)}…）`);

/* ------------------------------------------------ 语言判定优先级 */
console.log('\n■ 语言判定');
await page.goto(`${BASE}/app.html?lang=en`);
await page.waitForTimeout(300);
const urlWins = await page.evaluate(() => window.VialI18n.lang());
ok(urlWins === 'en', `?lang=en 优先（${urlWins}）`);

await page.goto(`${BASE}/app.html`);
await page.waitForTimeout(300);
const stored = await page.evaluate(() => window.VialI18n.lang());
ok(stored === 'en', `localStorage 记住上次选择（${stored}）`);

const clean = await page.evaluate(() => {
  localStorage.removeItem('vial.lang');
  return true;
});
void clean;
await page.goto(`${BASE}/app.html`);
await page.waitForTimeout(300);
const detected = await page.evaluate(() => window.VialI18n.lang());
ok(['zh', 'en', 'ja'].includes(detected), `清掉存储后按浏览器语言判定（${detected}）`);

/* ------------------------------------------------ 静态页不内联词典 */
console.log('\n■ 产物形态');
const asset = await fs.readFile(path.join(SITE, "/assets/i18n.js"), "utf8");
ok(asset.length > 10000 && asset.includes('VialI18n.init'), `assets/i18n.js 已生成（${asset.length} 字节）`);

await page.goto(`${BASE}/app.html`);
await page.waitForTimeout(300);
const selfContained = await page.evaluate(() => ({
  externalScripts: [...document.querySelectorAll('script[src]')].length,
  externalLinks: [...document.querySelectorAll('link[rel="stylesheet"]')].length,
  hasI18n: typeof window.VialI18n === 'object'
}));
ok(selfContained.externalScripts === 0 && selfContained.externalLinks === 0, '功能页仍然零外链');
ok(selfContained.hasI18n, '功能页 i18n 已内联');


/* ------------------------------------------------ 复制按钮反馈随语言走 */
console.log('\n■ 复制按钮反馈');
await page.goto(`${BASE}/mcp.html?lang=zh`);
await page.waitForTimeout(300);
const fb = await page.evaluate(`(() => {
  const btn = document.querySelector('[data-copy-target="cfg-workbuddy"]');
  navigator.clipboard.writeText = () => Promise.resolve();
  window.VialI18n.setLang('en');
  const before = btn.textContent;
  btn.click();
  return { before: before };
})()`);
// 复制走的是 Promise，要等一拍才能看到反馈文案
await page.waitForTimeout(200);
const fbAfter = await page.evaluate(() => document.querySelector('[data-copy-target="cfg-workbuddy"]').textContent);
ok(/Copy/.test(fb.before), `英文界面按钮文案：${fb.before}`);
ok(fbAfter === 'Copied', `点击后反馈为英文：${fbAfter}`);

server.close();
await task.finish({ keep: false }).catch(() => {});

console.log('\n================ 汇总 ================');
console.log(results.join('\n'));
console.log(fail ? `\n❌ 共 ${fail} 项未通过` : '\n✅ 全部通过');
if (fail) throw new Error(`${fail} 项未通过`);
