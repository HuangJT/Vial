#!/usr/bin/env node
/**
 * Vial 构建脚本
 *
 *   node scripts/build.mjs            构建 site/app.html（单文件、零外链）
 *   node scripts/build.mjs --out x.html  输出到指定路径（CLI 的 page 命令用）
 *
 * 产物是「一个文件搞定三件事」的功能页：CSS、密码学核心、页面逻辑全部内联，
 * 因此可以直接双击打开（file://）、可以作为附件发送、也可以部署到任意 https 静态空间，
 * 且页面内不含任何外部资源引用（已由 CSP 禁止外发）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const P = {
  template: path.join(ROOT, 'src/app/app.html'),
  tokens: path.join(ROOT, 'site/assets/tokens.css'),
  siteCss: path.join(ROOT, 'site/assets/site.css'),
  core: path.join(ROOT, 'src/core/crypto.cjs'),
  app: path.join(ROOT, 'src/app/app.js'),
  mobileHome: path.join(ROOT, 'src/mobile/home.html')
};

const MARK = {
  tokens: '/*__VIAL_TOKENS__*/',
  siteCss: '/*__VIAL_SITE_CSS__*/',
  core: '/*__VIAL_CORE__*/',
  app: '/*__VIAL_APP__*/',
  switch: '/*__VIAL_SWITCH__*/',
  config: '<script id="vial-config" type="application/json">null</script>'
};

/**
 * 进入时自动切换桌面版 / 独立移动版。
 * - UA 命中移动端，或触摸设备且视口 ≤767px → 移动版
 * - ?v=d / ?v=m 强制指定版本，避免来回跳转
 * - 保留 #r= / #c= 片段，令牌不丢
 */
const SWITCH_JS = `(function () {
  try {
    if (location.protocol !== 'http:' && location.protocol !== 'https:') return;
    var path = location.pathname.replace(/\\\\/g, '/');
    var isMobilePath = /\\/m\\/[^/]*$/.test(path);
    var q = new URLSearchParams(location.search);
    var forced = q.get('v');
    if (forced === 'd' || forced === 'm') return;
    var ua = navigator.userAgent || '';
    var uaMobile = /Android|iPhone|iPad|iPod|Mobile|Windows Phone|BlackBerry|Opera Mini/i.test(ua);
    var coarse = (window.matchMedia && window.matchMedia('(pointer: coarse)').matches) || navigator.maxTouchPoints > 0;
    var mobile = uaMobile || (coarse && window.innerWidth <= 767);
    var target = null;
    if (mobile && !isMobilePath) {
      if (/(^|\\/)index\\.html$|\\/$/.test(path) || !/\\.html$/.test(path)) target = 'm/index.html';
      else if (/\\/app\\.html$/.test(path)) {
        var h = location.hash || '';
        target = /[#&]r=/.test(h) ? 'm/fill.html' : /[#&]c=/.test(h) ? 'm/view.html' : 'm/request.html';
      }
    } else if (!mobile && isMobilePath) {
      target = '../app.html';
    }
    if (!target) return;
    var base = path.replace(/[^/]*$/, '');
    var url = new URL(target, location.origin + base);
    var nq = new URLSearchParams(location.search);
    nq.set('v', mobile ? 'm' : 'd');
    url.search = nq.toString();
    url.hash = location.hash;
    location.replace(url.toString());
  } catch (e) {}
})();`;

function read(p) {
  if (!fs.existsSync(p)) throw new Error(`构建缺少文件：${p}`);
  return fs.readFileSync(p, 'utf8');
}

/**
 * 生成功能页 HTML
 * @param {object} [opts]
 * @param {object|null} [opts.config] 内嵌配置（v1 密钥模式用），null 表示通用页
 */
export function buildAppPage(opts = {}) {
  const { config = null } = opts;
  const tpl = read(P.template);
  for (const m of [MARK.tokens, MARK.switch, MARK.core, MARK.app, MARK.config]) {
    if (!tpl.includes(m)) throw new Error(`模板缺少占位符：${m}`);
  }
  // 核心代码里不能出现 </script，否则内联会截断脚本块
  const core = read(P.core);
  if (/<\/script/i.test(core)) throw new Error('crypto.cjs 含 </script，无法安全内联');

  const cfgJson = config
    ? JSON.stringify(config)
        .replace(/</g, '\\u003c')
        .replace(/>/g, '\\u003e')
        .replace(/&/g, '\\u0026')
    : 'null';

  return tpl
    .replace(MARK.tokens, () => read(P.tokens))
    .replace(MARK.switch, () => SWITCH_JS)
    .replace(MARK.core, () => core)
    .replace(MARK.app, () => read(P.app))
    .replace(MARK.config, () => `<script id="vial-config" type="application/json">${cfgJson}</script>`);
}

/** 构建独立移动版主页（静态页，只内联样式与切换脚本） */
export function buildMobileHome() {
  const tpl = read(P.mobileHome);
  for (const m of [MARK.tokens, MARK.siteCss, MARK.switch]) {
    if (!tpl.includes(m)) throw new Error(`移动首页模板缺少占位符：${m}`);
  }
  return tpl
    .replace(MARK.tokens, () => read(P.tokens))
    .replace(MARK.siteCss, () => read(P.siteCss))
    .replace(MARK.switch, () => SWITCH_JS);
}

export function writeAppPage(outPath, opts = {}) {
  const html = buildAppPage(opts);
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, html, { mode: 0o644 });
  return { path: outPath, bytes: Buffer.byteLength(html) };
}

// 直接运行：构建默认产物
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const i = process.argv.indexOf('--out');
  if (i > -1) {
    const out = path.resolve(process.argv[i + 1]);
    const r = writeAppPage(out);
    console.log(`✅ 已构建 ${path.relative(ROOT, r.path) || r.path}（${(r.bytes / 1024).toFixed(1)} KB）`);
  } else {
    const outputs = [];
    outputs.push(writeAppPage(path.join(ROOT, 'site/app.html')));
    for (const role of ['request', 'fill', 'view']) {
      outputs.push(writeAppPage(path.join(ROOT, `site/m/${role}.html`), { config: { role } }));
    }
    const home = buildMobileHome();
    const homePath = path.join(ROOT, 'site/m/index.html');
    fs.mkdirSync(path.dirname(homePath), { recursive: true });
    fs.writeFileSync(homePath, home, { mode: 0o644 });
    outputs.push({ path: homePath, bytes: Buffer.byteLength(home) });
    outputs.forEach((r) =>
      console.log(`✅ 已构建 ${path.relative(ROOT, r.path) || r.path}（${(r.bytes / 1024).toFixed(1)} KB）`)
    );
  }
}
