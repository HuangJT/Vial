/**
 * 把 skill/scripts/credlink.mjs 迁移为 bin/vial.mjs 的规范 CLI：
 *  - 密码学核心改用 src/core/crypto.cjs（与站点同一份）
 *  - page 命令改用 scripts/build.mjs 的 buildAppPage（产出与 site/app.html 同源）
 *  - 命令名与文案统一为 vial
 */
import fs from 'node:fs';
import path from 'node:path';

const SRC = 'skill/scripts/credlink.mjs';
const OUT = 'bin/vial.mjs';
let s = fs.readFileSync(SRC, 'utf8');

// 1) 头部注释与核心路径
s = s.replace(
  "const CORE_PATH = path.resolve(HERE, '..', 'assets', 'core.cjs');\nconst TEMPLATE_PATH = path.resolve(HERE, '..', 'assets', 'page.html');",
  "const ROOT = path.resolve(HERE, '..');\nconst CORE_PATH = path.join(ROOT, 'src', 'core', 'crypto.cjs');"
);

// 2) page 命令改为调用构建脚本
const oldPage = s.slice(s.indexOf('function cmdPage(flags) {'), s.indexOf('/* ------------------------------------------------------------------- main */'));
const newPage = `function cmdPage(flags) {
  if (!flags.out) {
    process.stdout.write(path.join(ROOT, 'src', 'app', 'app.html') + '\\n');
    return;
  }
  const out = path.resolve(flags.out);
  const r = writeAppPage(out);
  process.stdout.write(
    [
      \`✅ 已生成独立页面：\${r.path}（\${(r.bytes / 1024).toFixed(1)} KB）\`,
      '',
      '  这个文件同时承担三个角色（页面顶部可切换）：',
      '    ① 我要索取密码 —— 设置口令 → 复制请求链接/请求码发给对方',
      '    ② 我来填写密码 —— 对方粘贴请求码 → 填账号密码 → 复制回传链接发回',
      '    ③ 我要查看密码 —— 粘贴回传码 → 输入口令 → 看到明文',
      '',
      '  发送方式二选一：',
      '    a) 把这个文件直接发给对方（双击即可打开，无需任何服务）',
      '    b) 部署到任意 https 静态空间，页面会自动生成可点击链接',
      ''
    ].join('\\n')
  );
}

`;
s = s.replace(oldPage, newPage);

// 3) 引入构建脚本
s = s.replace(
  "const Core = require(CORE_PATH).useCrypto(webcrypto);",
  "const Core = require(CORE_PATH).useCrypto(webcrypto);\nconst { writeAppPage } = await import(pathToFileURL(path.join(ROOT, 'scripts', 'build.mjs')).href);"
);
s = s.replace("import { fileURLToPath } from 'node:url';", "import { fileURLToPath, pathToFileURL } from 'node:url';");

// 4) new 命令里内联页面的旧逻辑改为调用构建脚本
const oldNewPage = s.slice(s.indexOf('  // 内联核心 + 配置，产出完全自包含、零网络请求的页面'), s.indexOf('  const outDir ='));
const newNewPage = `  // 产出完全自包含、零网络请求的页面（与 site/app.html 同源）
  const html = buildAppPage({ config: cfg });

`;
s = s.replace(oldNewPage, newNewPage);
s = s.replace(
  "const { writeAppPage } = await import(pathToFileURL(path.join(ROOT, 'scripts', 'build.mjs')).href);",
  "const { buildAppPage, writeAppPage } = await import(pathToFileURL(path.join(ROOT, 'scripts', 'build.mjs')).href);"
);
s = s.replace('fs.writeFileSync(pagePath, html, { mode: 0o644 });', 'fs.writeFileSync(pagePath, html, { mode: 0o644 });');
s = s.replace("const pagePath = path.join(outDir, `credlink-${rid}.html`);", 'const pagePath = path.join(outDir, `vial-${rid}.html`);');

// 5) 文案统一为 vial
s = s.replace(/credlink\.mjs/g, 'vial.mjs');
s = s.replace(/credlink decrypt/g, 'vial decrypt');
s = s.replace(/credlink exec/g, 'vial exec');
s = s.replace(/credlink env/g, 'vial env');
s = s.replace(/credlink forget/g, 'vial forget');
s = s.replace(/credlink new/g, 'vial new');
s = s.replace(/credlink list/g, 'vial list');
s = s.replace(/credlink page/g, 'vial page');
s = s.replace(/credlink — /g, 'vial — ');
s = s.replace(/由 credlink 生成/g, '由 vial 生成');
s = s.replace(/任何 credlink 请求/g, '任何 vial 请求');
s = s.replace(/credlink 请求/g, 'vial 请求');
s = s.replace(/CREDLINK_HOME/g, 'VIAL_HOME');
s = s.replace(/CREDLINK_KEYDIR/g, 'VIAL_KEYDIR');
s = s.replace(/\.credlink/g, '.vial');
s = s.replace(/credlink-/g, 'vial-');

fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, s);
console.log('✅ 已生成', OUT, (s.length / 1024).toFixed(1) + 'KB');
console.log('   残留 credlink:', (s.match(/credlink/gi) || []).length, '处');
