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

/**
 * MCP 运行时需要的文件清单。
 * 这些文件必须留在用户本机（要写私钥、要 spawn 子进程），但可以通过站点分发，
 * 让 Agent 用一条命令下载安装，免去 clone 整个仓库。
 */
const RUNTIME_FILES = [
  'mcp/vial-mcp-server.mjs',
  'bin/vial.mjs',
  'scripts/build.mjs',
  'src/app/app.html',
  'src/app/app.js',
  'src/core/crypto.cjs',
  'site/assets/tokens.css',
  'package.json'
];

/**
 * 打包 MCP 运行时为 zip，发布到 site/vial-mcp.zip，供 Agent 一条命令下载安装。
 *
 * zip 格式自己写（store 无压缩），不依赖外部 zip 命令：
 * 仓库要求 Node ≥ 18，而 zlib.crc32 是 v22.2+ 才有的，所以 CRC32 自行实现。
 */
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[i] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** 生成一个 zip（仅 store 方法，Windows / macOS / Linux 均可直接解压） */
function makeZip(entries) {
  const chunks = [];
  const central = [];
  let offset = 0;
  for (const { name, data } of entries) {
    const nameBuf = Buffer.from(name, 'utf8');
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); // 本地文件头签名
    local.writeUInt16LE(20, 4); // 解压所需版本
    local.writeUInt16LE(0x0800, 6); // 通用标志：文件名为 UTF-8
    local.writeUInt16LE(0, 8); // 压缩方法 0 = store
    local.writeUInt16LE(0, 10); // 修改时间
    local.writeUInt16LE(0x21, 12); // 修改日期（1980-01-01）
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18); // 压缩后大小
    local.writeUInt32LE(data.length, 22); // 原始大小
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28); // 扩展字段长度
    chunks.push(local, nameBuf, data);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0); // 中央目录签名
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0x0800, 8);
    cd.writeUInt16LE(0, 10);
    cd.writeUInt16LE(0, 12);
    cd.writeUInt16LE(0x21, 14);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(data.length, 20);
    cd.writeUInt32LE(data.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt16LE(0, 30);
    cd.writeUInt16LE(0, 32);
    cd.writeUInt16LE(0, 34);
    cd.writeUInt16LE(0, 36);
    cd.writeUInt32LE(0, 38);
    cd.writeUInt32LE(offset, 42); // 本地头偏移
    central.push(cd, nameBuf);

    offset += local.length + nameBuf.length + data.length;
  }
  const centralBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); // 中央目录结束签名
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);
  return Buffer.concat([...chunks, centralBuf, end]);
}

/**
 * 打包运行时并发布到 site/vial-mcp.zip。
 * 目录结构与仓库一致，解压后直接 `node mcp/vial-mcp-server.mjs` 即可。
 *
 * 换行符统一成 LF：仓库里存的是 LF（Windows 上 core.autocrlf 会把工作区
 * 检出成 CRLF）。若直接读工作区文件，Windows 打的 zip 会比 Linux 上大几百字节，
 * 导致 CI 的「产物与源码一致」校验在 Linux 上失败。
 */
export function publishRuntime(outFile = path.join(ROOT, 'site/vial-mcp.zip')) {
  const entries = [];
  let bytes = 0;
  for (const rel of RUNTIME_FILES) {
    const src = path.join(ROOT, rel);
    if (!fs.existsSync(src)) throw new Error(`运行时缺少文件：${rel}`);
    const data = Buffer.from(fs.readFileSync(src, 'utf8').replace(/\r\n/g, '\n'), 'utf8');
    bytes += data.length;
    entries.push({ name: `vial-mcp/${rel.split(path.sep).join('/')}`, data });
  }
  // 清单随包分发：Agent 解压后可自检文件是否齐全
  const manifest = {
    entry: 'mcp/vial-mcp-server.mjs',
    files: RUNTIME_FILES,
    bytes,
    node: '>=18'
  };
  entries.push({
    name: 'vial-mcp/manifest.json',
    data: Buffer.from(JSON.stringify(manifest, null, 2) + '\n', 'utf8')
  });

  const zip = makeZip(entries);
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, zip);
  return { path: outFile, files: entries.length, rawBytes: bytes, zipBytes: zip.length };
}

// 直接运行：构建默认产物
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const i = process.argv.indexOf('--out');
  const out = i > -1 ? path.resolve(process.argv[i + 1]) : path.join(ROOT, 'site/app.html');
  const r = writeAppPage(out);
  console.log(`✅ 已构建 ${path.relative(ROOT, r.path) || r.path}（${(r.bytes / 1024).toFixed(1)} KB）`);

  const rt = publishRuntime();
  console.log(`✅ 已打包 MCP 运行时 ${path.relative(ROOT, rt.path)}（${rt.files} 个条目，${(rt.zipBytes / 1024).toFixed(1)} KB）`);
}
