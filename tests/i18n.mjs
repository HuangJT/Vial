#!/usr/bin/env node
/**
 * i18n 静态校验（零依赖，纯 Node，CI 可跑）
 *
 *   node tests/i18n.mjs
 *
 * 检查三件事，都是浏览器走查查不出来的「词典与源码不同步」：
 *   1. 三个页面 + app.js + Core 里的每个 key，en/ja 都有译文
 *   2. 含内联标签的元素，译文里的 {n} 占位符个数与子元素数量一致
 *   3. 词典里没有漏出中文、没有空值、en/ja 条目数一致
 *
 * 之所以要有这一层：漏一条译文或写错占位符，页面不会报错，只会把中文
 * 混在英文界面里——靠人眼走查很容易漏过去。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const readJson = (rel) => JSON.parse(read(rel));

let fail = 0;
const ok = (c, m) => {
  if (!c) fail++;
  console.log((c ? '  OK   ' : '  FAIL ') + m);
  return c;
};

const norm = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const CJK = /[\u4e00-\u9fff]/;

/* ------------------------------------------------------------ 迷你 HTML 解析 */

const VOID = new Set(['meta', 'link', 'br', 'hr', 'img', 'input', 'source', 'area', 'base', 'col', 'embed', 'param', 'track', 'wbr']);
const RAW = new Set(['script', 'style']);
/** 与 i18n.js 的 SKIP_TAGS 对应：这些标签里的内容不参与翻译 */
const SKIP = new Set(['script', 'style', 'pre', 'svg', 'textarea']);
const ATTRS = ['placeholder', 'title', 'aria-label', 'alt', 'data-label'];

function parse(src) {
  const root = { tag: '#root', attrs: {}, children: [], parent: null };
  let cur = root;
  const re = /<!--[\s\S]*?-->|<!DOCTYPE[^>]*>|<\/([a-zA-Z][\w-]*)\s*>|<([a-zA-Z][\w-]*)((?:\s+[^\s/>=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s">]+))?)*)\s*(\/?)>|([^<]+)/g;
  let m;
  while ((m = re.exec(src))) {
    if (m[1]) {
      let p = cur;
      while (p && p.tag !== m[1].toLowerCase()) p = p.parent;
      if (p && p.parent) cur = p.parent;
    } else if (m[2]) {
      const tag = m[2].toLowerCase();
      const attrs = {};
      for (const a of m[3].matchAll(/([^\s/>=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s">]+)))?/g)) {
        attrs[a[1].toLowerCase()] = a[2] ?? a[3] ?? a[4] ?? '';
      }
      const node = { tag, attrs, children: [], parent: cur };
      cur.children.push(node);
      if (!m[4] && !VOID.has(tag)) {
        if (RAW.has(tag)) {
          const end = src.indexOf('</' + tag, re.lastIndex);
          node.children.push({ tag: '#text', value: src.slice(re.lastIndex, end < 0 ? src.length : end), children: [], parent: node });
          re.lastIndex = end < 0 ? src.length : end;
        } else cur = node;
      }
    } else if (m[5] !== undefined) {
      cur.children.push({ tag: '#text', value: m[5], children: [], parent: cur });
    }
  }
  return root;
}

const textOf = (n) => (n.tag === '#text' ? n.value : (n.children || []).map(textOf).join(''));

/** 按 i18n.js 的 collect() 规则收集元素：返回 key → 子元素个数 */
function collectElements(src, file) {
  const tree = parse(src);
  const out = new Map();
  const walk = (n, skipped) => {
    const skip = skipped || (n.tag !== '#root' && SKIP.has(n.tag));
    if (n.tag === '#text') return;
    if (!skip) {
      // 与 i18n.js 一致：只有「直接子文本含中文」的元素才是翻译目标
      const hasCjk = (n.children || []).some((c) => c.tag === '#text' && CJK.test(c.value));
      if (hasCjk) {
        const key = norm(textOf(n));
        const kids = (n.children || []).filter((c) => c.tag !== '#text').length;
        if (key && !out.has(key)) out.set(key, { kids, file, tag: n.tag });
      }
      for (const a of ATTRS) {
        const v = n.attrs && n.attrs[a];
        if (v && CJK.test(v)) {
          const k = norm(v);
          if (k && !out.has(k)) out.set(k, { kids: 0, file, tag: `${n.tag}[${a}]` });
        }
      }
    }
    (n.children || []).forEach((c) => walk(c, skip));
  };
  walk(tree, false);
  return out;
}

/* ------------------------------------------------------------------ 收集 key */

const PAGES = ['src/app/app.html', 'site/index.html', 'site/mcp.html'];
const elements = new Map();
for (const f of PAGES) {
  for (const [k, v] of collectElements(read(f), f)) {
    if (!elements.has(k)) elements.set(k, v);
  }
}

// app.js 里的动态 key。
// t('…') 只有一个参数；setMsg / fatal 的第一个参数是元素 id（不是 key），
// 所以这两个要从第二个参数取。
const Q = String.fromCharCode(39);
const DQ = String.fromCharCode(34);
const BS = String.fromCharCode(92);

function literals(src, fnName, argIndex) {
  const out = new Set();
  // argIndex=1 时必须真的跳过一个参数：setMsg 的第一个参数是元素 id，不是 key。
  // 写成可选的话 setMsg('errBox', …) 会把 'errBox' 当成 key 报「缺译文」。
  const skip = argIndex === 0 ? '' : '[A-Za-z0-9_$]+\\s*,\\s*';
  for (const q of [Q, DQ]) {
    const re = new RegExp('\\b' + fnName + '\\(\\s*' + skip + q + '((?:[^' + q + BS + BS + ']|' + BS + BS + '.)*)' + q, 'g');
    for (const m of src.matchAll(re)) out.add(m[1]);
  }
  return out;
}
const appjs = read('src/app/app.js');
const dynamic = new Set([
  ...literals(appjs, 't', 0),
  ...literals(appjs, 'setMsg', 1),
  ...literals(appjs, 'fatal', 0)
]);

// Core 抛出的中文错误串（共享核心不带 i18n 依赖，页面侧按原文查词典）
const core = read('src/core/crypto.cjs');
const coreKeys = new Set();
for (const q of [Q, DQ]) {
  const re = new RegExp(q + '((?:[^' + q + BS + BS + '\\n]|' + BS + BS + '.)*[\u4e00-\u9fff](?:[^' + q + BS + BS + '\\n]|' + BS + BS + '.)*)' + q, 'g');
  for (const m of core.matchAll(re)) coreKeys.add(m[1]);
}

const en = readJson('src/i18n/en.json');
const ja = readJson('src/i18n/ja.json');

/* ------------------------------------------------------------------ 校验 */

console.log('\n■ 词典规模');
console.log(`  元素级 key ${elements.size} · 动态 key ${dynamic.size} · Core 错误串 ${coreKeys.size}`);
ok(Object.keys(en).length === Object.keys(ja).length, `en/ja 条目数一致（${Object.keys(en).length} / ${Object.keys(ja).length}）`);

console.log('\n■ key 覆盖（每个 key 都要有译文）');
const all = new Map(); // key → 来源
for (const [k, v] of elements) all.set(k, `${v.file} <${v.tag}>`);
for (const k of dynamic) all.set(norm(k), 'src/app/app.js');
for (const k of coreKeys) all.set(norm(k), 'src/core/crypto.cjs');
all.set('语言', 'src/i18n/i18n.js（切换器 aria-label）');

for (const [lang, dict] of [['en', en], ['ja', ja]]) {
  const missing = [...all.keys()].filter((k) => !(k in dict));
  ok(missing.length === 0, `${lang}：${all.size} 个 key 全部有译文` + (missing.length ? ` → 缺 ${missing.length} 条` : ''));
  missing.slice(0, 20).forEach((k) => console.log(`         缺 ${JSON.stringify(k)}  ← ${all.get(k)}`));
}

console.log('\n■ 占位符与子元素数量一致');
let phBad = 0;
for (const [lang, dict] of [['en', en], ['ja', ja]]) {
  for (const [key, meta] of elements) {
    if (!meta.kids) continue;
    const val = dict[key];
    if (val === undefined) continue; // 上面已报过
    const idx = [...val.matchAll(/\{(\d+)\}/g)].map((m) => Number(m[1]));
    const unique = new Set(idx);
    const good = idx.length === meta.kids && unique.size === meta.kids && [...unique].every((i) => i < meta.kids);
    if (!good) {
      phBad++;
      console.log(`         [${lang}] ${JSON.stringify(key)}`);
      console.log(`                子元素 ${meta.kids} 个，译文占位符 [${idx.join(', ')}]  ← ${meta.file}`);
    }
  }
}
ok(phBad === 0, '含内联标签的 key：占位符个数与序号都对得上');

// 反向：没有子元素却带占位符 → 运行时会跳过该元素，页面留中文
let phOrphan = 0;
for (const [lang, dict] of [['en', en], ['ja', ja]]) {
  for (const [key, val] of Object.entries(dict)) {
    if (!/\{(\d+)\}/.test(val)) continue;
    const meta = elements.get(key);
    if (!meta || meta.kids === 0) {
      phOrphan++;
      console.log(`         [${lang}] ${JSON.stringify(key)} 带占位符但没有子元素 → 页面会留中文`);
    }
  }
}
ok(phOrphan === 0, '没有「带占位符却无子元素」的孤儿条目');

console.log('\n■ 译文质量');
for (const [lang, dict] of [['en', en], ['ja', ja]]) {
  const empty = Object.entries(dict).filter(([, v]) => !String(v).trim());
  ok(empty.length === 0, `${lang}：无空值` + (empty.length ? ` → ${JSON.stringify(empty.slice(0, 5).map(([k]) => k))}` : ''));
}

// 英文里不该出现中文（中文原文就是 key，出现在译文里只会是漏译或注释）
const enZh = Object.entries(en).filter(([, v]) => CJK.test(v));
ok(enZh.length === 0, 'en：无中文残留' + (enZh.length ? ` → ${JSON.stringify(enZh.slice(0, 5))}` : ''));

/**
 * 漏译检查：译文与原文完全相同。
 * 只对「整句」类 key 有意义——单个词（数字、用途、中、无）在日文里本来就
 * 写作同样的汉字，标点「、」更是日文也这么用，硬报只会逼人写错译文。
 */
const SINGLE_WORD = /^[\u4e00-\u9fff]{1,2}$|^[、。：；！？「」（）]$|^\(空\)$/;
for (const [lang, dict] of [['en', en], ['ja', ja]]) {
  const untr = Object.entries(dict).filter(([k, v]) => norm(v) === norm(k) && !SINGLE_WORD.test(norm(k)));
  ok(untr.length === 0, `${lang}：无漏译（整句译文等于原文）` + (untr.length ? ` → ${JSON.stringify(untr.slice(0, 5).map(([k]) => k))}` : ''));
}

console.log('\n■ 内联脚本安全');
for (const lang of ['en', 'ja']) {
  const raw = read(`src/i18n/${lang}.json`);
  ok(!/<\/script/i.test(raw), `${lang}.json 不含 </script（可安全内联）`);
}

console.log(fail ? `\n❌ 共 ${fail} 项未通过` : '\n✅ 全部通过');
process.exit(fail ? 1 : 0);
