/*!
 * credlink core v2 — 浏览器页面与 Node CLI 共用的同一份密码学实现（零依赖）
 *
 * 两种模式：
 *
 *  v1「密钥模式」cl1.<rid>.<exp>.<fp>.<eph>.<iv>.<ct>
 *    请求方本机持私钥（存 ~/.credlink/keys），页面只带公钥。
 *    适合 AI 客户端：口令/私钥永不进入聊天。
 *
 *  v2「口令模式」cl2.<rid>.<exp>.<iter>.<salt>.<wiv>.<wd>.<pub>.<eph>.<iv>.<ct>
 *    索取者设口令 → 私钥被口令加密（PBKDF2-SHA256 + AES-256-GCM）后随请求链接发出；
 *    发送者只用公钥加密（全程不需要口令）；接收者输入口令解开私钥再解密。
 *    口令只有索取者知道，链接本身不含任何可解密的信息。
 *
 * 请求包 clr1.<base64url(JSON)>：非机密元数据 + 公钥 + 被口令保护的私钥。
 *
 * 浏览器端与 Node 端共用本文件（Node 用 require，浏览器内联进 <script>），避免算法漂移。
 */
(function (root) {
  'use strict';

  const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  const V1 = 'cl1';
  const V2 = 'cl2';
  const REQ = 'clr1';
  const B64U = '[A-Za-z0-9_-]+';
  const RE_V1 = new RegExp(`${V1}\\.${B64U}\\.\\d+\\.${B64U}\\.${B64U}\\.${B64U}\\.${B64U}`);
  const RE_V2 = new RegExp(
    `${V2}\\.${B64U}\\.\\d+\\.\\d+\\.${B64U}\\.${B64U}\\.${B64U}\\.${B64U}\\.${B64U}\\.${B64U}\\.${B64U}`
  );
  const RE_REQ = new RegExp(`${REQ}\\.${B64U}`);

  /** PBKDF2-HMAC-SHA256 迭代数（OWASP 推荐量级），随令牌携带，便于日后提高 */
  const DEFAULT_ITER = 600000;

  let CRYPTO = root.crypto || null;

  const enc = (s) => new TextEncoder().encode(s);
  const dec = (u8) => new TextDecoder().decode(u8);
  const cat = (...arrs) => {
    const total = arrs.reduce((n, a) => n + a.length, 0);
    const out = new Uint8Array(total);
    let off = 0;
    for (const a of arrs) {
      out.set(a, off);
      off += a.length;
    }
    return out;
  };

  function b64u(u8) {
    let out = '';
    let i = 0;
    for (; i + 2 < u8.length; i += 3) {
      const n = (u8[i] << 16) | (u8[i + 1] << 8) | u8[i + 2];
      out += B64[(n >> 18) & 63] + B64[(n >> 12) & 63] + B64[(n >> 6) & 63] + B64[n & 63];
    }
    const rem = u8.length - i;
    if (rem === 1) {
      const n = u8[i] << 16;
      out += B64[(n >> 18) & 63] + B64[(n >> 12) & 63];
    } else if (rem === 2) {
      const n = (u8[i] << 16) | (u8[i + 1] << 8);
      out += B64[(n >> 18) & 63] + B64[(n >> 12) & 63] + B64[(n >> 6) & 63];
    }
    return out;
  }

  function unb64u(str) {
    const s = String(str).trim();
    if (!/^[A-Za-z0-9_-]+$/.test(s)) throw new Error('非法的 base64url 字符');
    const out = [];
    let buf = 0;
    let bits = 0;
    for (const ch of s) {
      buf = (buf << 6) | B64.indexOf(ch);
      bits += 6;
      if (bits >= 8) {
        bits -= 8;
        out.push((buf >> bits) & 255);
      }
    }
    return new Uint8Array(out);
  }

  async function deriveAes(shared, ephPubRaw, recipientPubRaw, info) {
    const subtle = C._subtle();
    const hk = await subtle.importKey('raw', shared, 'HKDF', false, ['deriveKey']);
    return subtle.deriveKey(
      { name: 'HKDF', hash: 'SHA-256', salt: cat(ephPubRaw, recipientPubRaw), info: enc(info) },
      hk,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt']
    );
  }

  async function sealRaw({ pubRaw, info, aad, payload }) {
    const subtle = C._subtle();
    const eph = await subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
    const ephPubRaw = new Uint8Array(await subtle.exportKey('raw', eph.publicKey));
    const peer = await subtle.importKey('raw', pubRaw, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
    const shared = new Uint8Array(await subtle.deriveBits({ name: 'ECDH', public: peer }, eph.privateKey, 256));
    const aes = await deriveAes(shared, ephPubRaw, pubRaw, info);
    const iv = C._rand(12);
    const ct = new Uint8Array(
      await subtle.encrypt({ name: 'AES-GCM', iv, additionalData: enc(aad) }, aes, enc(JSON.stringify(payload)))
    );
    return { ephPubRaw, iv, ct };
  }

  async function openRaw({ privKey, pubRaw, info, aad, ephPubRaw, iv, ct }) {
    const subtle = C._subtle();
    const peer = await subtle.importKey('raw', ephPubRaw, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
    const shared = new Uint8Array(await subtle.deriveBits({ name: 'ECDH', public: peer }, privKey, 256));
    const aes = await deriveAes(shared, ephPubRaw, pubRaw, info);
    const pt = await subtle.decrypt({ name: 'AES-GCM', iv, additionalData: enc(aad) }, aes, ct);
    return JSON.parse(dec(new Uint8Array(pt)));
  }

  async function pbkdf2Aes(passphrase, salt, iter) {
    const subtle = C._subtle();
    const base = await subtle.importKey('raw', enc(passphrase), 'PBKDF2', false, ['deriveKey']);
    return subtle.deriveKey(
      { name: 'PBKDF2', salt, iterations: iter, hash: 'SHA-256' },
      base,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt']
    );
  }

  /** 由私钥标量 d 与公钥裸字节重建 JWK（比直接塞 JWK/PKCS8 短得多） */
  function jwkFromD(dBytes, pubRaw) {
    return {
      kty: 'EC',
      crv: 'P-256',
      x: b64u(pubRaw.slice(1, 33)),
      y: b64u(pubRaw.slice(33, 65)),
      d: b64u(dBytes)
    };
  }

  const C = {
    V1,
    V2,
    REQ,
    RE_V1,
    RE_V2,
    RE_REQ,
    DEFAULT_ITER,

    /** Node 端注入 webcrypto；浏览器端默认使用 globalThis.crypto */
    useCrypto(c) {
      CRYPTO = c;
      return C;
    },

    b64u,
    unb64u,

    _subtle() {
      if (!CRYPTO || !CRYPTO.subtle) {
        throw new Error(
          'WebCrypto 不可用：请用 Chrome/Edge/Firefox 的 file:// 或 https 打开本页面（http 明文页面不支持）'
        );
      }
      return CRYPTO.subtle;
    },

    _rand(n) {
      return CRYPTO.getRandomValues(new Uint8Array(n));
    },

    async sha256(u8) {
      return new Uint8Array(await C._subtle().digest('SHA-256', u8));
    },

    /** 公钥指纹：请求方与客户可口头核对，防止钓鱼页面替换公钥 */
    async fingerprint(pubRaw) {
      return b64u(await C.sha256(pubRaw)).slice(0, 16);
    },

    /* ------------------------------------------------------------ v1 密钥模式 */

    async generateRecipient() {
      const subtle = C._subtle();
      const kp = await subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
      const privJwk = await subtle.exportKey('jwk', kp.privateKey);
      const pubRaw = new Uint8Array(await subtle.exportKey('raw', kp.publicKey));
      return { privJwk, pubRaw, fp: await C.fingerprint(pubRaw) };
    },

    async seal({ recipientPubRaw, rid, fp, exp, payload }) {
      const { ephPubRaw, iv, ct } = await sealRaw({
        pubRaw: recipientPubRaw,
        info: `credlink/v1|${rid}|${fp}`,
        aad: `credlink/v1|${rid}|${fp}|${exp}`,
        payload
      });
      return [V1, rid, String(exp), fp, b64u(ephPubRaw), b64u(iv), b64u(ct)].join('.');
    },

    async open({ privJwk, recipientPubRaw, rid, fp, exp, token }) {
      const parts = String(token).trim().split('.');
      if (parts.length !== 7 || parts[0] !== V1) {
        throw new Error('令牌格式不正确（应为 cl1.<rid>.<exp>.<fp>.<eph>.<iv>.<ct>）');
      }
      const [, tRid, tExp, tFp, tEph, tIv, tCt] = parts;
      if (tRid !== rid) throw new Error(`令牌不属于本请求（rid 不匹配：${tRid} ≠ ${rid}）`);
      if (tFp !== fp) throw new Error('令牌指纹不匹配，可能来自被篡改的页面');
      if (String(exp) !== tExp) throw new Error('令牌过期时间与请求不一致，可能被重放');

      const priv = await C._subtle().importKey(
        'jwk',
        privJwk,
        { name: 'ECDH', namedCurve: 'P-256' },
        false,
        ['deriveBits']
      );
      return openRaw({
        privKey: priv,
        pubRaw: recipientPubRaw,
        info: `credlink/v1|${rid}|${fp}`,
        aad: `credlink/v1|${rid}|${fp}|${exp}`,
        ephPubRaw: unb64u(tEph),
        iv: unb64u(tIv),
        ct: unb64u(tCt)
      });
    },

    /** 可选：用口令把本机私钥再包一层（CLI 侧使用） */
    async wrapPrivKey(privJwk, passphrase) {
      const subtle = C._subtle();
      const salt = C._rand(16);
      const aes = await pbkdf2Aes(passphrase, salt, 210000);
      const iv = C._rand(12);
      const ct = await subtle.encrypt({ name: 'AES-GCM', iv }, aes, enc(JSON.stringify(privJwk)));
      return { kdf: 'PBKDF2-SHA256', iter: 210000, salt: b64u(salt), iv: b64u(iv), ct: b64u(new Uint8Array(ct)) };
    },

    async unwrapPrivKey(wrapped, passphrase) {
      const subtle = C._subtle();
      const aes = await pbkdf2Aes(passphrase, unb64u(wrapped.salt), wrapped.iter);
      const pt = await subtle.decrypt({ name: 'AES-GCM', iv: unb64u(wrapped.iv) }, aes, unb64u(wrapped.ct));
      return JSON.parse(dec(new Uint8Array(pt)));
    },

    /* ------------------------------------------------------------ v2 口令模式 */

    /**
     * 索取者：生成请求包。私钥标量用口令加密（PBKDF2 + AES-GCM），公钥明放。
     * 返回值可安全公开（放进链接、发到群里）——没有口令无法解开私钥。
     */
    async createRequest({ passphrase, rid, label, requester, note, exp, fields, iter }) {
      const subtle = C._subtle();
      const iters = iter || DEFAULT_ITER;
      const kp = await subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
      const jwk = await subtle.exportKey('jwk', kp.privateKey);
      const pubRaw = new Uint8Array(await subtle.exportKey('raw', kp.publicKey));
      if (!jwk.d) throw new Error('浏览器未导出私钥标量，无法使用口令模式');

      const salt = C._rand(16);
      const wiv = C._rand(12);
      const aes = await pbkdf2Aes(passphrase, salt, iters);
      const wd = new Uint8Array(
        await subtle.encrypt(
          { name: 'AES-GCM', iv: wiv, additionalData: enc(`credlink/v2|wrap|${rid}`) },
          aes,
          unb64u(jwk.d)
        )
      );

      return {
        v: 2,
        rid,
        label: label || '',
        requester: requester || '',
        note: note || '',
        exp,
        fields: fields || ['system', 'account', 'password', 'note'],
        pub: b64u(pubRaw),
        fp: await C.fingerprint(pubRaw),
        iter: iters,
        salt: b64u(salt),
        wiv: b64u(wiv),
        wd: b64u(wd)
      };
    },

    /** 发送者：只用请求包里的公钥加密，得到可公开回传的 cl2 令牌 */
    async sealForRequest({ request, payload }) {
      const pubRaw = unb64u(request.pub);
      const fp = await C.fingerprint(pubRaw);
      const { ephPubRaw, iv, ct } = await sealRaw({
        pubRaw,
        info: `credlink/v2|${request.rid}|${fp}`,
        aad: `credlink/v2|${request.rid}|${fp}`,
        payload
      });
      return [
        V2,
        request.rid,
        String(request.exp),
        String(request.iter),
        request.salt,
        request.wiv,
        request.wd,
        request.pub,
        b64u(ephPubRaw),
        b64u(iv),
        b64u(ct)
      ].join('.');
    },

    /** 接收者：输入口令 → 解开私钥 → 解密令牌 */
    async openPass({ passphrase, token }) {
      const parts = String(token).trim().split('.');
      if (parts.length !== 11 || parts[0] !== V2) {
        throw new Error('令牌格式不正确（应为 cl2.<rid>.<exp>.<iter>.<salt>.<wiv>.<wd>.<pub>.<eph>.<iv>.<ct>）');
      }
      const [, rid, expStr, iterStr, tSalt, tWiv, tWd, tPub, tEph, tIv, tCt] = parts;
      const iter = Number(iterStr);
      if (!Number.isInteger(iter) || iter < 10000 || iter > 5000000) throw new Error('令牌的 KDF 参数异常');

      const pubRaw = unb64u(tPub);
      const subtle = C._subtle();
      const aes = await pbkdf2Aes(passphrase, unb64u(tSalt), iter);
      let dBytes;
      try {
        dBytes = new Uint8Array(
          await subtle.decrypt(
            { name: 'AES-GCM', iv: unb64u(tWiv), additionalData: enc(`credlink/v2|wrap|${rid}`) },
            aes,
            unb64u(tWd)
          )
        );
      } catch {
        throw new Error('口令不正确，无法解开私钥');
      }
      if (dBytes.length !== 32) throw new Error('私钥数据异常');

      const priv = await subtle.importKey(
        'jwk',
        jwkFromD(dBytes, pubRaw),
        { name: 'ECDH', namedCurve: 'P-256' },
        false,
        ['deriveBits']
      );
      const fp = await C.fingerprint(pubRaw);
      let payload;
      try {
        payload = await openRaw({
          privKey: priv,
          pubRaw,
          info: `credlink/v2|${rid}|${fp}`,
          aad: `credlink/v2|${rid}|${fp}`,
          ephPubRaw: unb64u(tEph),
          iv: unb64u(tIv),
          ct: unb64u(tCt)
        });
      } catch {
        throw new Error('口令正确但内容解密失败，令牌可能被截断或改动');
      }
      return { payload, rid, exp: Number(expStr) };
    },

    /* -------------------------------------------------------------- 请求包 */

    encodeRequest(req) {
      return `${REQ}.${b64u(enc(JSON.stringify(req)))}`;
    },

    decodeRequest(input) {
      const code = C.extractRequest(input);
      let req;
      try {
        req = JSON.parse(dec(unb64u(code.slice(REQ.length + 1))));
      } catch {
        throw new Error('请求码已损坏，请让索取者重新复制一次');
      }
      if (!req || req.v !== 2 || !req.pub || !req.rid || !req.wd) throw new Error('请求码内容不完整');
      return req;
    },

    /* ------------------------------------------------------------ 口令强度 */

    /** 硬性规则：≥8 位，且数字 / 大写 / 小写 / 特殊字符中至少命中 2 类 */
    validatePassphrase(p) {
      const errors = [];
      const s = typeof p === 'string' ? p : '';
      const kinds = [
        /[0-9]/.test(s),
        /[a-z]/.test(s),
        /[A-Z]/.test(s),
        /[^A-Za-z0-9\s]/.test(s)
      ].filter(Boolean).length;
      if (s.length < 8) errors.push('至少 8 位');
      if (kinds < 2) errors.push('需包含数字、大写字母、小写字母、特殊字符中的至少 2 类');
      return { ok: errors.length === 0, errors };
    },

    /** 粗略熵估计（bits），用于提示，不替代硬性规则 */
    passphraseStrength(p) {
      const s = typeof p === 'string' ? p : '';
      let pool = 0;
      if (/[a-z]/.test(s)) pool += 26;
      if (/[A-Z]/.test(s)) pool += 26;
      if (/[0-9]/.test(s)) pool += 10;
      if (/[^A-Za-z0-9\s]/.test(s)) pool += 32;
      if (/[^\x00-\x7F]/.test(s)) pool += 100;
      let bits = s.length * Math.log2(Math.max(pool, 2));
      // 只取最严重的一项惩罚，避免重复扣分导致数字失真
      let penalty = 1;
      const unique = new Set(s).size;
      if (unique < s.length * 0.6) penalty = Math.min(penalty, 0.6);
      if (/(0123|1234|abcd|qwer|asdf|0000|1111|2024|2025|2026)/i.test(s)) penalty = Math.min(penalty, 0.6);
      if (/^(password|passw0rd|admin|qwerty|abc123|letmein|welcome|iloveyou|qinsilk|test)/i.test(s)) {
        penalty = Math.min(penalty, 0.4);
      }
      bits = Math.max(0, Math.round(bits * penalty));
      const level = bits >= 90 ? '很强' : bits >= 70 ? '强' : bits >= 55 ? '中' : '弱';
      return { bits, level };
    },

    /** 生成 8 位随机口令：从数字 / 大写 / 小写 / 特殊中随机选 2 类，且两类各至少一个 */
    generatePassphrase(len) {
      const n = Math.max(8, len || 8);
      const sets = ['abcdefghijkmnopqrstuvwxyz', 'ABCDEFGHJKLMNPQRSTUVWXYZ', '23456789', '!@#$%^&*-_=+?'];
      const pick = (set) => {
        const limit = Math.floor(256 / set.length) * set.length;
        let b;
        do {
          b = C._rand(1)[0];
        } while (b >= limit);
        return set[b % set.length];
      };
      const shuffle = (arr) => {
        for (let i = arr.length - 1; i > 0; i--) {
          const j = C._rand(1)[0] % (i + 1);
          [arr[i], arr[j]] = [arr[j], arr[i]];
        }
        return arr;
      };
      const picked = shuffle(sets.slice()).slice(0, 2);
      const pool = picked.join('');
      const chars = [pick(picked[0]), pick(picked[1])];
      while (chars.length < n) chars.push(pick(pool));
      return shuffle(chars).join('');
    },

    /* ---------------------------------------------------------------- 工具 */

    /** 从任意粘贴内容（整条链接、聊天文本）里抽出令牌 */
    extractToken(input) {
      const s = String(input);
      const a = s.match(RE_V1);
      const b = s.match(RE_V2);
      if (a && b) return a.index <= b.index ? a[0] : b[0];
      if (a) return a[0];
      if (b) return b[0];
      throw new Error('未识别到令牌，应形如 cl1.… 或 cl2.…（可直接粘贴整条链接或整段聊天文本）');
    },

    extractRequest(input) {
      const m = String(input).match(RE_REQ);
      if (!m) throw new Error('未识别到请求码，应形如 clr1.…（可直接粘贴整条链接或整段聊天文本）');
      return m[0];
    },

    tokenKind(token) {
      const t = String(token).trim();
      if (t.startsWith(V2 + '.')) return 'v2';
      if (t.startsWith(V1 + '.')) return 'v1';
      return 'unknown';
    },

    maskValue(v) {
      const s = String(v == null ? '' : v);
      if (!s) return '(空)';
      if (s.length <= 4) return '*'.repeat(s.length);
      return s.slice(0, 2) + '*'.repeat(Math.min(6, s.length - 4)) + s.slice(-2) + `（共 ${s.length} 字符）`;
    },

    /** 放进 <script type="application/json"> 的安全序列化 */
    safeJson(obj) {
      return JSON.stringify(obj)
        .replace(/</g, '\\u003c')
        .replace(/>/g, '\\u003e')
        .replace(/&/g, '\\u0026');
    }
  };

  if (typeof module === 'object' && module.exports) module.exports = C;
  else root.CredLinkCore = C;
})(typeof globalThis !== 'undefined' ? globalThis : this);
