#!/usr/bin/env node
/**
 * Vial MCP Server（stdio）—— 让 AI 客户端索要凭据时，明文不进对话
 *
 * 设计原则：
 *   1. AI 永远拿不到明文，除非显式调用 vial_reveal（且返回里带警告）。
 *   2. 优先用 vial_use：把凭据注入子进程环境变量，只回传退出码与输出。
 *   3. 所有密码学与密钥存储逻辑都复用 CLI（credlink.mjs），本文件只做 MCP 协议封装，
 *      避免出现第二套实现导致行为漂移。
 *
 * 工具：
 *   vial_request  生成一次凭据请求（产出只含公钥的页面 + 本机私钥）
 *   vial_status   列出本机所有请求与状态
 *   vial_use      用令牌解密后，把凭据注入环境变量并执行命令（明文不进上下文）
 *   vial_reveal   解密并返回明文（不推荐，仅在必须人工确认时使用）
 *   vial_forget   销毁某个请求的私钥
 *
 * 环境变量：
 *   VIAL_CLI       bin/vial.mjs 的路径（默认相对本文件定位）
 *   VIAL_KEY_DIR   私钥目录（传给 CLI 的 --key-dir）
 *   VIAL_NODE      node 可执行文件（默认 process.execPath）
 *   VIAL_PAGE_URL  已托管的功能页地址。设置后 vial_request 默认用它生成
 *                  可点击的请求链接，用户点开即可填写；未设置则只能产出
 *                  HTML 文件附件。
 */
import { spawn } from 'node:child_process';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLI = process.env.VIAL_CLI || path.resolve(HERE, '..', 'bin', 'vial.mjs');
const NODE = process.env.VIAL_NODE || process.execPath;
const KEY_DIR = process.env.VIAL_KEY_DIR || '';
const PAGE_URL = process.env.VIAL_PAGE_URL || '';

const PROTOCOL_VERSION = '2025-06-18';

const log = (...a) => process.stderr.write('[vial-mcp] ' + a.join(' ') + '\n');

/* ------------------------------------------------------------------ CLI 调用 */

function runCli(args, { timeout = 120000 } = {}) {
  return new Promise((resolve) => {
    const full = [...args];
    if (KEY_DIR) {
      // --key-dir 必须放在 `--` 分隔符之前，否则会被当成子命令的参数
      const sep = full.indexOf('--');
      if (sep === -1) full.push('--key-dir', KEY_DIR);
      else full.splice(sep, 0, '--key-dir', KEY_DIR);
    }
    const child = spawn(NODE, [CLI, ...full], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    const timer = setTimeout(() => {
      child.kill();
      resolve({ code: 124, stdout: out, stderr: err + '\n[超时] 命令执行超过 ' + timeout + 'ms' });
    }, timeout);
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    child.on('error', (e) => {
      clearTimeout(timer);
      resolve({ code: 1, stdout: out, stderr: String(e.message) });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code: code === null ? 1 : code, stdout: out, stderr: err });
    });
  });
}

function textResult(text, isError = false) {
  return { content: [{ type: 'text', text }], isError };
}

function parseJsonOrText(r) {
  const t = (r.stdout || '').trim();
  if (!t) return null;
  try {
    return JSON.parse(t);
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ 工具定义 */

const TOOLS = [
  {
    name: 'vial_request',
    description:
      '生成一次凭据请求。产出「只含公钥的加密页面」和本机私钥；把页面或链接发给用户，' +
      '用户填完会得到一串 cl1.… 密文令牌发回。私钥永不离开本机。' +
      '**需要用户登录凭据时首选本工具**：当用户要登录后台、给账号密码、说「帮我登一下」' +
      '「需要登录才能看」时，直接调用它生成链接，不要在对话里索要明文。',
    inputSchema: {
      type: 'object',
      properties: {
        label: { type: 'string', description: '这次请求的用途，会显示给用户（必填）' },
        requester: { type: 'string', description: '请求方称呼，例如 AI 客户端名' },
        note: { type: 'string', description: '给用户的说明，建议写明用途与「用完请改密码」' },
        ttl_minutes: { type: 'number', description: '有效期（分钟），默认 60' },
        page_url: {
          type: 'string',
          description: '已托管的功能页地址；提供则生成可点击链接。不填则用环境变量 VIAL_PAGE_URL'
        },
        out_dir: { type: 'string', description: '页面输出目录，默认当前目录' }
      },
      required: ['label']
    }
  },
  {
    name: 'vial_status',
    description: '列出本机所有凭据请求及其状态（有效/已过期/已解密次数）。不返回任何凭据内容。',
    inputSchema: { type: 'object', properties: {} }
  },
  {
    name: 'vial_use',
    description:
      '用用户回传的令牌解密凭据，把它们注入环境变量后执行命令。' +
      '明文只进入子进程，不进入 AI 上下文。环境变量：CREDLINK_ACCOUNT / CREDLINK_PASSWORD / ' +
      'CREDLINK_SYSTEM / CREDLINK_NOTE。',
    inputSchema: {
      type: 'object',
      properties: {
        token: { type: 'string', description: '用户回传的 cl1.… 或 cl2.… 令牌（可粘贴整条链接）' },
        command: { type: 'string', description: '要执行的命令' },
        args: { type: 'array', items: { type: 'string' }, description: '命令参数' },
        force: { type: 'boolean', description: '令牌已解密过或已过期时仍继续' }
      },
      required: ['token', 'command']
    }
  },
  {
    name: 'vial_reveal',
    description:
      '解密并返回明文凭据。**不推荐**：明文会进入 AI 上下文与会话历史。' +
      '仅在必须由人确认内容时使用，且不得把结果复述到对话里。',
    inputSchema: {
      type: 'object',
      properties: {
        token: { type: 'string', description: '用户回传的令牌' },
        force: { type: 'boolean', description: '令牌已解密过或已过期时仍继续' }
      },
      required: ['token']
    }
  },
  {
    name: 'vial_forget',
    description: '销毁某个请求的本机私钥，此后该请求的令牌将无法再解密。用完即焚。',
    inputSchema: {
      type: 'object',
      properties: { rid: { type: 'string', description: '请求 ID（也可传令牌）' } },
      required: ['rid']
    }
  }
];

/* ------------------------------------------------------------------ 工具实现 */

async function callTool(name, args = {}) {
  switch (name) {
    case 'vial_request': {
      if (!args.label) return textResult('缺少必填参数 label（用途）', true);
      const a = ['new', '--label', String(args.label), '--json'];
      if (args.requester) a.push('--requester', String(args.requester));
      if (args.note) a.push('--note', String(args.note));
      if (args.ttl_minutes) a.push('--ttl', String(args.ttl_minutes));
      // 显式传参优先，其次用 VIAL_PAGE_URL。两者都没有时只能产出 HTML 附件。
      const pageUrl = args.page_url || PAGE_URL;
      if (pageUrl) a.push('--page-url', String(pageUrl));
      if (args.out_dir) a.push('--out', String(args.out_dir));
      const r = await runCli(a);
      const j = parseJsonOrText(r);
      if (r.code !== 0 || !j) {
        return textResult('生成请求失败：\n' + (r.stderr || r.stdout || '未知错误'), true);
      }
      return textResult(
        [
          '✅ 已生成凭据请求',
          '',
          `请求 ID   : ${j.rid}`,
          `用途      : ${j.label}`,
          `有效期至  : ${j.expires_at}`,
          `公钥指纹  : ${j.fingerprint}`,
          j.request_link
            ? [
                '',
                '把这个链接原样发给用户（不要改写、不要截断）：',
                j.request_link,
                '',
                '并告诉用户：「打开这个链接，填账号密码，点『复制回传码』，把复制到的 cl1.… 发回来给我。' +
                  '不要在对话里直接发账号密码。」'
              ].join('\n')
            : [
                `加密页面  : ${j.page_path}`,
                '',
                '⚠️ 没有生成可点击链接（未提供 page_url，也未设置 VIAL_PAGE_URL）。',
                '   当前只能把上面的 HTML 文件作为附件发给用户。',
                '   想要「发一个链接让用户点开」的效果，请把功能页部署到 https 静态空间后，',
                '   在 MCP 配置里加 "env": { "VIAL_PAGE_URL": "https://你的域名/app.html" }。'
              ].join('\n'),
          '',
          '收到令牌后优先用 vial_use（明文不进上下文）；用完调用 vial_forget。'
        ].join('\n')
      );
    }

    case 'vial_status': {
      const r = await runCli(['list', '--json']);
      const j = parseJsonOrText(r);
      if (r.code !== 0) return textResult('查询失败：\n' + (r.stderr || r.stdout), true);
      if (!Array.isArray(j) || !j.length) return textResult('本机还没有任何凭据请求。');
      const lines = j.map(
        (x) => `${x.rid}  [${x.status}]  已解密 ${x.decrypted} 次  ${x.protected}\n    用途: ${x.label}\n    到期: ${x.expires_at}`
      );
      return textResult(lines.join('\n'));
    }

    case 'vial_use': {
      if (!args.token || !args.command) return textResult('缺少必填参数 token 或 command', true);
      const a = ['exec', String(args.token)];
      if (args.force) a.push('--force');
      a.push('--', String(args.command), ...(Array.isArray(args.args) ? args.args.map(String) : []));
      const r = await runCli(a, { timeout: 300000 });
      const tail = (s, n = 4000) => (s && s.length > n ? s.slice(0, n) + `\n…（已截断，共 ${s.length} 字符）` : s || '(空)');
      const body = [
        `退出码: ${r.code}`,
        '--- stdout ---',
        tail(r.stdout),
        '--- stderr ---',
        tail(r.stderr)
      ].join('\n');
      return textResult(body, r.code !== 0);
    }

    case 'vial_reveal': {
      if (!args.token) return textResult('缺少必填参数 token', true);
      const a = ['decrypt', String(args.token), '--show', '--json'];
      if (args.force) a.push('--force');
      const r = await runCli(a);
      const j = parseJsonOrText(r);
      if (r.code !== 0 || !j) {
        return textResult('解密失败：\n' + (r.stderr || r.stdout || '未知错误'), true);
      }
      return textResult(
        [
          '⚠️ 明文已返回。不得复述到对话、写入文件、日志或提交信息；用完请提醒用户改密码并调用 vial_forget。',
          '',
          ...Object.entries(j)
            .filter(([k]) => !['ok', 'reused'].includes(k))
            .map(([k, v]) => `${k}: ${v}`)
        ].join('\n')
      );
    }

    case 'vial_forget': {
      if (!args.rid) return textResult('缺少必填参数 rid', true);
      const r = await runCli(['forget', String(args.rid)]);
      return textResult((r.stdout || r.stderr || '已执行').trim(), r.code !== 0);
    }

    default:
      return textResult(`未知工具：${name}`, true);
  }
}

/* ------------------------------------------------------------------ MCP 协议 */

const SERVER_INFO = { name: 'vial', version: '1.0.0' };

function write(msg) {
  process.stdout.write(JSON.stringify(msg) + '\n');
}

function reply(id, result) {
  write({ jsonrpc: '2.0', id, result });
}

function replyError(id, code, message) {
  write({ jsonrpc: '2.0', id, error: { code, message } });
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
let chain = Promise.resolve();

rl.on('line', (line) => {
  const t = line.trim();
  if (!t) return;
  let msg;
  try {
    msg = JSON.parse(t);
  } catch {
    log('收到非 JSON 行，已忽略');
    return;
  }
  chain = chain.then(async () => {
    const { id, method, params } = msg;
    try {
      switch (method) {
        case 'initialize':
          reply(id, {
            protocolVersion: PROTOCOL_VERSION,
            capabilities: { tools: { listChanged: false } },
            serverInfo: SERVER_INFO,
            instructions:
              'Vial：索要凭据而明文不进对话。流程：vial_request 生成页面 → 用户填写后回传 cl1.…/cl2.… 令牌 → ' +
              '优先 vial_use（明文只进子进程）→ 用完 vial_forget。绝不在对话里索要或复述明文密码。'
          });
          break;
        case 'notifications/initialized':
        case 'notifications/cancelled':
          break;
        case 'ping':
          reply(id, {});
          break;
        case 'tools/list':
          reply(id, { tools: TOOLS });
          break;
        case 'tools/call': {
          const name = params && params.name;
          const args = (params && params.arguments) || {};
          const result = await callTool(name, args);
          reply(id, result);
          break;
        }
        case 'resources/list':
          reply(id, { resources: [] });
          break;
        case 'prompts/list':
          reply(id, { prompts: [] });
          break;
        default:
          if (id !== undefined) replyError(id, -32601, `未支持的方法：${method}`);
      }
    } catch (e) {
      if (id !== undefined) replyError(id, -32603, String(e && e.message ? e.message : e));
    }
  });
});

rl.on('close', () => process.exit(0));
process.on('uncaughtException', (e) => log('未捕获异常：' + e.message));

log('已启动，CLI =', CLI);
