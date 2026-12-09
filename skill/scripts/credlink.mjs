#!/usr/bin/env node
/**
 * credlink — 零依赖的凭据安全交接 CLI（Node >= 18，使用内置 webcrypto）
 *
 *   new      生成一次凭据请求：产出「只含公钥的加密页面」+ 本机私钥
 *   decrypt  用本机私钥解密客户回传的令牌（默认打码，--show 才出明文）
 *   exec     解密后把值注入环境变量再执行命令（明文不进 AI 上下文）
 *   env      解密后写入 0600 的 .env 文件，只打印路径
 *   list     列出本机所有请求及其状态
 *   forget   销毁某个请求的私钥（用完即焚）
 *   page     打印页面模板路径
 *
 * 私钥目录：$CREDLINK_HOME 或 ~/.credlink/keys/<rid>.json（0600）
 */
import { webcrypto } from 'node:crypto';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const CORE_PATH = path.resolve(HERE, '..', 'assets', 'core.cjs');
const TEMPLATE_PATH = path.resolve(HERE, '..', 'assets', 'page.html');
const Core = require(CORE_PATH).useCrypto(webcrypto);

const HOME = process.env.CREDLINK_HOME || path.join(os.homedir(), '.credlink');
let KEYDIR = path.join(HOME, 'keys');
const DEFAULT_FIELDS = ['system', 'account', 'password', 'note'];
/** 解密后注入子进程环境 / .env 的字段（v2 额外带请求元数据） */
const ENV_KEYS = ['label', 'requester', 'req_note', 'system', 'account', 'password', 'note'];

/* ------------------------------------------------------------------ utils */

function die(msg, code = 1) {
  process.stderr.write(`❌ ${msg}\n`);
  process.exit(code);
}

function parseArgs(argv) {
  const out = { _: [], flags: {}, rest: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') {
      out.rest = argv.slice(i + 1);
      break;
    }
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      if (eq > -1) out.flags[a.slice(2, eq)] = a.slice(eq + 1);
      else {
        const k = a.slice(2);
        const nxt = argv[i + 1];
        if (nxt === undefined || nxt.startsWith('--')) out.flags[k] = true;
        else {
          out.flags[k] = nxt;
          i++;
        }
      }
    } else out._.push(a);
  }
  return out;
}

function ensureKeyDir() {
  fs.mkdirSync(KEYDIR, { recursive: true, mode: 0o700 });
  try {
    fs.chmodSync(KEYDIR, 0o700);
  } catch {}
}

function keyPath(rid) {
  if (!/^[A-Za-z0-9_-]{6,40}$/.test(rid)) die(`非法的请求 ID：${rid}`);
  return path.join(KEYDIR, `${rid}.json`);
}

function loadKey(rid) {
  const p = keyPath(rid);
  if (!fs.existsSync(p)) {
    die(`本机找不到请求 ${rid} 的私钥（${p}）。\n   可能原因：私钥在另一台机器上，或已被 forget 销毁。`);
  }
  const rec = JSON.parse(fs.readFileSync(p, 'utf8'));
  rec.__path = p;
  return rec;
}

function saveKey(rec) {
  ensureKeyDir();
  const p = keyPath(rec.rid);
  const { __path, ...clean } = rec;
  fs.writeFileSync(p, JSON.stringify(clean, null, 2) + '\n', { mode: 0o600 });
  try {
    fs.chmodSync(p, 0o600);
  } catch {}
  return p;
}

async function privateJwk(rec, flags) {
  if (rec.priv) return rec.priv;
  const envName = flags['passphrase-env'] || 'CREDLINK_PASSPHRASE';
  const pass = process.env[envName];
  if (!pass) die(`该私钥受口令保护，请设置环境变量 ${envName} 后重试。`);
  try {
    return await Core.unwrapPrivKey(rec.wrapped, pass);
  } catch {
    die('口令不正确，无法解开私钥。');
  }
}

function fmtTime(ms) {
  return new Date(Number(ms)).toLocaleString();
}

function ridOf(arg) {
  try {
    return Core.extractToken(arg).split('.')[1];
  } catch {
    return arg;
  }
}

/* -------------------------------------------------------------------- new */

async function cmdNew(flags) {
  const label = typeof flags.label === 'string' ? flags.label : '';
  if (!label) die('必须提供 --label（这次请求是干什么的，会显示给客户）');
  const requester = typeof flags.requester === 'string' ? flags.requester : '';
  const note = typeof flags.note === 'string' ? flags.note : '';
  const ttl = flags.ttl ? Number(flags.ttl) : 60;
  if (!Number.isFinite(ttl) || ttl <= 0 || ttl > 60 * 24 * 30) die('--ttl 需为 1 ~ 43200 之间的分钟数');
  const fields = typeof flags.fields === 'string' ? flags.fields.split(',').map((s) => s.trim()).filter(Boolean) : DEFAULT_FIELDS;
  const unknown = fields.filter((f) => !DEFAULT_FIELDS.includes(f));
  if (unknown.length) die(`未知字段：${unknown.join(', ')}（可用：${DEFAULT_FIELDS.join(', ')}）`);

  const { privJwk, pubRaw, fp } = await Core.generateRecipient();
  const rid = Core.b64u(webcrypto.getRandomValues(new Uint8Array(10)));
  const exp = Date.now() + ttl * 60 * 1000;

  const cfg = {
    v: 1,
    rid,
    exp,
    fp,
    pub: Core.b64u(pubRaw),
    label,
    requester,
    note,
    fields
  };

  // 内联核心 + 配置，产出完全自包含、零网络请求的页面
  const core = fs.readFileSync(CORE_PATH, 'utf8');
  const tpl = fs.readFileSync(TEMPLATE_PATH, 'utf8');
  const marker = '<script id="credlink-config" type="application/json">null</script>';
  if (!tpl.includes(marker) || !tpl.includes('/*__CREDLINK_CORE__*/')) die('页面模板损坏：缺少占位符');
  const html = tpl
    .replace('/*__CREDLINK_CORE__*/', () => core)
    .replace(marker, () => `<script id="credlink-config" type="application/json">${Core.safeJson(cfg)}</script>`);

  const outDir = typeof flags.out === 'string' ? path.resolve(flags.out) : process.cwd();
  fs.mkdirSync(outDir, { recursive: true });
  const pagePath = path.join(outDir, `credlink-${rid}.html`);
  fs.writeFileSync(pagePath, html, { mode: 0o644 });

  // 私钥只留在本机
  const rec = {
    v: 1,
    rid,
    label,
    requester,
    note,
    fields,
    created_at: Date.now(),
    exp,
    fp,
    pub: cfg.pub,
    page: pagePath,
    state: { decrypt_count: 0, last_decrypt_at: null, tokens: [] }
  };
  if (flags['passphrase-env']) {
    const pass = process.env[flags['passphrase-env']];
    if (!pass) die(`--passphrase-env 指向的环境变量 ${flags['passphrase-env']} 未设置`);
    rec.wrapped = await Core.wrapPrivKey(privJwk, pass);
  } else {
    rec.priv = privJwk;
  }
  const kp = saveKey(rec);

  // 写完立刻回读校验：某些环境（Agent 沙箱、清理工具）会静默丢弃工作区外的写入
  try {
    JSON.parse(fs.readFileSync(kp, 'utf8'));
  } catch {
    die(
      `私钥写入校验失败：${kp}\n` +
        '   该目录可能不可写或会被环境清理。请改用 --key-dir <持久目录>（或设置 CREDLINK_HOME）后重试。'
    );
  }

  let link = null;
  if (typeof flags['page-url'] === 'string') {
    link = `${flags['page-url'].replace(/#.*$/, '')}#clreq=${Core.b64u(new TextEncoder().encode(JSON.stringify(cfg)))}`;
  }

  const result = {
    rid,
    page_path: pagePath,
    request_link: link,
    fingerprint: fp,
    expires_at: new Date(exp).toISOString(),
    private_key_path: kp,
    label,
    requester
  };

  if (flags.json) {
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
    return;
  }

  process.stdout.write(
    [
      '✅ 已生成凭据请求',
      '',
      `  请求 ID   : ${rid}`,
      `  用途      : ${label}`,
      `  请求方    : ${requester || '(未填)'}`,
      `  有效期至  : ${fmtTime(exp)}（${ttl} 分钟）`,
      `  公钥指纹  : ${fp}   ← 可与客户口头核对`,
      '',
      `  加密页面  : ${pagePath}`,
      link ? `  请求链接  : ${link}` : '  请求链接  : (未指定 --page-url，请直接发送上面的 HTML 文件)',
      `  本机私钥  : ${kp}（0600，务必不要外发）`,
      KEYDIR === path.join(HOME, 'keys')
        ? '              ⚠️  默认存在用户主目录；若你的运行环境会清理主目录，请改用 --key-dir <持久目录>'
        : `              （私钥目录：${KEYDIR}）`,
      '',
      '下一步：把「加密页面」或「请求链接」发给客户；客户填完会得到一串 cl1.… 令牌，',
      '        把令牌发回来后执行： node credlink.mjs decrypt <令牌>',
      ''
    ].join('\n')
  );
}

/* ---------------------------------------------------------------- decrypt */

/** v1 密钥模式：用本机私钥解密 cl1 令牌 */
async function decryptV1(arg, flags) {
  const token = Core.extractToken(arg);
  const rid = token.split('.')[1];
  const rec = loadKey(rid);
  const privJwk = await privateJwk(rec, flags);

  if (Date.now() > Number(rec.exp) && !flags.force) {
    die(`该请求已于 ${fmtTime(rec.exp)} 过期。确认无误可加 --force 继续解密。`);
  }

  const th = Core.b64u(await Core.sha256(new TextEncoder().encode(token))).slice(0, 16);
  const seen = (rec.state.tokens || []).some((t) => t.h === th);
  if (seen && !flags.force) {
    die('这个令牌已经解密过一次（阅后即焚保护）。确实需要再看请加 --force。');
  }

  let payload;
  try {
    payload = await Core.open({
      privJwk,
      recipientPubRaw: Core.unb64u(rec.pub),
      rid: rec.rid,
      fp: rec.fp,
      exp: Number(rec.exp),
      token
    });
  } catch (e) {
    die(`解密失败：${e.message}\n   常见原因：令牌被截断/改动，或页面里的公钥不是本请求的。`);
  }

  rec.state.decrypt_count = (rec.state.decrypt_count || 0) + 1;
  rec.state.last_decrypt_at = Date.now();
  rec.state.tokens = [...(rec.state.tokens || []), { h: th, at: Date.now() }].slice(-50);
  saveKey(rec);

  return { rec, payload, token, reused: seen, kind: 'v1' };
}

/** v2 口令模式：用索取者自己设置的口令解开 cl2 令牌（无本机私钥、无阅后即焚） */
async function decryptV2(token, flags) {
  const envName = typeof flags['passphrase-env'] === 'string' ? flags['passphrase-env'] : 'CREDLINK_PASSPHRASE';
  const pass = process.env[envName];
  if (!pass) {
    die(
      `这是口令模式令牌（cl2），需要口令才能解密。\n` +
        `   请设置环境变量 ${envName} 后重试（不要把口令写在命令行参数里，会进入进程列表与日志）。`
    );
  }
  let r;
  try {
    r = await Core.openPass({ passphrase: pass, token });
  } catch (e) {
    die(`解密失败：${e.message}`);
  }
  return {
    rec: { rid: r.rid, label: r.payload.label || '', requester: r.payload.requester || '' },
    payload: r.payload,
    token,
    reused: false,
    kind: 'v2',
    exp: r.exp
  };
}

/** 自动识别令牌类型 */
async function decryptFromArg(arg, flags) {
  const token = Core.extractToken(arg);
  return Core.tokenKind(token) === 'v2' ? decryptV2(token, flags) : decryptV1(arg, flags);
}

function payloadRows(payload, show) {
  const rows = [];
  const put = (k, label, mask) => {
    if (payload[k] === undefined || payload[k] === '') return;
    rows.push([label, show || !mask ? String(payload[k]) : Core.maskValue(payload[k])]);
  };
  put('label', '用途', false);
  put('requester', '请求方', false);
  put('req_note', '说明', false);
  put('system', '系统', true);
  put('account', '账号', true);
  put('password', '密码', true);
  put('note', '备注', true);
  return rows;
}

async function cmdDecrypt(flags, args) {
  const arg = args[0];
  if (!arg) die('用法：credlink decrypt <令牌或整条链接> [--show] [--json] [--force]');
  const { rec, payload, reused, kind } = await decryptFromArg(arg, flags);
  const show = flags.show === true || flags.show === 'true';

  if (flags.json) {
    const out = { ok: true, rid: rec.rid, label: rec.label, reused, client_ts: payload.client_ts };
    for (const k of DEFAULT_FIELDS) if (payload[k] !== undefined) out[k] = show ? payload[k] : Core.maskValue(payload[k]);
    process.stdout.write(JSON.stringify(out, null, 2) + '\n');
    return;
  }

  const lines = [
    `✅ 解密成功（请求 ${rec.rid} · ${rec.label}）`,
    reused ? '⚠️  注意：该令牌此前已解密过。' : '',
    kind === 'v2' ? 'ℹ️  口令模式：无本机私钥，因此没有阅后即焚保护，也无法用 forget 作废。' : '',
    ''
  ].filter((l) => l !== '');
  for (const [label, value] of payloadRows(payload, show)) lines.push(`  ${label}  : ${value}`);
  lines.push('');
  if (!show) {
    lines.push('  （默认打码。确需明文请加 --show；更推荐用 exec / env 让明文不进入对话）');
  } else {
    lines.push('  ⚠️  明文已显示：不要复述到聊天记录里，用完提醒对方改密码。');
  }
  lines.push('');
  process.stdout.write(lines.join('\n'));
}

/* ------------------------------------------------------------------- exec */

async function cmdExec(flags, args) {
  const arg = args[0];
  if (!arg) die('用法：credlink exec <令牌> -- <命令> [参数...]');
  if (!flags.rest || !flags.rest.length) die('exec 需要在 -- 之后给出要执行的命令');
  const { rec, payload } = await decryptFromArg(arg, flags);

  const env = { ...process.env };
  for (const k of ENV_KEYS) if (payload[k] !== undefined) env[`CREDLINK_${k.toUpperCase()}`] = String(payload[k]);
  env.CREDLINK_RID = rec.rid;

  const [cmd, ...cmdArgs] = flags.rest;
  const r = spawnSync(cmd, cmdArgs, { env, stdio: 'inherit', shell: process.platform === 'win32' });
  if (r.error) die(`执行失败：${r.error.message}`);
  process.exit(r.status === null ? 1 : r.status);
}

/* -------------------------------------------------------------------- env */

async function cmdEnv(flags, args) {
  const arg = args[0];
  if (!arg) die('用法：credlink env <令牌> --out <.env 路径>');
  const out = typeof flags.out === 'string' ? path.resolve(flags.out) : null;
  if (!out) die('必须用 --out 指定输出文件路径');
  const { payload } = await decryptFromArg(arg, flags);

  const lines = ['# 由 credlink 生成，请勿提交到版本库'];
  for (const k of ENV_KEYS) {
    if (payload[k] === undefined || payload[k] === '') continue;
    const v = String(payload[k]).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n');
    lines.push(`CREDLINK_${k.toUpperCase()}="${v}"`);
  }
  fs.writeFileSync(out, lines.join('\n') + '\n', { mode: 0o600 });
  try {
    fs.chmodSync(out, 0o600);
  } catch {}
  process.stdout.write(`✅ 已写入 ${out}（0600）。仅打印路径，未回显任何明文。\n`);
}

/* ------------------------------------------------------------------- list */

function cmdList(flags) {
  if (!fs.existsSync(KEYDIR)) {
    process.stdout.write('（本机还没有任何 credlink 请求）\n');
    return;
  }
  const rows = [];
  for (const f of fs.readdirSync(KEYDIR).filter((n) => n.endsWith('.json')).sort()) {
    let rec;
    try {
      rec = JSON.parse(fs.readFileSync(path.join(KEYDIR, f), 'utf8'));
    } catch {
      continue;
    }
    const expired = Date.now() > Number(rec.exp);
    const used = (rec.state && rec.state.decrypt_count) || 0;
    rows.push({
      rid: rec.rid,
      label: rec.label,
      requester: rec.requester || '',
      expires_at: new Date(Number(rec.exp)).toISOString(),
      status: expired ? '已过期' : '有效',
      decrypted: used,
      fingerprint: rec.fp,
      protected: rec.wrapped ? '口令保护' : '仅文件权限'
    });
  }
  if (flags.json) {
    process.stdout.write(JSON.stringify(rows, null, 2) + '\n');
    return;
  }
  if (!rows.length) {
    process.stdout.write('（本机还没有任何 credlink 请求）\n');
    return;
  }
  for (const r of rows) {
    process.stdout.write(
      `${r.rid}  [${r.status}]  已解密 ${r.decrypted} 次  ${r.protected}\n` +
        `    用途: ${r.label}${r.requester ? ' · 请求方: ' + r.requester : ''}\n` +
        `    到期: ${new Date(r.expires_at).toLocaleString()}  指纹: ${r.fingerprint}\n`
    );
  }
}

/* ----------------------------------------------------------------- forget */

function cmdForget(flags, args) {
  const arg = args[0];
  if (!arg) die('用法：credlink forget <请求ID 或 令牌>');
  let token = null;
  try {
    token = Core.extractToken(arg);
  } catch {}
  if (token && Core.tokenKind(token) === 'v2') {
    die(
      '口令模式（cl2）没有本机私钥，无需也无法 forget。\n' +
        '   作废方式：让对方改密码；并停止使用该链接（任何人拿到链接 + 口令都能解开）。'
    );
  }
  const rid = ridOf(arg);
  const p = keyPath(rid);
  if (!fs.existsSync(p)) die(`找不到请求 ${rid} 的私钥文件`);
  // 尽力覆写后再删除
  try {
    const size = fs.statSync(p).size;
    const zeros = Buffer.alloc(size, 0);
    for (let i = 0; i < 3; i++) fs.writeFileSync(p, zeros);
  } catch {}
  fs.unlinkSync(p);
  process.stdout.write(`✅ 已销毁请求 ${rid} 的私钥（${p}）。此后的令牌将无法再解密。\n`);
}

/* ------------------------------------------------------------------- page */

/** 产出「独立可用」的页面文件：三个角色都能用，无需命令行 */
function cmdPage(flags) {
  if (!flags.out) {
    process.stdout.write(TEMPLATE_PATH + '\n');
    return;
  }
  const core = fs.readFileSync(CORE_PATH, 'utf8');
  const tpl = fs.readFileSync(TEMPLATE_PATH, 'utf8');
  if (!tpl.includes('/*__CREDLINK_CORE__*/')) die('页面模板损坏：缺少核心占位符');
  const html = tpl.replace('/*__CREDLINK_CORE__*/', () => core);
  const out = path.resolve(flags.out);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, html, { mode: 0o644 });
  process.stdout.write(
    [
      `✅ 已生成独立页面：${out}`,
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
    ].join('\n')
  );
}

/* ------------------------------------------------------------------- main */

function usage() {
  process.stdout.write(
    `credlink — 凭据安全交接（零依赖 · 无服务端 · 聊天记录里只有密文）

用法：
  node credlink.mjs new --label "<用途>" [--requester "<姓名>"] [--note "<说明>"] [--ttl 60]
                       [--fields system,account,password,note] [--out <目录>]
                       [--page-url <已托管的 page.html 地址>] [--passphrase-env <环境变量名>] [--json]
  node credlink.mjs decrypt <令牌|链接> [--show] [--force] [--json]
  node credlink.mjs exec     <令牌> -- <命令> [参数...]
  node credlink.mjs env      <令牌> --out <.env 路径>
  node credlink.mjs list [--json]
  node credlink.mjs forget   <请求ID|令牌>
  node credlink.mjs page [--out <独立页面文件>]

两种模式（decrypt / exec / env 会自动识别）：
  cl1  密钥模式 —— 本机私钥解密。new 命令生成，适合 AI 客户端：私钥/口令永不进入聊天。
  cl2  口令模式 —— 索取者在页面上自设口令，对方只用公钥加密，接收者输入口令解密。
       需要环境变量 CREDLINK_PASSPHRASE（或 --passphrase-env 指定变量名）提供口令。
       口令模式没有本机私钥，因此没有阅后即焚，也无法 forget。

私钥目录（优先级从高到低）：
  --key-dir <目录>  >  环境变量 CREDLINK_KEYDIR  >  $CREDLINK_HOME/keys  >  ~/.credlink/keys
  注意：若运行环境会清理用户主目录下的点目录（部分 Agent 沙箱会），务必用 --key-dir
        指到一个持久目录，否则私钥可能在两次命令之间被静默删除。

安全约定：
  · decrypt 默认打码；--show 才输出明文，请勿把明文复述进聊天记录。
  · 优先用 exec / env：明文只进入子进程环境或 0600 文件，不进入 AI 上下文。
  · 密钥模式用完执行 forget 销毁私钥；口令模式提醒对方改密码。两种模式都应提醒对方改密码。
`
  );
}

const argv = process.argv.slice(2);
const { _: args, flags, rest } = parseArgs(argv);
const cmd = args.shift();
flags.rest = rest;

// 私钥目录可覆盖：--key-dir > CREDLINK_KEYDIR > $CREDLINK_HOME/keys > ~/.credlink/keys
if (typeof flags['key-dir'] === 'string') KEYDIR = path.resolve(flags['key-dir']);
else if (process.env.CREDLINK_KEYDIR) KEYDIR = path.resolve(process.env.CREDLINK_KEYDIR);

try {
  switch (cmd) {
    case 'new':
      await cmdNew(flags);
      break;
    case 'decrypt':
      await cmdDecrypt(flags, args);
      break;
    case 'exec':
      await cmdExec(flags, args);
      break;
    case 'env':
      await cmdEnv(flags, args);
      break;
    case 'list':
      cmdList(flags);
      break;
    case 'forget':
      cmdForget(flags, args);
      break;
    case 'page':
      cmdPage(flags);
      break;
    case undefined:
    case 'help':
    case '--help':
    case '-h':
      usage();
      break;
    default:
      die(`未知命令：${cmd}\n\n` + usage());
  }
} catch (e) {
  die(e && e.message ? e.message : String(e));
}
