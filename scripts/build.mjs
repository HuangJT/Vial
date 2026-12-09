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
  core: path.join(ROOT, 'src/core/crypto.cjs'),
  app: path.join(ROOT, 'src/app/app.js')
};

const MARK = {
  tokens: '/*__VIAL_TOKENS__*/',
  core: '/*__VIAL_CORE__*/',
  app: '/*__VIAL_APP__*/',
  config: '<script id="vial-config" type="application/json">null</script>'
};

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
  for (const m of Object.values(MARK)) {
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
    .replace(MARK.core, () => core)
    .replace(MARK.app, () => read(P.app))
    .replace(MARK.config, () => `<script id="vial-config" type="application/json">${cfgJson}</script>`);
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
  const out = i > -1 ? path.resolve(process.argv[i + 1]) : path.join(ROOT, 'site/app.html');
  const r = writeAppPage(out);
  console.log(`✅ 已构建 ${path.relative(ROOT, r.path) || r.path}（${(r.bytes / 1024).toFixed(1)} KB）`);
}
