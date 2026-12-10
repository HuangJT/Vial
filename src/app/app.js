/**
 * Vial 功能页逻辑：① 索取密码 ② 填写凭据 ③ 查看凭据
 *
 * 约定：
 *  - 页面零外链、零网络请求（CSP connect-src 'none'）
 *  - 任何环境下按钮都不得「点了没反应」：缺 Web Crypto 时给出明确指引
 *  - 剪贴板 API 在非安全上下文不可用，必须有「选中源文本框」兜底
 */
(function () {
  'use strict';

  const Core = window.VialCore;
  const $ = (id) => document.getElementById(id);
  const show = (id) => $(id).classList.remove('hide');
  const hide = (id) => $(id).classList.add('hide');

  const DEFAULT_FIELDS = ['system', 'account', 'password', 'note'];
  // 填写页展示顺序：账号 → 密码 → 再次输入密码 → 系统/网址 → 备注
  const FIELD_ORDER = ['account', 'password', 'system', 'note'];
  const state = { mode: 'create', cfg: null, req: null, token: null, v1: false, lastPayload: null };
  let inputs = {};

  /* ------------------------------------------------------------ 本机记忆 */

  const REMEMBER_KEY = 'vial.rememberPass';
  const REMEMBER_MS = 7 * 24 * 60 * 60 * 1000;
  let rememberConfirmed = false;

  function lsGet(key) {
    try { return localStorage.getItem(key); } catch (e) { return null; }
  }
  function lsSet(key, value) {
    try { localStorage.setItem(key, value); } catch (e) {}
  }
  function lsRemove(key) {
    try { localStorage.removeItem(key); } catch (e) {}
  }

  // 用途 / 称呼 / 给对方的话：本机自动记忆，刷新后回填
  function restoreFormMemory() {
    ['label', 'requester', 'note'].forEach((name) => {
      const el = $('c_' + name);
      const saved = lsGet('vial.form.' + name);
      if (saved !== null) el.value = saved;
      el.addEventListener('input', () => lsSet('vial.form.' + name, el.value));
    });
  }

  function saveRememberedPass(pass) {
    if (!rememberConfirmed || !$('c_remember').checked || !pass) return;
    lsSet(REMEMBER_KEY, JSON.stringify({ pass: pass, exp: Date.now() + REMEMBER_MS }));
  }

  function clearRememberedPass() {
    lsRemove(REMEMBER_KEY);
  }

  function loadRememberedPass() {
    const raw = lsGet(REMEMBER_KEY);
    if (!raw) return;
    try {
      const saved = JSON.parse(raw);
      if (!saved || typeof saved.pass !== 'string' || !Number.isFinite(saved.exp)) {
        clearRememberedPass();
        return;
      }
      if (Date.now() > Number(saved.exp)) {
        clearRememberedPass();
        return;
      }
      $('c_pass').value = saved.pass;
      $('c_pass2').value = saved.pass;
      $('c_remember').checked = true;
      rememberConfirmed = true;
      onPassInput();
      $('c_strength').textContent = '已从本机恢复口令（7 天内有效），请在自己的设备上使用。';
    } catch (e) {
      clearRememberedPass();
    }
  }

  /* ------------------------------------------------------------ 环境诊断 */

  // 脚本一旦跑起来就撤掉「脚本没运行」的静态提示
  hide('bootWarn');

  const diag = {
    secure: window.isSecureContext === true,
    subtle: !!(window.crypto && window.crypto.subtle),
    inFrame: (() => {
      try {
        return window.top !== window.self;
      } catch (e) {
        return true;
      }
    })(),
    protocol: location.protocol,
    origin: (() => {
      try {
        return location.origin;
      } catch (e) {
        return '(不可用)';
      }
    })(),
    ua: navigator.userAgent
  };
  state.noCrypto = !diag.subtle;

  function diagText() {
    return [
      'Vial 环境诊断',
      'isSecureContext : ' + diag.secure,
      'crypto.subtle   : ' + diag.subtle,
      'in iframe       : ' + diag.inFrame,
      'protocol        : ' + diag.protocol,
      'origin          : ' + diag.origin,
      'userAgent       : ' + diag.ua
    ].join('\n');
  }

  function renderDiag() {
    const rows = [
      ['安全上下文', diag.secure ? '是' : '否（这就是按钮无响应的原因）'],
      ['加密能力', diag.subtle ? '可用' : '被浏览器禁用'],
      ['被嵌入预览', diag.inFrame ? '是（iframe）' : '否'],
      ['协议', diag.protocol],
      ['来源', diag.origin],
      ['浏览器', diag.ua]
    ];
    const dl = $('diagList');
    dl.textContent = '';
    rows.forEach((r) => {
      const dt = document.createElement('dt');
      dt.textContent = r[0];
      const dd = document.createElement('dd');
      dd.textContent = r[1];
      dl.appendChild(dt);
      dl.appendChild(dd);
    });
    $('diagOut').value = diagText();
    show('diagBox');
  }

  /** 加密动作统一守卫：没有 Web Crypto 时给出明确指引，而不是静默失败 */
  function cryptoGuard() {
    if (!state.noCrypto) return false;
    alert(
      '当前环境无法使用浏览器的加密能力（Web Crypto），所以无法加密或解密。\n\n' +
        '原因：页面运行在非安全上下文中（isSecureContext=' +
        diag.secure +
        (diag.inFrame ? '，且被嵌入在预览面板/iframe 内' : '') +
        '）。\n\n' +
        '解决办法：把这个文件下载到本地，双击用 Chrome / Edge 打开；' +
        '或用浏览器访问 http://127.0.0.1:端口/vial.html。'
    );
    renderDiag();
    return true;
  }

  /* ---------------------------------------------------------------- 工具 */

  function currentBase() {
    if (location.protocol === 'http:' || location.protocol === 'https:') {
      return location.origin + location.pathname;
    }
    return '';
  }

  /**
   * 复制文本。剪贴板 API 在非安全上下文不可用，因此提供「选中源文本框」兜底，
   * 保证任何环境下用户都能手动复制，而不是只看到一句「复制失败」。
   */
  function copyText(text, hintId, okMsg, sourceId) {
    const hint = $(hintId);
    function fallback() {
      let ok = false;
      const target = sourceId ? $(sourceId) : null;
      let temp = null;
      // 复制内容与文本框内容不一致时（如链接前加了说明），临时把文本框换成要复制的
      // 全文，这样「选中 + Ctrl/⌘+C」这条兜底路径拿到的也是完整内容。
      let restore = null;
      if (target && target.value !== text) {
        const raw = target.value;
        target.value = text;
        restore = () => {
          target.value = raw;
          target.removeEventListener('blur', restore);
        };
        target.addEventListener('blur', restore);
      }
      if (target) {
        target.focus();
        try {
          target.select();
        } catch (e) {}
      } else {
        temp = document.createElement('textarea');
        temp.value = text;
        temp.style.position = 'fixed';
        temp.style.opacity = '0';
        document.body.appendChild(temp);
        temp.focus();
        temp.select();
      }
      try {
        ok = document.execCommand('copy');
      } catch (e) {
        ok = false;
      }
      if (temp) document.body.removeChild(temp);
      // 复制成功就立刻还原；失败则保留选中态，等用户按完 Ctrl/⌘+C、焦点移走时再还原
      if (ok && restore) restore();
      if (ok) hint.textContent = okMsg;
      else if (target) hint.textContent = '当前环境限制自动复制，已为您选中上面的文本框，请按 Ctrl / ⌘ + C 复制。';
      else hint.textContent = '当前环境限制自动复制，请手动选中页面上的对应文本后按 Ctrl / ⌘ + C 复制。';
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(
        () => {
          hint.textContent = okMsg;
        },
        fallback
      );
    } else fallback();
  }

  function fatal(msg) {
    $('errBox').textContent = msg;
    show('errBox');
  }

  /* ------------------------------------------------------------ 模式切换 */

  function setMode(m) {
    state.mode = m;
    ['create', 'fill', 'view'].forEach((k) => {
      $('tab-' + k).setAttribute('aria-selected', k === m ? 'true' : 'false');
      $('sec-' + k).classList.toggle('hide', k !== m);
    });
  }
  $('tab-create').onclick = () => setMode('create');
  $('tab-fill').onclick = () => setMode('fill');
  $('tab-view').onclick = () => setMode('view');

  /* -------------------------------------------------------- ① 索取密码 */

  function renderRules(p) {
    const kinds = [];
    if (/[0-9]/.test(p)) kinds.push('数字');
    if (/[a-z]/.test(p)) kinds.push('小写');
    if (/[A-Z]/.test(p)) kinds.push('大写');
    if (/[^A-Za-z0-9\s]/.test(p)) kinds.push('特殊');
    const checks = [
      ['至少 8 位', p.length >= 8],
      ['至少 2 类字符', kinds.length >= 2]
    ];
    const box = $('c_rules');
    box.textContent = '';
    checks.forEach((c) => {
      const d = document.createElement('div');
      d.className = c[1] ? 'on' : '';
      d.textContent = (c[1] ? '✓ ' : '✗ ') + c[0];
      box.appendChild(d);
    });
    return kinds;
  }

  function onPassInput() {
    const p = $('c_pass').value;
    const p2 = $('c_pass2').value;
    const hint = $('c_matchHint');
    if (!p2) {
      hint.textContent = '';
      hint.style.color = '';
    } else {
      const same = p2 === p;
      hint.textContent = same ? '✓ 两次输入一致' : '✗ 两次输入不一致';
      hint.style.color = same ? 'var(--ok)' : 'var(--err)';
    }
    const kinds = renderRules(p);
    if (!p) {
      $('c_strength').textContent = '尚未输入口令';
      $('c_bar').style.width = '0';
      return;
    }
    const s = Core.passphraseStrength(p);
    const v = Core.validatePassphrase(p);
    $('c_strength').textContent =
      '强度 ' +
      s.level +
      '（约 ' +
      s.bits +
      ' bit）· 已命中 ' +
      (kinds.join('、') || '无') +
      (v.ok ? '' : ' · 尚未满足全部规则') +
      (s.bits < 55 ? ' · 偏弱，建议 12 位以上或点「随机生成」' : '');
    $('c_bar').style.width = Math.min(100, Math.round(s.bits / 1.1)) + '%';
  }
  $('c_pass').oninput = onPassInput;
  $('c_pass2').oninput = onPassInput;

  $('c_gen').onclick = () => {
    const p = Core.generatePassphrase(16);
    $('c_pass').value = p;
    $('c_pass2').value = p;
    onPassInput();
    $('c_strength').textContent = '已生成 16 位随机口令，请务必复制保存。';
    saveRememberedPass(p);
  };

  $('c_show').onclick = () => {
    const isPwd = $('c_pass').type === 'password';
    $('c_pass').type = isPwd ? 'text' : 'password';
    $('c_pass2').type = $('c_pass').type;
    $('c_show').textContent = isPwd ? '隐藏' : '显示';
  };

  $('c_remember').onchange = () => {
    if ($('c_remember').checked) {
      show('rememberModal');
    } else {
      rememberConfirmed = false;
      clearRememberedPass();
    }
  };
  $('rememberCancel').onclick = () => {
    $('c_remember').checked = false;
    hide('rememberModal');
  };
  $('rememberConfirm').onclick = () => {
    rememberConfirmed = true;
    hide('rememberModal');
    saveRememberedPass($('c_pass').value);
  };

  $('c_create').onclick = async () => {
    if (cryptoGuard()) return;
    const pass = $('c_pass').value;
    const v = Core.validatePassphrase(pass);
    if (!v.ok) {
      alert('口令不符合要求：' + v.errors.join('、'));
      $('c_pass').focus();
      return;
    }
    if (pass !== $('c_pass2').value) {
      alert('两次输入的口令不一致，请检查。');
      $('c_pass2').focus();
      return;
    }
    const label = $('c_label').value.trim();
    if (!label) {
      alert('请填写用途，对方需要知道为什么索要密码。');
      $('c_label').focus();
      return;
    }
    const ttl = Number($('c_ttl').value) || 60;
    if (ttl <= 0 || ttl > 43200) {
      alert('有效期需在 1 ~ 43200 分钟之间。');
      return;
    }

    const btn = $('c_create');
    btn.disabled = true;
    btn.textContent = '正在派生密钥（PBKDF2 60 万次，约需 1 秒）…';
    try {
      const req = await Core.createRequest({
        passphrase: pass,
        rid: Core.b64u(Core._rand(10)),
        label,
        requester: $('c_requester').value.trim(),
        note: $('c_note').value.trim(),
        exp: Date.now() + ttl * 60000,
        fields: DEFAULT_FIELDS
      });
      const code = Core.encodeRequest(req);
      const base = currentBase();
      const link = base ? base + '#r=' + code : '';
      $('c_outLink').value = link || '（当前是本地文件打开，无法生成可点击链接——请复制下方请求码发给对方）';
      $('c_outCode').value = code;
      $('c_hint').textContent = link
        ? '把「请求链接」发给对方即可。'
        : '请把本页面文件和「请求码」一起发给对方，对方打开后粘贴请求码。';
      saveRememberedPass(pass);
      show('c_result');
      try {
        $('c_result').scrollIntoView({ behavior: 'smooth', block: 'start' });
      } catch (e) {}
    } catch (e) {
      alert('生成失败：' + (e && e.message ? e.message : e));
    } finally {
      btn.disabled = false;
      btn.textContent = '生成索取链接';
    }
  };

  /**
   * 复制请求链接时在链接前加一句说明。链接本身约 580 字符，粘贴到群里时
   * 没有任何上下文，对方不知道该点开做什么；加一句极短说明即可。
   *
   * 「填完把回传码复制发回给我」这句不能省：页面确实没有后端（CSP
   * connect-src 'none'、零网络请求），但小白填完点「加密」后很容易以为
   * 「提交成功了」就直接关掉页面，结果请求方什么都收不到。
   *
   * 文案放在链接之前、用空格隔开，粘贴后是「一句话 + 链接」的自然排版。
   */
  const SHARE_NOTE = '请打开这个链接，填一下账号密码，填完把回传码复制发回给我：';

  $('c_copyLink').onclick = () => {
    const v = $('c_outLink').value;
    if (v.indexOf('http') !== 0) {
      $('c_hint').textContent = '没有可复制的链接，请改用「复制请求码」。';
      return;
    }
    copyText(SHARE_NOTE + ' ' + v, 'c_hint', '✅ 已复制请求链接（含说明），可直接粘贴到群里。', 'c_outLink');
  };
  $('c_copyCode').onclick = () => copyText($('c_outCode').value, 'c_hint', '✅ 已复制请求码。', 'c_outCode');
  $('c_copyPass').onclick = () =>
    copyText($('c_pass').value, 'c_hint', '✅ 已复制口令，请存进密码管理器，不要发给别人。', 'c_pass');

  /* -------------------------------------------------------- ② 填写凭据 */

  const DEFS = {
    system: { label: '系统 / 网址', opt: '可选', type: 'text', required: false, ph: '例如：https://admin.example.com' },
    account: { label: '账号', type: 'text', required: true, ph: '输入登录账号或邮箱' },
    password: { label: '密码', type: 'password', required: true, confirm: true, ph: '' },
    note: { label: '备注', opt: '可选', type: 'textarea', required: false, ph: '' }
  };

  function buildForm(fieldNames) {
    const box = $('fields');
    box.textContent = '';
    inputs = {};
    const ordered = fieldNames.slice().sort((a, b) => {
      const ia = FIELD_ORDER.indexOf(a);
      const ib = FIELD_ORDER.indexOf(b);
      return (ia < 0 ? 999 : ia) - (ib < 0 ? 999 : ib);
    });
    ordered.forEach((name) => {
      const d = DEFS[name];
      if (!d) return;
      const label = document.createElement('label');
      label.textContent = d.label + (d.required ? ' *' : '');
      if (d.opt) {
        const o = document.createElement('span');
        o.className = 'opt';
        o.textContent = ' · ' + d.opt;
        label.appendChild(o);
      }
      box.appendChild(label);
      if (d.type === 'textarea') {
        const ta = document.createElement('textarea');
        ta.id = 'f_' + name;
        if (d.ph) ta.placeholder = d.ph;
        box.appendChild(ta);
        inputs[name] = ta;
        return;
      }
      const row = document.createElement('div');
      row.className = 'row';
      const inp = document.createElement('input');
      inp.type = d.type;
      inp.id = 'f_' + name;
      inp.autocomplete = 'off';
      inp.spellcheck = false;
      if (d.ph) inp.placeholder = d.ph;
      row.appendChild(inp);
      inputs[name] = inp;
      if (d.confirm) {
        const toggle = document.createElement('button');
        toggle.type = 'button';
        toggle.textContent = '显示';
        toggle.onclick = () => {
          const isPwd = inp.type === 'password';
          inp.type = isPwd ? 'text' : 'password';
          toggle.textContent = isPwd ? '隐藏' : '显示';
        };
        row.appendChild(toggle);
      }
      box.appendChild(row);
      if (d.confirm) {
        const l2 = document.createElement('label');
        l2.textContent = '再输入一次密码 *';
        box.appendChild(l2);
        const inp2 = document.createElement('input');
        inp2.type = 'password';
        inp2.id = 'f_' + name + '_confirm';
        inp2.autocomplete = 'off';
        box.appendChild(inp2);
        inputs[name + '_confirm'] = inp2;
      }
    });
  }

  function showRequestInfo(req) {
    $('rRequester').textContent = req.requester || '（未填写）';
    $('rLabel').textContent = req.label || '（未填写）';
    $('rNote').textContent = req.note || '（无）';
    const expired = Date.now() > Number(req.exp);
    $('rExp').textContent = new Date(Number(req.exp)).toLocaleString() + (expired ? '（已过期）' : '');
    show('reqBox');
  }

  function loadRequestV2(text) {
    let req;
    try {
      req = Core.decodeRequest(text);
    } catch (e) {
      $('reqPasteHint').textContent = '❌ ' + e.message;
      return;
    }
    state.req = req;
    state.v1 = false;
    hide('reqPasteBox');
    showRequestInfo(req);
    buildForm(req.fields && req.fields.length ? req.fields : DEFAULT_FIELDS);
    if (Date.now() > Number(req.exp)) {
      $('reqPasteHint').textContent = '该请求已过期，请向对方索取新的链接。';
      show('reqPasteBox');
      return;
    }
    show('formBox');
  }

  $('reqLoad').onclick = () => {
    const t = $('reqPaste').value.trim();
    if (!t) {
      $('reqPasteHint').textContent = '请先粘贴请求链接或请求码。';
      return;
    }
    loadRequestV2(t);
  };

  /**
   * 回传区的文案随模式切换。
   * v2 口令模式：请求方用口令解开；v1 密钥模式没有口令，也没有「我要查看密码」页，
   * 令牌是发回聊天里给 Agent 的——沿用 v2 文案会让用户困惑「我该把口令给谁」。
   */
  function applyResultWording() {
    if (state.v1) {
      $('f_resultLead').innerHTML =
        '内容是密文，只有生成这个页面的那一方能解开。<strong>请不要在聊天里直接发送账号或密码。</strong>';
      $('f_outLinkLabel').innerHTML = '回传链接<span class="opt"> · 对方点开即可查看</span>';
      $('f_outCodeLabel').innerHTML = '回传码<span class="opt"> · 直接粘贴到对话里发回给请求方</span>';
    } else {
      $('f_resultLead').innerHTML =
        '内容是密文，只有持有口令的请求方能解开。<strong>请不要在聊天里直接发送账号或密码。</strong>';
      $('f_outLinkLabel').innerHTML = '回传链接<span class="opt"> · 对方点开并输入口令即可查看</span>';
      $('f_outCodeLabel').innerHTML = '回传码<span class="opt"> · 对方粘贴到「我要查看密码」里</span>';
    }
  }

  $('f_submit').onclick = async () => {
    if (cryptoGuard()) return;
    if (!state.v1 && !state.req) {
      alert('请先载入请求。');
      return;
    }
    const fieldNames = state.v1
      ? state.cfg.fields && state.cfg.fields.length
        ? state.cfg.fields
        : DEFAULT_FIELDS
      : state.req.fields && state.req.fields.length
        ? state.req.fields
        : DEFAULT_FIELDS;

    const payload = { v: state.v1 ? 1 : 2, rid: state.v1 ? state.cfg.rid : state.req.rid, client_ts: Date.now() };
    if (!state.v1) {
      payload.label = state.req.label;
      payload.requester = state.req.requester;
      payload.req_note = state.req.note;
    }
    for (const n of fieldNames) {
      if (!inputs[n]) continue;
      const v = inputs[n].value;
      if (DEFS[n] && DEFS[n].required && !v) {
        alert('请填写：' + DEFS[n].label);
        inputs[n].focus();
        return;
      }
      payload[n] = v;
    }
    if (inputs.password_confirm && inputs.password_confirm.value !== payload.password) {
      alert('两次输入的密码不一致，请检查。');
      inputs.password_confirm.focus();
      return;
    }

    const btn = $('f_submit');
    btn.disabled = true;
    btn.textContent = '加密中…';
    try {
      const token = state.v1
        ? await Core.seal({
            recipientPubRaw: Core.unb64u(state.cfg.pub),
            rid: state.cfg.rid,
            fp: state.cfg.fp,
            exp: Number(state.cfg.exp),
            payload
          })
        : await Core.sealForRequest({ request: state.req, payload });
      const base = currentBase();
      applyResultWording();
      $('f_outLink').value = base ? base + '#c=' + token : '';
      $('f_outCode').value = token;
      hide('formBox');
      show('f_result');
      $('f_hint').textContent = '';
      // 本地文件打开时生成不了可点击链接：整块隐藏，避免留一个空输入框让人困惑
      if (!base) {
        hide('f_copyLink');
        hide('f_outLink');
        hide('f_outLinkLabel');
      } else {
        show('f_copyLink');
        show('f_outLink');
        show('f_outLinkLabel');
      }
    } catch (e) {
      alert('加密失败：' + (e && e.message ? e.message : e));
    } finally {
      btn.disabled = false;
      btn.textContent = '加密并生成回传链接';
    }
  };

  $('f_copyLink').onclick = () => {
    const v = $('f_outLink').value;
    if (v.indexOf('http') !== 0) {
      $('f_hint').textContent = '没有可复制的链接，请改用「复制回传码」。';
      return;
    }
    copyText(v, 'f_hint', '✅ 已复制回传链接，请粘贴到聊天窗口发给请求方。', 'f_outLink');
  };
  $('f_copyCode').onclick = () =>
    copyText($('f_outCode').value, 'f_hint', '✅ 已复制回传码，请粘贴到聊天窗口发给请求方。', 'f_outCode');
  $('f_clear').onclick = () => {
    $('f_outLink').value = '';
    $('f_outCode').value = '';
    Object.keys(inputs).forEach((k) => {
      inputs[k].value = '';
    });
    hide('f_result');
    hide('reqBox');
    hide('formBox');
    $('reqPaste').value = '';
    show('reqPasteBox');
    $('reqPasteHint').textContent = '已清空本页面的所有输入与令牌，可以关闭此页面。';
  };

  /* -------------------------------------------------------- ③ 查看凭据 */

  function loadToken(text) {
    let token;
    try {
      token = Core.extractToken(text);
    } catch (e) {
      $('v_pasteHint').textContent = '❌ ' + e.message;
      return;
    }
    if (Core.tokenKind(token) !== 'v2') {
      $('v_pasteHint').textContent = '这是「密钥模式」令牌（cl1），请用命令行解密：vial decrypt <令牌>';
      return;
    }
    state.token = token;
    hide('v_pasteBox');
    show('v_askBox');
    $('v_pass').value = '';
    try {
      $('v_pass').focus();
    } catch (e) {}
  }

  $('v_load').onclick = () => {
    const t = $('v_paste').value.trim();
    if (!t) {
      $('v_pasteHint').textContent = '请先粘贴回传链接或回传码。';
      return;
    }
    loadToken(t);
  };
  $('v_show').onclick = () => {
    const isPwd = $('v_pass').type === 'password';
    $('v_pass').type = isPwd ? 'text' : 'password';
    $('v_show').textContent = isPwd ? '隐藏' : '显示';
  };

  $('v_btn').onclick = async () => {
    if (cryptoGuard()) return;
    if (!state.token) return;
    const pass = $('v_pass').value;
    if (!pass) {
      $('v_err').textContent = '请输入口令。';
      show('v_err');
      return;
    }
    const btn = $('v_btn');
    btn.disabled = true;
    btn.textContent = '正在解密（PBKDF2 60 万次，约需 1 秒）…';
    hide('v_err');
    try {
      const r = await Core.openPass({ passphrase: pass, token: state.token });
      const p = r.payload || {};
      state.lastPayload = p;
      $('v_label').textContent = p.label || '（未填写）';
      $('v_requester').textContent = p.requester || '（未填写）';
      $('v_reqnote').textContent = p.req_note || '（无）';
      $('v_system').textContent = p.system || '（未填写）';
      $('v_account').textContent = p.account || '（未填写）';
      $('v_password').textContent = p.password || '（未填写）';
      $('v_note').textContent = p.note || '（无）';
      $('v_time').textContent = p.client_ts ? new Date(Number(p.client_ts)).toLocaleString() : '—';
      $('v_hint').textContent = Date.now() > Number(r.exp) ? '⚠️ 该请求已超过有效期，内容仍可查看。' : '';
      hide('v_askBox');
      show('v_box');
    } catch (e) {
      $('v_err').textContent = '❌ ' + (e && e.message ? e.message : e);
      show('v_err');
    } finally {
      btn.disabled = false;
      btn.textContent = '解密查看';
    }
  };

  $('v_copyAccount').onclick = () =>
    copyText((state.lastPayload || {}).account || '', 'v_hint', '✅ 已复制账号。');
  $('v_copyPassword').onclick = () =>
    copyText((state.lastPayload || {}).password || '', 'v_hint', '✅ 已复制密码。');
  $('v_clear').onclick = () => {
    state.lastPayload = null;
    state.token = null;
    $('v_pass').value = '';
    ['v_system', 'v_account', 'v_password', 'v_note', 'v_label', 'v_requester', 'v_reqnote', 'v_time'].forEach((id) => {
      $(id).textContent = '—';
    });
    hide('v_box');
    hide('v_askBox');
    $('v_paste').value = '';
    show('v_pasteBox');
    $('v_pasteHint').textContent = '已清除，可以关闭此页面。';
  };

  /* ------------------------------------------------------------ 启动路由 */

  function resetAll() {
    ['f_result', 'v_box', 'v_askBox', 'reqBox', 'formBox'].forEach(hide);
    ['reqPasteBox', 'v_pasteBox'].forEach(show);
    // 上一次提交若在本地文件模式下隐藏了回传链接，这里恢复，由下次提交重新决定
    ['f_copyLink', 'f_outLink', 'f_outLinkLabel'].forEach(show);
    ['f_outLink', 'f_outCode', 'c_outLink', 'c_outCode', 'reqPaste', 'v_paste', 'v_pass'].forEach((id) => {
      $(id).value = '';
    });
    ['reqPasteHint', 'v_pasteHint', 'v_err', 'f_hint', 'v_hint'].forEach((id) => {
      $(id).textContent = '';
    });
    hide('v_err');
    state.req = null;
    state.token = null;
    state.lastPayload = null;
  }

  /**
   * v1 密钥模式：从 `#clreq=<base64url(JSON)>` 读取内嵌配置。
   * CLI 的 `--page-url` 用这个 hash 键生成请求链接（见 bin/vial.mjs），
   * 因此托管在同域名的通用页（内嵌 config 为 null）也能直接变成填写页。
   */
  function cfgFromHash() {
    const hash = location.hash || '';
    // 先判断有没有 clreq 键，再用宽松模式取值：否则链接里出现非法字符时
    // 会因为不匹配而静默落到普通页，用户只看到空白表单而无任何提示。
    if (!/[#&]clreq=/.test(hash)) return null;
    const m = hash.match(/[#&]clreq=([^&#]*)/);
    try {
      history.replaceState(null, '', location.pathname + location.search);
    } catch (e) {}
    let cfg;
    try {
      cfg = JSON.parse(new TextDecoder().decode(Core.unb64u(m[1])));
    } catch (e) {
      return { error: '请求链接已损坏，请让对方重新生成一次。' };
    }
    if (!cfg || cfg.v !== 1 || !cfg.pub || !cfg.rid || !cfg.exp || !cfg.fp) {
      return { error: '请求链接内容不完整，请让对方重新生成一次。' };
    }
    return { cfg };
  }

  /** 进入 v1 填写模式（内嵌配置与 #clreq 链接共用） */
  function enterV1Fill(cfg) {
    state.cfg = cfg;
    state.v1 = true;
    hide('tabs');
    setMode('fill');
    hide('reqPasteBox');
    showRequestInfo({ requester: cfg.requester, label: cfg.label, note: cfg.note, exp: cfg.exp, fp: cfg.fp });
    buildForm(cfg.fields && cfg.fields.length ? cfg.fields : DEFAULT_FIELDS);
    if (Date.now() > Number(cfg.exp)) {
      fatal('该请求已过期，请向对方索取新的页面。');
      return false;
    }
    show('formBox');
    return true;
  }

  function routeFromHash() {
    const hash = location.hash || '';
    if (/[#&]clreq=/.test(hash)) {
      // 同一标签页里换了一条 #clreq= 链接：复位后重新进入 v1 填写模式
      const r = cfgFromHash();
      resetAll();
      hide('errBox');
      if (r && r.error) {
        setMode('create');
        fatal(r.error);
        return true;
      }
      if (r && r.cfg) {
        show('tabs');
        enterV1Fill(r.cfg);
        return true;
      }
      return false;
    }
    const mReq = hash.match(/[#&]r=([A-Za-z0-9_.-]+)/);
    const mTok = hash.match(/[#&]c=([A-Za-z0-9_.-]+)/);
    if (!mReq && !mTok) return false;
    resetAll();
    try {
      history.replaceState(null, '', location.pathname + location.search);
    } catch (e) {}
    if (mReq) {
      setMode('fill');
      loadRequestV2(mReq[1]);
    } else {
      setMode('view');
      loadToken(mTok[1]);
    }
    return true;
  }

  window.addEventListener('hashchange', routeFromHash);

  $('diagCopy').onclick = () => copyText(diagText(), 'diagHint', '✅ 已复制诊断信息。', 'diagOut');

  if (!Core) {
    fatal('页面文件不完整（缺少加密核心），请向对方索取完整文件。');
    return;
  }

  restoreFormMemory();
  loadRememberedPass();

  let cfg = null;
  try {
    const raw = $('vial-config').textContent.trim();
    if (raw && raw !== 'null') cfg = JSON.parse(raw);
  } catch (e) {
    cfg = null;
  }

  if (cfg && cfg.pub && cfg.rid && cfg.exp && cfg.fp) {
    // v1 密钥模式：由命令行生成的内嵌配置页，只提供填写
    enterV1Fill(cfg);
  } else {
    // 通用页：先看是否带 #clreq=（CLI --page-url 生成的请求链接），再看 #r= / #c=
    const fromLink = cfgFromHash();
    if (fromLink && fromLink.error) {
      setMode('create');
      fatal(fromLink.error);
    } else if (fromLink && fromLink.cfg) {
      enterV1Fill(fromLink.cfg);
    } else if (!routeFromHash()) {
      setMode('create');
    }
  }

  if (state.noCrypto) renderDiag();
})();
