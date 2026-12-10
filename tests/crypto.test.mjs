/**
 * Vial 密码学核心单元测试（Node 内置 webcrypto，无外部依赖）
 */
import { webcrypto } from 'node:crypto';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const Core = require(path.join(ROOT, 'src/core/crypto.cjs')).useCrypto(webcrypto);

let fail = 0;
const ok = (c, m) => {
  console.log((c ? '  ✅ ' : '  ❌ ') + m);
  if (!c) fail++;
};

console.log('■ 口令规则');
for (const [p, expect] of [
  ['abc123', false], // 长度不足
  ['Abcdef1', false], // 长度不足
  ['abcdefgh', false], // 仅小写 1 类
  ['ABCDEFGH', false], // 仅大写 1 类
  ['12345678', false], // 仅数字 1 类
  ['!!!!!!!!', false], // 仅特殊 1 类
  ['abc12345', true], // 小写 + 数字 2 类
  ['Abcdefgh', true], // 大写 + 小写 2 类
  ['ABCDEFG!', true], // 大写 + 特殊 2 类
  ['Abcdefg1', true], // 大写 + 小写 + 数字 3 类
  ['Abcdef1!', true],
  ['Tq7#vK2mXp4!', true]
]) {
  const v = Core.validatePassphrase(p);
  ok(v.ok === expect, `"${p}" → ${v.ok ? '通过' : '拒绝：' + v.errors.join('/')}`);
}
const kindCount = (s) =>
  [/[0-9]/, /[a-z]/, /[A-Z]/, /[^A-Za-z0-9\s]/].filter((r) => r.test(s)).length;
const gen = Core.generatePassphrase(16);
ok(
  Core.validatePassphrase(gen).ok && gen.length === 16 && kindCount(gen) === 4,
  `随机口令默认 16 位四类字符（${gen}，${kindCount(gen)} 类）`
);
let alwaysFour = true;
for (let i = 0; i < 50; i++) {
  const g = Core.generatePassphrase();
  if (g.length !== 16 || kindCount(g) !== 4 || !Core.validatePassphrase(g).ok) alwaysFour = false;
}
ok(alwaysFour, '随机口令连续 50 次均为 16 位且恰好四类字符');

console.log('\n■ 强度估计');
const s8 = Core.passphraseStrength('Abcdef1!');
const s16 = Core.passphraseStrength('Xk7#mQ2!vLp9@Rt4');
ok(s8.bits < s16.bits && s16.level === '很强', `8 位 ${s8.bits}bit/${s8.level} < 16 位 ${s16.bits}bit/${s16.level}`);

console.log('\n■ v2 口令模式端到端');
const PASS = 'Tq7#vK2mXp4!';
const req = await Core.createRequest({
  passphrase: PASS,
  rid: Core.b64u(Core._rand(10)),
  label: '排查订单同步异常',
  requester: '张工',
  note: '仅查看日志',
  exp: Date.now() + 3600e3
});
const code = Core.encodeRequest(req);
ok(code.startsWith('clr1.'), '请求码格式正确');
ok(!code.includes(PASS) && !JSON.stringify(req).includes(PASS), '请求码/请求包不含口令明文');

const token = await Core.sealForRequest({
  request: Core.decodeRequest(code),
  payload: {
    v: 2,
    rid: req.rid,
    label: req.label,
    requester: req.requester,
    req_note: req.note,
    system: 'https://demo',
    account: 'demo_customer_a',
    password: 'P@ssw0rd-测试-123',
    note: '临时只读账号',
    client_ts: Date.now()
  }
});
ok(token.startsWith('cl2.'), '回传码格式正确');
ok(!token.includes('demo_customer_a') && !token.includes('P@ssw0rd'), '回传码不含明文账号密码');

const r = await Core.openPass({ passphrase: PASS, token });
ok(r.payload.account === 'demo_customer_a', '正确口令解密出账号');
ok(r.payload.password === 'P@ssw0rd-测试-123', '正确口令解密出密码（含中文）');
ok(r.payload.label === '排查订单同步异常', '解密后可见用途');

try {
  await Core.openPass({ passphrase: 'WrongPass#1', token });
  ok(false, '错误口令应被拒绝');
} catch (e) {
  ok(/口令不正确/.test(e.message), '错误口令被拒绝');
}

const t2 = token.split('.');
t2[10] = t2[10].slice(0, 5) + (t2[10][5] === 'A' ? 'B' : 'A') + t2[10].slice(6);
try {
  await Core.openPass({ passphrase: PASS, token: t2.join('.') });
  ok(false, '密文被改应失败');
} catch (e) {
  ok(true, '密文改 1 字符 → ' + e.message.slice(0, 30));
}

console.log('\n■ v1 密钥模式回归');
const rec = await Core.generateRecipient();
const t1 = await Core.seal({ recipientPubRaw: rec.pubRaw, rid: 'r1', fp: rec.fp, exp: 123, payload: { account: 'a', password: 'b' } });
const p1 = await Core.open({ privJwk: rec.privJwk, recipientPubRaw: rec.pubRaw, rid: 'r1', fp: rec.fp, exp: 123, token: t1 });
ok(p1.account === 'a' && p1.password === 'b', 'v1 仍可用');

console.log('\n■ 令牌识别与提取');
ok(Core.tokenKind(t1) === 'v1' && Core.tokenKind(token) === 'v2', '类型识别正确');
ok(Core.extractToken('群里聊天 https://x/y#c=' + token + ' 就这样') === token, '可从聊天文本中抽出 cl2 令牌');
ok(Core.extractRequest('前缀 clr1.abc 后缀') === 'clr1.abc' || Core.extractRequest(code) === code, '可提取请求码');
try {
  Core.extractToken('这里没有任何令牌');
  ok(false, '无令牌时应抛错');
} catch {
  ok(true, '无令牌时给出明确错误');
}

console.log('\n■ 口令包裹（CLI 可选保护）');
const wrapped = await Core.wrapPrivKey(rec.privJwk, 'MyPass#123');
const unwrapped = await Core.unwrapPrivKey(wrapped, 'MyPass#123');
ok(unwrapped.d === rec.privJwk.d, '口令包裹可逆');

console.log(fail ? `\n❌ ${fail} 项未通过` : '\n✅ 全部通过');
process.exit(fail ? 1 : 0);
