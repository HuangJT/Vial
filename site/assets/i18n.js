/**
 * Vial i18n —— 零依赖运行时。
 *
 * 设计要点：
 *   - 不改 HTML：运行时遍历 DOM，用「规范化后的元素文本」作 key 查词典。
 *     之前试过给元素加 data-i18n 属性再由浏览器重写 HTML，但 outerHTML
 *     会重排属性、规范化标签，破坏文件结构，风险太高。
 *   - 标记的是「元素」而非文本节点，所以 <p> 里的 <code> 不会把 key 切成碎片。
 *   - 含子元素的 key，译文用 {0} {1} … 占位符引用第 i 个子元素，运行时把
 *     真实子元素**移动**到新位置（不重建、不解析 HTML）。好处有三：译文里
 *     不用重复写标记；内联标签（<strong>、<code>、<span class="opt">）永远
 *     来自真实 DOM，结构不可能被破坏；中英日语序不同也能靠调整占位符表达。
 *   - 快照保存的是「原始子节点对象」，复位时把同一批节点按原顺序放回去，
 *     因此元素身份全程不变：zh → en → ja → zh 任意顺序都从同一份快照出发，
 *     不存在「切到英文后 key 查不到、退回中文」的问题。
 *   - 占位符数量与子元素数量不一致时不动该元素（宁可留中文也不破坏结构）；
 *     tests/i18n.mjs 会把这类不一致全部报出来。
 *   - 译文文本段一律作为文本节点插入，不走 innerHTML，因此译文里的
 *     `<` `&`（例如「vial decrypt <令牌>」）不会被当成标签解析。
 *   - 词典内联（app.html 自包含、file:// 可用、CSP connect-src 'none'），不 fetch。
 *   - 语言判定：URL ?lang= > localStorage > navigator.language > 中文。
 *     生成的请求链接不带 ?lang，接收方按自己的浏览器语言显示。
 */
(function (root) {
  'use strict';

  var SUPPORTED = ['zh', 'en', 'ja'];
  /** 语言按钮用母语自称，不随当前语言变化 */
  var LABELS = { zh: '中文', en: 'English', ja: '日本語' };
  /** 移动端表格卡片里 data-label 后的分隔符（见 site.css 的 ::before） */
  var LABEL_SEP = { zh: '：', ja: '：', en: ': ' };
  var STORE_KEY = 'vial.lang';
  var SKIP_TAGS = { SCRIPT: 1, STYLE: 1, PRE: 1, SVG: 1, TEXTAREA: 1 };
  var SKIP_ATTR = 'data-i18n-skip';
  var ATTRS = ['placeholder', 'title', 'aria-label', 'alt', 'data-label'];
  var CJK = /[\u4e00-\u9fff]/;
  var PH = /\{(\d+)\}/g;

  var dicts = {};
  var lang = 'zh';
  var snaps = new WeakMap(); // 元素 → 首次见到时的原始内容

  function norm(s) {
    return String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  }

  function normalize(tag) {
    if (!tag) return '';
    var b = String(tag).toLowerCase().replace('_', '-').split('-')[0];
    return SUPPORTED.indexOf(b) >= 0 ? b : '';
  }

  function readStore() {
    try {
      return normalize(root.localStorage.getItem(STORE_KEY));
    } catch (e) {
      return '';
    }
  }

  function writeStore(v) {
    try {
      root.localStorage.setItem(STORE_KEY, v);
    } catch (e) {
      /* file:// 或隐私模式下不可用，静默降级 */
    }
  }

  function fromUrl() {
    try {
      var m = (root.location.search || '').match(/[?&]lang=([A-Za-z-]+)/);
      return m ? normalize(m[1]) : '';
    } catch (e) {
      return '';
    }
  }

  function detect() {
    return (
      fromUrl() ||
      readStore() ||
      normalize(root.navigator && (root.navigator.language || root.navigator.userLanguage)) ||
      'zh'
    );
  }

  /** 查词典：命中返回译文，未命中返回 null（调用方决定回退） */
  function lookup(key) {
    if (lang === 'zh') return null;
    var d = dicts[lang];
    if (!d) return null;
    if (Object.prototype.hasOwnProperty.call(d, key)) return d[key];
    var nk = norm(key);
    if (nk && Object.prototype.hasOwnProperty.call(d, nk)) return d[nk];
    return null;
  }

  /**
   * 翻译动态文案。key 可以是语义 key，也可以是中文原文（JS 动态文案用后者）。
   * 当前为中文或未命中时返回 fallback；fallback 省略则返回 key 本身。
   */
  function t(key, fallback) {
    if (lang === 'zh') return fallback === undefined ? key : fallback;
    var v = lookup(key);
    if (v !== null) return v;
    return fallback === undefined ? key : fallback;
  }

  /** 元素是否有直接的中文文本子节点（不含后代） */
  function hasDirectCJK(el) {
    for (var n = el.firstChild; n; n = n.nextSibling) {
      if (n.nodeType === 3 && CJK.test(n.nodeValue)) return true;
    }
    return false;
  }

  function hasCJKAttr(el) {
    for (var i = 0; i < ATTRS.length; i++) {
      var v = el.getAttribute && el.getAttribute(ATTRS[i]);
      if (v && CJK.test(v)) return true;
    }
    return false;
  }

  function inSkip(el) {
    for (var p = el; p && p !== root.document.body; p = p.parentElement) {
      if (SKIP_TAGS[p.tagName]) return true;
      if (p.hasAttribute && p.hasAttribute(SKIP_ATTR)) return true;
    }
    return false;
  }

  /**
   * 首次见到时记下原始内容。
   * 记的是「子节点对象本身」而不是 innerHTML 字符串：复位时把同一批节点按
   * 原顺序放回去，子元素身份不变，它们自己的快照也依然有效。
   */
  function snapshot(el) {
    var s = snaps.get(el);
    if (s) return s;
    var nodes = [];
    for (var n = el.firstChild; n; n = n.nextSibling) {
      nodes.push({ node: n, text: n.nodeType === 3 ? n.nodeValue : null });
    }
    var attrs = {};
    for (var i = 0; i < ATTRS.length; i++) {
      var v = el.getAttribute(ATTRS[i]);
      if (v != null && CJK.test(v)) attrs[ATTRS[i]] = v;
    }
    s = {
      nodes: nodes,
      text: norm(el.textContent),
      cjk: hasDirectCJK(el),
      attrs: attrs
    };
    snaps.set(el, s);
    return s;
  }

  /**
   * 第一步：把已快照的元素复位成原始中文，保证每次切换都从同一份快照出发。
   *
   * 前提：被快照的元素在两次切换之间不能被脚本增删子节点。脚本会改写的容器
   * （提示条、动态表单、解密结果）都由 app.js 标了 data-i18n-skip，不会进快照。
   */
  function restoreAll() {
    var list = root.document.body.querySelectorAll('*');
    for (var i = 0; i < list.length; i++) {
      var el = list[i];
      var s = snaps.get(el);
      if (!s) continue;
      for (var k = 0; k < s.nodes.length; k++) {
        if (s.nodes[k].text !== null) s.nodes[k].node.nodeValue = s.nodes[k].text;
      }
      while (el.firstChild) el.removeChild(el.firstChild);
      for (var j = 0; j < s.nodes.length; j++) el.appendChild(s.nodes[j].node);
      for (var a in s.attrs) el.setAttribute(a, s.attrs[a]);
    }
  }

  /** 第二步：收集要翻译的元素（只读，不改 DOM） */
  function collect() {
    var list = root.document.body.querySelectorAll('*');
    var items = [];
    for (var i = 0; i < list.length; i++) {
      var el = list[i];
      if (SKIP_TAGS[el.tagName] || inSkip(el)) continue;
      var s = snaps.get(el);
      if (!s) {
        if (!hasDirectCJK(el) && !hasCJKAttr(el)) continue;
        s = snapshot(el);
      }
      if (!s.cjk && !Object.keys(s.attrs).length) continue;
      items.push({ el: el, s: s });
    }
    return items;
  }

  /**
   * 第三步：反序（最深的先）应用。
   * 父元素的 {i} 占位符要引用「已经翻译好」的子元素，所以必须先子后父。
   * querySelectorAll 是文档序，反序即「先子后父」。
   */
  function applyAll(items) {
    var doc = root.document;
    for (var j = items.length - 1; j >= 0; j--) {
      var el = items[j].el;
      var s = items[j].s;

      for (var a in s.attrs) {
        var orig = s.attrs[a];
        var av = lang === 'zh' ? orig : lookup(orig);
        el.setAttribute(a, av === null ? orig : av);
      }

      if (!s.cjk || !s.text) continue;
      if (lang === 'zh') continue; // restoreAll 已经复位过了

      var val = lookup(s.text);
      if (val === null) continue; // 缺翻译：保留中文原文

      // el.children 是「活的」集合：把子元素 appendChild 到别处会让它立刻变短，
      // 后续占位符就取到 undefined。必须先拷成静态数组。
      var kids = [];
      for (var c = 0; c < el.children.length; c++) kids.push(el.children[c]);

      var hasPH = PH.test(val);
      PH.lastIndex = 0;

      if (!kids.length) {
        // 译文带占位符却没有子元素可填：宁可留中文，也不把 {0} 漏到页面上
        if (hasPH) continue;
        el.textContent = val;
        continue;
      }

      // 译文形如 "文字{0}文字{1}文字"。先只读地校验占位符：
      // 序号越界、重复或个数对不上就整段放弃（宁可留中文，也不破坏结构）。
      var count = 0;
      var bad = false;
      var used = {};
      val.replace(PH, function (_, idx) {
        count++;
        var n = Number(idx);
        if (n >= kids.length || used[n]) bad = true;
        used[n] = true;
        return '';
      });
      PH.lastIndex = 0;
      if (bad || count !== kids.length) continue;

      // 文本段用文本节点、占位符段移动真实子元素，全程不解析 HTML，
      // 所以译文里的 `<` `&`（例如「vial decrypt <令牌>」）不会被当成标签
      var frag = doc.createDocumentFragment();
      var last = 0;
      var re = new RegExp(PH.source, 'g');
      var m;
      while ((m = re.exec(val))) {
        if (m.index > last) frag.appendChild(doc.createTextNode(val.slice(last, m.index)));
        frag.appendChild(kids[Number(m[1])]);
        last = m.index + m[0].length;
      }
      if (last < val.length) frag.appendChild(doc.createTextNode(val.slice(last)));
      while (el.firstChild) el.removeChild(el.firstChild);
      el.appendChild(frag);
    }
  }

  function syncMeta() {
    var doc = root.document;
    if (doc.title && CJK.test(doc.title)) {
      if (!doc.__vialTitle) doc.__vialTitle = doc.title;
      var tv = lang === 'zh' ? null : lookup(doc.__vialTitle);
      doc.title = tv === null ? doc.__vialTitle : tv;
    }
    if (doc.documentElement) {
      doc.documentElement.setAttribute('lang', lang === 'zh' ? 'zh-CN' : lang);
      // 移动端卡片里 data-label 后的分隔符：中文/日文用全角冒号，英文用半角加空格。
      // CSS 的 content 需要字符串记号，所以这里要带上引号。
      doc.documentElement.style.setProperty('--vial-label-sep', '"' + (LABEL_SEP[lang] || '：') + '"');
    }
  }

  /* ------------------------------------------------------------ 语言切换器 */

  var ICON_GLOBE =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" ' +
    'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<circle cx="12" cy="12" r="9"/><path d="M3.5 12h17"/>' +
    '<path d="M12 3c2.6 2.6 3.9 5.6 3.9 9s-1.3 6.4-3.9 9c-2.6-2.6-3.9-5.6-3.9-9S9.4 5.6 12 3z"/>' +
    '</svg>';
  var ICON_CHEVRON =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" ' +
    'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>';

  var SWITCH_CSS = [
    '.vial-lang{position:relative;display:inline-flex;flex:none}',
    '.vial-lang__btn{display:inline-flex;align-items:center;gap:6px;min-height:44px;min-width:44px;',
    'padding:6px 10px;font-size:var(--t-xs,13px);line-height:1;color:var(--muted);background:transparent;',
    'border:1px solid var(--border);border-radius:var(--r-ctl,10px);cursor:pointer;white-space:nowrap}',
    '.vial-lang__btn:hover{color:var(--ink)}',
    '.vial-lang__btn svg{width:16px;height:16px;flex:none}',
    '.vial-lang__btn .vial-lang__chev{width:12px;height:12px;opacity:.7}',
    // 下拉菜单不投影（全站约定：1px 边框、无阴影），靠边框与卡片底色区分层级
    '.vial-lang__menu{position:absolute;right:0;top:calc(100% + 4px);z-index:60;margin:0;padding:4px;',
    'list-style:none;min-width:136px;background:var(--card);border:1px solid var(--border);',
    'border-radius:var(--r-ctl,10px)}',
    '.vial-lang__menu[hidden]{display:none}',
    '.vial-lang__menu button{display:flex;align-items:center;justify-content:space-between;gap:10px;',
    'width:100%;min-height:44px;padding:8px 10px;border:0;border-radius:6px;background:transparent;',
    'font-size:var(--t-sm,14px);color:var(--ink);text-align:left;cursor:pointer;white-space:nowrap}',
    '.vial-lang__menu button:hover{background:var(--canvas)}',
    '.vial-lang__menu button[aria-selected="true"]{font-weight:600}',
    '.vial-lang__menu button[aria-selected="true"]::after{content:"\\2713";color:var(--amber)}',
    '@media (max-width:640px){.vial-lang__btn .vial-lang__cur{display:none}}'
  ].join('');

  function injectStyle() {
    var doc = root.document;
    if (!doc || doc.getElementById('vial-i18n-style')) return;
    var st = doc.createElement('style');
    st.id = 'vial-i18n-style';
    st.textContent = SWITCH_CSS;
    (doc.head || doc.documentElement).appendChild(st);
  }

  function closeMenus(except) {
    var doc = root.document;
    var menus = doc.querySelectorAll('.vial-lang__menu');
    for (var i = 0; i < menus.length; i++) {
      if (menus[i] === except) continue;
      menus[i].hidden = true;
      var b = menus[i].parentNode.querySelector('.vial-lang__btn');
      if (b) b.setAttribute('aria-expanded', 'false');
    }
  }

  function mountSwitch() {
    var doc = root.document;
    if (!doc) return;
    var hosts = doc.querySelectorAll('[data-vial-langswitch]');
    for (var i = 0; i < hosts.length; i++) {
      var host = hosts[i];
      // 切换器自带中文/日文母语标签，不能被翻译流程改写
      host.setAttribute(SKIP_ATTR, '');
      if (host.querySelector('.vial-lang__btn')) continue;

      var wrap = doc.createElement('div');
      wrap.className = 'vial-lang';

      var btn = doc.createElement('button');
      btn.type = 'button';
      btn.className = 'vial-lang__btn';
      btn.setAttribute('aria-haspopup', 'true');
      btn.setAttribute('aria-expanded', 'false');
      btn.innerHTML = ICON_GLOBE + '<span class="vial-lang__cur"></span>' + ICON_CHEVRON;

      var menu = doc.createElement('ul');
      menu.className = 'vial-lang__menu';
      menu.setAttribute('role', 'listbox');
      menu.hidden = true;

      SUPPORTED.forEach(function (code) {
        var li = doc.createElement('li');
        var opt = doc.createElement('button');
        opt.type = 'button';
        opt.setAttribute('role', 'option');
        opt.setAttribute('data-vial-lang', code);
        opt.textContent = LABELS[code];
        opt.addEventListener('click', function () {
          closeMenus(null);
          setLang(code);
        });
        li.appendChild(opt);
        menu.appendChild(li);
      });

      btn.addEventListener('click', function (ev) {
        ev.stopPropagation();
        var open = menu.hidden;
        closeMenus(menu);
        menu.hidden = !open;
        btn.setAttribute('aria-expanded', open ? 'true' : 'false');
      });

      wrap.appendChild(btn);
      wrap.appendChild(menu);
      host.appendChild(wrap);
    }

    if (!doc.__vialLangWired) {
      doc.__vialLangWired = true;
      doc.addEventListener('click', function () {
        closeMenus(null);
      });
      doc.addEventListener('keydown', function (ev) {
        if (ev.key === 'Escape') closeMenus(null);
      });
    }
  }

  function syncSwitch() {
    var doc = root.document;
    if (!doc) return;
    var wraps = doc.querySelectorAll('.vial-lang');
    for (var i = 0; i < wraps.length; i++) {
      var cur = wraps[i].querySelector('.vial-lang__cur');
      if (cur) cur.textContent = LABELS[lang];
      var btn = wraps[i].querySelector('.vial-lang__btn');
      if (btn) btn.setAttribute('aria-label', t('语言'));
      var opts = wraps[i].querySelectorAll('[data-vial-lang]');
      for (var k = 0; k < opts.length; k++) {
        opts[k].setAttribute('aria-selected', opts[k].getAttribute('data-vial-lang') === lang ? 'true' : 'false');
      }
    }
  }

  /* ------------------------------------------------------------------ API */

  function apply() {
    restoreAll();
    applyAll(collect());
    syncMeta();
    syncSwitch();
    try {
      root.dispatchEvent(new root.CustomEvent('vial:langchange', { detail: { lang: lang } }));
    } catch (e) {
      /* 老浏览器无 CustomEvent */
    }
  }

  function setLang(v, opts) {
    var n = normalize(v) || 'zh';
    if (n === lang && !(opts && opts.force)) return lang;
    lang = n;
    if (!(opts && opts.silent)) writeStore(n);
    apply();
    return lang;
  }

  function init(opts) {
    dicts = (opts && opts.dicts) || {};
    lang = (opts && opts.lang) || detect();
    if (SUPPORTED.indexOf(lang) < 0) lang = 'zh';
    if (root.document && root.document.body) {
      injectStyle();
      mountSwitch();
      apply();
    }
    return lang;
  }

  var api = {
    SUPPORTED: SUPPORTED,
    LABELS: LABELS,
    init: init,
    t: t,
    apply: apply,
    setLang: setLang,
    lang: function () {
      return lang;
    }
  };

  // 内联进页面的那段脚本在 API 就绪后自行调用 init()；这里只暴露 API，
  // 不主动跑——否则单元测试直接 require 本文件时会去碰不存在的 document。
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.VialI18n = api;
})(typeof self !== 'undefined' ? self : this);


// ── 词典与启动（由 scripts/build.mjs 内联生成） ──────────────────────
(function () {
  var dicts = {
    en: {"bit）· 已命中":" bit) · matched ","· 偏弱，建议 12 位以上或点「随机生成」":" · weak — use 12+ characters or click \"Random generate\"","· 对方点开即可查看":" · they open it to view","· 对方点开并输入口令即可查看":"· they open it and enter the passphrase to view","· 对方粘贴到「我要查看密码」里":"· they paste it into \"I want to view the password\"","· 尚未满足全部规则":" · not all rules met yet","· 直接粘贴到对话里发回给请求方":" · paste it into the chat and send it back to the requester","(不可用)":"(unavailable)","01 口令与私钥永不进入聊天":"{0} Passphrases and private keys never enter the chat","02 优先用 vial_use，而非 vial_reveal":"{0} Prefer vial_use over vial_reveal","03 用完调用 vial_forget":"{0} Call vial_forget when done","04 提醒对方改密码":"{0} Remind them to change the password","AI / MCP 接入 · Vial 瓶中信":"AI / MCP integration · Vial","AI 会把它写进上下文":"AI writes it into its context","AI 客户端接入":"AI client integration","AI 接入":"AI integration","AI已收到。我用 vial_use 登录，明文只进入子进程，不写入对话。":"{0}Got it. I'll sign in with {1} — plaintext only enters the subprocess, never the conversation.","AI我需要登录你的后台。请打开这个链接填账号密码，填完点「复制回传码」，把复制到的 cl1.… 发给我——密码不会进入对话。https://你的域名/app.html#clreq=eyJ2Ijox…":"{0}I need to sign in to your admin panel. Open this link, fill in the account and password, click \"Copy the return code\", and send me the {1} it gives you — the password never enters the conversation.{2}{3}","Agent 应该调用 vial_status 并回「本机还没有任何凭据请求」。看到这句话就说明工具已挂载。":"The agent should call {0} and reply \"No credential requests on this machine yet.\" That reply means the tool is mounted.","Agent 需要能执行 shell 命令。装完重启客户端或新开一个回合，工具清单才会刷新。":"The agent needs shell access. After installing, {0} for the tool list to refresh.","MCP 工具找不到":"MCP tools not found","Skill 与 MCP 能力重叠，装了 MCP 就不必再装 Skill。":"The Skill overlaps with MCP. If you installed MCP, you don't need the Skill.","VIAL_PAGE_URL 决定 Agent 发的是链接还是附件。":"VIAL_PAGE_URL decides whether the agent sends a link or an attachment.","VIAL_PAGE_URL 决定 Agent 发的是链接还是附件。 填上你部署的功能页地址，Agent 就能发一个用户点开即填的链接；不填则只能产出 HTML 附件。 部署方式：把 site/app.html 放到任意 https 静态空间。":"{0} Fill in the address of your deployed app page and the agent can send a link the user opens and fills in; leave it empty and it can only produce an HTML attachment. To deploy: put {1} on any https static host.","Vial 提供 MCP Server 与 Agent Skill。AI 生成一个只含公钥的页面给用户填写，回传的密文由本机解密；明文默认只注入子进程环境变量，不进入模型上下文。":"Vial provides an MCP Server and an Agent Skill. The AI generates a page containing only a public key for the user to fill in; the returned ciphertext is decrypted locally. Plaintext is injected only into subprocess environment variables and never enters the model context.","Vial 瓶中信":"Vial","Vial 瓶中信 · 把密码装进瓶里，不留在聊天里":"Vial · A password in a vial, not in your chat","Vial 瓶中信 推荐":"Vial {0}","https://你的域名/app.html#clreq=eyJ2Ijox…":"https://your-domain/app.html#clreq=eyJ2Ijox…","vial_use 只把凭据注入子进程环境变量，返回值只有退出码与输出。":"vial_use only injects credentials into the subprocess environment; it returns just the exit code and output.","© 2026 Vial 瓶中信":"© 2026 Vial","· 会显示给对方":"· shown to the other party","· 分钟":"· minutes","· 可选":"· optional","· 对方点开即可填写":"· they open it to fill in","· 对方粘贴到「我来填写密码」里":"· they paste it into \"I'll fill in the password\"","① 我要索取密码":"① I want to request a password","② 我来填写密码":"② I'll fill in the password","③ 我要查看密码":"③ I want to view the password","⚠️ 当前环境无法加密，所以按钮点了没反应":"⚠️ This environment cannot encrypt, so the buttons do nothing","⚠️ 该请求已超过有效期，内容仍可查看。":"⚠️ This request has expired, but the content is still viewable.","✅ 已复制口令，请存进密码管理器，不要发给别人。":"✅ Passphrase copied. Save it in a password manager — don't share it.","✅ 已复制回传码，请粘贴到聊天窗口发给请求方。":"✅ Return code copied. Paste it into the chat and send it to the requester.","✅ 已复制回传链接，请粘贴到聊天窗口发给请求方。":"✅ Return link copied. Paste it into the chat and send it to the requester.","✅ 已复制密码。":"✅ Password copied.","✅ 已复制诊断信息。":"✅ Diagnostics copied.","✅ 已复制请求码。":"✅ Request code copied.","✅ 已复制请求链接（含说明），可直接粘贴到群里。":"✅ Request link copied (with a note) — paste it straight into the group chat.","✅ 已复制账号。":"✅ Account copied.","✓ 两次输入一致":"✓ The two entries match","✗ 两次输入不一致":"✗ The two entries don't match","一旦口令与令牌出现在同一处，凭据等于公开。需要解密时，让用户通过环境变量提供口令。":"Once the passphrase and the token appear in the same place, the credential is effectively public. When decryption is needed, have the user supply the passphrase through an environment variable.","一次性链接工具":"One-time link tools","三步完成一次无服务端加密交接，全程不经过任何第三方服务器。":"Three steps for a serverless encrypted handoff — no third-party server involved.","下载 vial-mcp.zip":"Download vial-mcp.zip","下载并解压后，假设解压到 ~/vial-mcp， 则入口是 ~/vial-mcp/mcp/vial-mcp-server.mjs。下文配置里的 /path/to/vial 都指这个目录。":"After downloading and extracting, say to {0}, the entry point is {1}. {2} in the config below refers to that directory.","不同凭证交接方式的核心差异。":"The core differences between credential handoff methods.","不含任何明文":"contains no plaintext","不夸大安全边界，明确列出无状态架构下的使用限制与风险提示。":"No exaggerated security claims — we spell out the limits and risks of a stateless architecture.","不想装 MCP 也可用 Skill：把 ~/vial/skill 整个目录复制到客户端的 skills 目录 （WorkBuddy 为 ~/.workbuddy/skills/，Claude Code 为 ~/.claude/skills/）， Agent 会在需要登录凭据时自动启用它。":"If you'd rather not install MCP, use the Skill: copy the whole {0} directory into your client's skills directory ({1} for WorkBuddy, {2} for Claude Code). The agent enables it automatically when it needs login credentials.","不能":"No","不能（谁点谁看）":"No (anyone who clicks sees it)","不适用":"N/A","两次输入的口令不一致，请检查。":"The two passphrases don't match. Please check.","两次输入的密码不一致，请检查。":"The two passwords don't match. Please check.","为什么不能直接发在聊天里":"Why not just send it in the chat","为什么安全":"Why it's safe","仅保存在本机浏览器。公共电脑或他人设备请勿勾选。":"Stored only in this browser. Don't tick this on a public or someone else's computer.","仅在自己的设备上勾选。公共电脑、共享电脑、他人设备请不要勾选；7 天后自动清除，取消勾选也会立即清除。":"Only tick this on your own device. Don't tick it on public, shared, or other people's computers; it's cleared automatically after 7 days, and unticking clears it immediately.","令牌可能被聊天工具折行截断，请对方重新完整复制一次。":"The token may have been truncated by the chat tool. Ask them to copy it again in full.","作用":"Purpose","你打开链接，输入口令查看":"You open the link and enter the passphrase to view","你的称呼":"Your name","你设口令 → 页面生成一对密钥，私钥用口令加密后随链接发出，公钥明放；":"You set a passphrase → the page generates a key pair; {0}, then sent with the link, the public key in the clear;","使用前请了解的限制。":"Limits you should know before using it.","例如：https://admin.example.com":"e.g. https://admin.example.com","例如：张工 · 技术支持":"e.g. Alex · Tech support","例如：排查订单同步异常，需要登录后台":"e.g. Investigating an order sync issue, need admin access","做不到的事我们也写出来":"{0}We also spell out what it can't do","全程不联网，可以先断网再填。":"Nothing is sent over the network — you can go offline before filling this in.","内容是密文，只有持有口令的请求方能解开。":"The content is ciphertext; only the requester holding the passphrase can decrypt it.","内容是密文，只有持有口令的请求方能解开。请不要在聊天里直接发送账号或密码。":"The content is ciphertext; only the requester holding the passphrase can decrypt it. {0}","内容是密文，只有生成这个页面的那一方能解开。":"The content is ciphertext; only the party who generated this page can decrypt it.","再输入一次口令 *":"Enter the passphrase again *","再输入一次密码 *":"Enter the password again *","写入 ~/.cursor/mcp.json。":"Write to {0}.","写入 ~/.workbuddy/mcp.json 的 mcpServers，然后在连接器管理页点「信任」。":"Write to {1} in {0}, then click \"Trust\" on the connector management page.","列出本机请求与状态":"List local requests and their state","加密中…":"Encrypting…","加密失败：":"Encryption failed:","加密并生成回传链接":"Encrypt and generate the return link","加密能力":"Encryption capability","协议":"Protocol","原因：页面运行在非安全上下文中（isSecureContext=":"Reason: the page is running in a non-secure context (isSecureContext=","双击用 Chrome / Edge 打开":"double-click to open it in Chrome / Edge","双击用 Chrome 或 Edge 打开":"double-click to open it in Chrome or Edge","双方收件箱、邮件服务器、归档备份各留一份，生命周期完全失控。":"A copy lands in both inboxes, the mail server, and the archive backups — its lifecycle is entirely out of your control.","发送后请提醒对方：用完即改密码。如条件允许，优先提供临时账号或只读账号。":"After sending, remind them to {0}. If possible, provide a temporary or read-only account.","取消":"Cancel","口令":"Passphrase","口令 *":"Passphrase *","口令不符合要求：":"The passphrase doesn't meet the rules:","口令丢了找不回来":"A lost passphrase can't be recovered","口令丢了找不回来 —— 只能重新生成一次请求。":"{0} — you can only create a new request.","口令会以明文保存在本机浏览器 7 天。":"The passphrase will be stored in plaintext in this browser for 7 days.","口令会以明文保存在本机浏览器 7 天。任何能使用这台设备浏览器的人都可能看到它。":"{0} Anyone who can use this browser may see it.","口令可被离线爆破":"The passphrase can be brute-forced offline","口令可被离线爆破 —— 8 位是下限，建议点「随机生成」用 16 位。":"{0} — 8 characters is the floor; use \"Random generate\" for 16.","口令请自行保管好。":"Keep the passphrase safe.","口令请自行保管好。丢失后无法找回，只能重新生成一次请求。":"{0} If it's lost it can't be recovered — you can only create a new request.","只有输入正确口令的人才能解开私钥、看到明文。":"Only someone who enters the correct passphrase can unwrap the private key and see the plaintext.","只用公钥":"public key only","只用公钥加密。填写方只需粘贴密码并回传，无需额外沟通解密口令。":"Encrypted with the public key only. The filler just pastes the password and sends it back — no need to communicate a decryption passphrase.","可以（纯密文）":"Yes (ciphertext only)","可用":"available","可选":"Optional","可选：Agent Skill":"Optional: Agent Skill","否":"No","否（仅用公钥）":"No (public key only)","否（这就是按钮无响应的原因）":"No (this is why the buttons do nothing)","否（零服务端）":"No (zero server)","回传内容是密文，不含任何明文，也没有任何服务器参与；":"The returned content is ciphertext, {0}, and no server is involved;","回传码":"Return code","回传码 · 对方粘贴到「我要查看密码」里":"Return code{0}","回传链接":"Return link","回传链接 / 回传码":"Return link / return code","回传链接 · 对方点开并输入口令即可查看":"Return link{0}","在本地浏览器输入只有你知道的口令，生成包含公钥的请求链接并发送。":"Enter a passphrase only you know in your local browser, generate a request link containing the public key, and send it.","在本地输入第一步设置的口令，即时解密查看明文凭证。":"Enter the passphrase you set in step one locally to decrypt and view the plaintext credentials.","填写凭据":"Fill in the credentials","填写时间":"Filled in at","处理":"Fix","备注":"Note","复制":"Copy","复制 MCP 配置":"Copy the MCP config","复制下面这段发给 Agent，它会自己下载、解压、写好配置并告诉你重启。 提示词里的地址已按你当前访问的域名填好，无需修改。":"Copy this and send it to your agent — it downloads, extracts, writes the config, and tells you when to restart. The addresses are already filled in for the domain you're visiting; no edits needed.","复制口令（自己保存）":"Copy the passphrase (keep it yourself)","复制回传码":"Copy the return code","复制密码":"Copy the password","复制提示词":"Copy the prompt","复制诊断信息":"Copy diagnostics","复制请求码":"Copy the request code","复制账号":"Copy the account","复制链接":"Copy the link","大写":"uppercase","安全":"Security","安全上下文":"Secure context","安全约定":"Security rules","安装":"Install","密码":"Password","密码管理器":"Password managers","对方不需要知道口令":"{0}They don't need the passphrase","对方只用公钥加密，全程不需要知道口令；":"They encrypt {0} and never need the passphrase;","对方在浏览器里填写，复制回传链接":"They fill it in the browser and copy the return link","对方无需知道口令，填写密码后浏览器自动用公钥加密生成回传链接。":"They don't need the passphrase — after they fill in the password, the browser encrypts it with the public key and generates the return link.","对方是否需要知道秘密":"Does the other party need to know the secret","对比维度":"Dimension","小写":"lowercase","尚未输入口令":"No passphrase entered yet","工具":"Tool","工具清单":"Tool list","工具清单按回合生成：改完配置并信任后，需要新开一个回合。":"The tool list is generated per turn: after changing the config and trusting it, start a new turn.","已从本机恢复口令（7 天内有效），请在自己的设备上使用。":"Passphrase restored from this device (valid for 7 days). Use it only on your own device.","已加密，请复制并发回给请求方":"Encrypted — copy it and send it back to the requester","已清空本页面的所有输入与令牌，可以关闭此页面。":"All inputs and tokens on this page are cleared. You can close it.","已清除，可以关闭此页面。":"Cleared. You can close this page.","已生成 16 位随机口令，请务必复制保存。":"Generated a 16-character random passphrase. Copy and save it.","已生成，请复制并发给对方":"Generated — copy it and send it to the other party","已解密":"Decrypted","强度":"Strength ","当前环境不是安全上下文（预览面板/内嵌 iframe）。请用 Chrome 双击打开文件，或访问 https。":"This environment is not a secure context (preview panel / embedded iframe). Double-click the file to open it in Chrome, or visit it over https.","当前环境限制自动复制，已为您选中上面的文本框，请按 Ctrl / ⌘ + C 复制。":"This environment blocks automatic copying. The text box above is selected — press Ctrl / ⌘ + C to copy.","当前环境限制自动复制，请手动选中页面上的对应文本后按 Ctrl / ⌘ + C 复制。":"This environment blocks automatic copying. Select the text on the page manually and press Ctrl / ⌘ + C.","怎么用":"How it works","我来填写密码":"I'll fill in the password","我要查看密码":"I want to view the password","我要索取密码":"I want to request a password","或用浏览器访问 http://127.0.0.1:端口/vial.html。":"or visit http://127.0.0.1:port/vial.html in your browser.","找不到本机私钥":"Local private key not found","技术支持在群里向客户要账号密码、AI 客户端需要用户密码时，明文永不进入聊天记录。无服务端，无账号，无网络请求。":"When support asks a customer for credentials in a group chat, or an AI client needs a user's password, plaintext never enters the chat history. No server, no accounts, no network requests.","把「请求链接」发给对方即可。":"Just send the \"request link\" to the other party.","把密码装进瓶里，不留在聊天里。":"A password in a vial, not in your chat.","把文件部署到任意 https:// 静态空间。":"Deploy the file to any {0} static host.","把这个 HTML 文件下载到本地，双击用 Chrome 或 Edge 打开（最简单）；":"Download this HTML file locally and {0} (easiest);","按钮点了没反应":"The buttons do nothing","排查结束立即提醒对方改密，优先索要临时/只读账号。":"When you're done investigating, remind them to change the password, and prefer temporary / read-only accounts.","排错":"Troubleshooting","推荐":"recommended","数字":"digits","新开一个回合":"start a new turn","方式一：让 Agent 自己装（推荐）":"Option 1: let the agent install it (recommended)","方式二：手动配置":"Option 2: configure it manually","方案对比":"How it compares","无":"none","无服务端 · 零账号 · 纯浏览器端加密":"No server · no accounts · encrypted entirely in the browser","无账号、无存储、无网络请求。所有加解密运算均在本地浏览器内存中完成。":"No accounts, no storage, no network requests. All encryption happens in local browser memory.","明文是否留在聊天":"Does plaintext stay in the chat","明文永久留在聊天记录、搜索与备份里，任何人随时可以回溯检索。":"Plaintext stays permanently in chat history, search, and backups — anyone can look it up at any time.","是":"Yes","是否返回明文":"Returns plaintext","是否需要服务端":"Needs a server","是（iframe）":"Yes (iframe)","是（聊天平台）":"Yes (the chat platform)","显示":"Show","有效期 · 分钟":"Valid for{0}","有效期至":"Expires","有效期需在 1 ~ 43200 分钟之间。":"The validity must be between 1 and 43200 minutes.","本地加密 · 不联网":"Encrypted locally · offline","来源":"Origin","查看工具清单":"See the tool list","正在派生密钥（PBKDF2 60 万次，约需 1 秒）…":"Deriving the key (PBKDF2, 600k rounds, about 1 second)…","正在解密（PBKDF2 60 万次，约需 1 秒）…":"Decrypting (PBKDF2, 600k rounds, about 1 second)…","每一次随手粘贴，都会在不受控的地方留下永久副本。":"Every casual paste leaves a permanent copy somewhere you don't control.","没有可复制的链接，请改用「复制回传码」。":"No link to copy — use \"Copy the return code\" instead.","没有可复制的链接，请改用「复制请求码」。":"No link to copy — use \"Copy the request code\" instead.","没有服务器":"{0}No server","没有阅后即焚":"No burn-after-reading","没有阅后即焚 —— 无服务端即无状态，链接可被反复打开。":"{0} — no server means no state, so the link can be opened again and again.","浏览器":"Browser","浏览器只在安全上下文里提供加密能力（Web Crypto）：双击打开的本地文件 file://、https://、以及 http://127.0.0.1。 预览面板、内嵌 iframe 常常不是安全上下文，加密能力会被浏览器直接禁用。":"Browsers only provide encryption (Web Crypto) in a {0}: a local file opened by double-click ({1}), {2}, and {3}. Preview panels and embedded iframes are often not secure contexts, so the browser disables encryption outright.","清空并关闭":"Clear and close","清除并关闭":"Clear and close","点「随机生成」最稳妥":"\"Random generate\" is the safest","特殊":"symbols","现象":"Symptom","生成凭据请求（只含公钥的页面 + 本机私钥）":"Create a credential request (a page with only the public key + a local private key)","生成失败：":"Generation failed:","生成索取链接":"Generate the request link","用完即改密码":"change the password once done","用密码学与零服务端架构替代口头承诺。":"Cryptography and a serverless architecture instead of verbal promises.","用户":"User","用户帮我看下订单同步为什么异常，后台要登录":"{0}Can you look into why order sync is failing? The admin panel needs a login.","用法示例":"Usage example","用浏览器访问 http://127.0.0.1:端口/vial.html；":"Visit {0} in your browser;","用途":"Purpose","用途 * · 会显示给对方":"Purpose *{0}","直接在群里发":"Sending it in the group chat","确认在本机记住口令？":"Remember the passphrase on this device?","确认记住 7 天":"Remember for 7 days","私钥在另一台机器，或已被 forget 销毁。只能重新生成请求。":"The private key is on another machine, or was destroyed by {0}. You can only create a new request.","私钥用口令加密":"the private key is encrypted with the passphrase","粘贴对方发回的回传链接或回传码。":"Paste the return link or return code they sent back.","粘贴对方发来的请求链接或请求码。":"Paste the request link or request code they sent you.","系统":"System","系统 / 网址":"System / URL","给对方的话 · 可选":"A note for them{0}","群聊会记住一切":"Group chats remember everything","至少 2 类字符":"at least 2 character classes","至少 8 位":"at least 8 characters","若 Agent 说找不到工具：工具清单按回合生成，需新开一个回合；仍不行再看下方排错。":"If the agent says it can't find the tools: the tool list is generated per turn, so you need to {0}; if it still fails, see Troubleshooting below.","被嵌入预览":"Embedded in a preview","被浏览器禁用":"disabled by the browser","装好后不用主动提工具名——Agent 判断需要登录凭据时会自己调用 vial_request。":"Once installed you don't need to name the tool — the agent calls {0} on its own when it decides it needs login credentials.","解决办法（任选其一）":"How to fix it (any one of these)","解决办法：把这个文件下载到本地，双击用 Chrome / Edge 打开；":"Fix: download this file locally and double-click to open it in Chrome / Edge;","解密后把凭据注入子进程环境变量并执行命令":"Decrypt, inject the credentials into the subprocess environment, and run a command","解密失败":"Decryption failed","解密并返回明文（不推荐）":"Decrypt and return plaintext (not recommended)","解密查看":"Decrypt and view","让 AI 索要密码，但密码不进对话":"Let AI ask for passwords without the password entering the conversation","记住口令 7 天仅保存在本机浏览器。公共电脑或他人设备请勿勾选。":"Remember the passphrase for 7 days {0}","设一个只有你知道的口令，生成链接发给对方。对方填写时用不到它。":"Set a passphrase only you know and generate a link to send. They won't need it to fill in.","设置口令，复制链接发给对方":"Set a passphrase, copy the link, send it over","诊断信息（可直接复制发给技术支持）":"Diagnostics (copy and send to support)","诚实边界":"Honest limits","该请求已过期，请向对方索取新的链接。":"This request has expired. Ask the other party for a new link.","该请求已过期，请向对方索取新的页面。":"This request has expired. Ask the other party for a new page.","说明":"Note","请不要在聊天里直接发送账号或密码。":"Never send accounts or passwords directly in the chat.","请先粘贴回传链接或回传码。":"Paste the return link or return code first.","请先粘贴请求链接或请求码。":"Paste the request link or request code first.","请先载入请求。":"Load a request first.","请再次输入上方口令":"Enter the passphrase above again","请勿把明文粘贴到聊天记录里。用完请提醒对方改密码。":"Don't paste plaintext into the chat history. Remind them to change the password once done.","请填写用途，对方需要知道为什么索要密码。":"Fill in the purpose — the other party needs to know why you're asking for the password.","请填写：":"Please fill in:","请打开这个链接，填一下账号密码，填完把回传码复制发回给我：":"Please open this link and fill in the account and password, then copy the return code and send it back to me:","请把本页面文件和「请求码」一起发给对方，对方打开后粘贴请求码。":"Send them this page file together with the \"request code\"; they open the page and paste the code.","请求信息（请核对）":"Request details (please check)","请求方":"Requester","请求码 · 对方粘贴到「我来填写密码」里":"Request code{0}","请求链接 / 请求码":"Request link / request code","请求链接 · 对方点开即可填写":"Request link{0}","请求链接与回传链接都只是密文，即使发在公开群聊中也不会泄露明文。":"Both the request link and the return link are just ciphertext — posting them in a public group chat leaks no plaintext.","请求链接内容不完整，请让对方重新生成一次。":"The request link is incomplete. Ask the other party to generate a new one.","请求链接已损坏，请让对方重新生成一次。":"The request link is damaged. Ask the other party to generate a new one.","请输入口令。":"Enter the passphrase.","账号":"Account","贴进对话就进入模型上下文与会话历史，难以从日志中彻底抹除。":"Once pasted into the conversation it enters the model context and session history, and is hard to scrub from logs.","载入":"Load","载入请求":"Load the request","输入口令以解密":"Enter the passphrase to decrypt","输入登录账号或邮箱":"Enter the login account or email","这个页面做了什么":"What this page does","这是「密钥模式」令牌（cl1），请用命令行解密：vial decrypt <令牌>":"This is a \"key mode\" token (cl1). Decrypt it from the command line: vial decrypt <token>","这是你生成请求时自己设的口令。":"This is the passphrase you set when you created the request.","邮件会留存多年":"Email keeps it for years","重启客户端后，让 Agent 跑一句：":"After restarting the client, ask the agent to run:","重启客户端或新开一个回合":"restart the client or start a new turn","链接可以公开":"{0}Links can be public","链接能否公开":"Can the link be public","销毁本机私钥":"Destroy the local private key","销毁本机私钥，此后该请求的令牌将无法再解密。":"Destroy the local private key. Tokens for that request can no longer be decrypted afterwards.","随机生成":"Random generate","隐藏":"Hide","需双方同平台账号":"Both need accounts on the same platform","需双方账号":"Both need accounts","需登录权限":"Needs login permission","需要 Node ≥ 18（零依赖，无需 npm install）。两种方式：让 Agent 自己装，或手动配。":"Requires Node ≥ 18 (zero dependencies, no npm install). Two ways: let the agent install it, or configure it manually.","页面文件不完整（缺少加密核心），请向对方索取完整文件。":"The page file is incomplete (missing the crypto core). Ask the other party for the full file.","页面脚本没有运行。":"The page script did not run.","页面脚本没有运行。如果这条提示一直显示，说明当前预览环境禁用了页面脚本。 请把本文件下载到本地后双击用 Chrome / Edge 打开，或用浏览器访问 http://127.0.0.1 / https:// 地址。":"{0} If this message stays, the preview environment has disabled page scripts. Download this file locally and {1}, or visit {2} or {3}.","验证装好了":"Verify the install","（已过期）":"(expired)","（当前是本地文件打开，无法生成可点击链接——请复制下方请求码发给对方）":"(opened as a local file, so no clickable link can be generated — copy the request code below and send it)","（无）":"(none)","（未填写）":"(not filled in)","（约":" (about ","，且被嵌入在预览面板/iframe 内":", and it's embedded in a preview panel / iframe","当前环境无法使用浏览器的加密能力（Web Crypto），所以无法加密或解密。":"This browser can't use its encryption capability (Web Crypto), so nothing can be encrypted or decrypted.","http://127.0.0.1:端口/vial.html":"http://127.0.0.1:port/vial.html","返回明文":"Returns plaintext","、":", ","语言":"Language","非法的 base64url 字符":"Illegal base64url character","WebCrypto 不可用：请用 Chrome/Edge/Firefox 的 file:// 或 https 打开本页面（http 明文页面不支持）":"WebCrypto unavailable: open this page via file:// or https in Chrome/Edge/Firefox (plain http is not supported)","令牌格式不正确（应为 cl1.<rid>.<exp>.<fp>.<eph>.<iv>.<ct>）":"Malformed token (expected cl1.<rid>.<exp>.<fp>.<eph>.<iv>.<ct>)","令牌指纹不匹配，可能来自被篡改的页面":"Token fingerprint mismatch — it may come from a tampered page","令牌过期时间与请求不一致，可能被重放":"Token expiry does not match the request — it may be a replay","浏览器未导出私钥标量，无法使用口令模式":"The browser did not export the private key scalar, so passphrase mode is unavailable","令牌格式不正确（应为 cl2.<rid>.<exp>.<iter>.<salt>.<wiv>.<wd>.<pub>.<eph>.<iv>.<ct>）":"Malformed token (expected cl2.<rid>.<exp>.<iter>.<salt>.<wiv>.<wd>.<pub>.<eph>.<iv>.<ct>)","令牌的 KDF 参数异常":"The token has abnormal KDF parameters","口令不正确，无法解开私钥":"Wrong passphrase — the private key cannot be unlocked","私钥数据异常":"The private key data is malformed","口令正确但内容解密失败，令牌可能被截断或改动":"The passphrase is correct but the content failed to decrypt — the token may be truncated or altered","请求码已损坏，请让索取者重新复制一次":"The request code is damaged — ask the requester to copy it again","请求码内容不完整":"The request code is incomplete","需包含数字、大写字母、小写字母、特殊字符中的至少 2 类":"Include at least 2 of: digits, uppercase, lowercase, special characters","很强":"very strong","强":"strong","中":"medium","弱":"weak","未识别到令牌，应形如 cl1.… 或 cl2.…（可直接粘贴整条链接或整段聊天文本）":"No token found — it should look like cl1.… or cl2.… (you can paste the whole link or the whole chat message)","未识别到请求码，应形如 clr1.…（可直接粘贴整条链接或整段聊天文本）":"No request code found — it should look like clr1.… (you can paste the whole link or the whole chat message)","(空)":"(empty)","已复制":"Copied","已选中，请按 Ctrl/⌘+C":"Selected — press Ctrl/⌘+C"},
    ja: {"(不可用)":"(利用不可)","01 口令与私钥永不进入聊天":"{0} パスフレーズと秘密鍵は決してチャットに入れない","02 优先用 vial_use，而非 vial_reveal":"{0} vial_reveal より vial_use を優先","03 用完调用 vial_forget":"{0} 使い終わったら vial_forget を呼ぶ","04 提醒对方改密码":"{0} 相手にパスワード変更を促す","AI / MCP 接入 · Vial 瓶中信":"AI / MCP 連携 · Vial","AI 会把它写进上下文":"AI がコンテキストに書き込む","AI 客户端接入":"AI クライアント連携","AI 接入":"AI 連携","AI已收到。我用 vial_use 登录，明文只进入子进程，不写入对话。":"{0}受け取りました。{1} でログインします。平文は子プロセスにのみ渡り、会話には書き込まれません。","AI我需要登录你的后台。请打开这个链接填账号密码，填完点「复制回传码」，把复制到的 cl1.… 发给我——密码不会进入对话。https://你的域名/app.html#clreq=eyJ2Ijox…":"{0}管理画面にログインする必要があります。このリンクを開いてアカウントとパスワードを入力し、「返送コードをコピー」を押して、表示された {1} を送ってください。パスワードは会話に入りません。{2}{3}","Agent 应该调用 vial_status 并回「本机还没有任何凭据请求」。看到这句话就说明工具已挂载。":"Agent は {0} を呼び出し、「この端末にはまだ認証情報リクエストがありません」と返すはずです。この返答が返ればツールは組み込まれています。","Agent 需要能执行 shell 命令。装完重启客户端或新开一个回合，工具清单才会刷新。":"Agent にはシェル実行権限が必要です。インストール後は{0}してください。ツール一覧が更新されます。","MCP 工具找不到":"MCP ツールが見つからない","Skill 与 MCP 能力重叠，装了 MCP 就不必再装 Skill。":"Skill は MCP と機能が重複します。MCP を入れたなら Skill は不要です。","VIAL_PAGE_URL 决定 Agent 发的是链接还是附件。":"VIAL_PAGE_URL が、Agent がリンクを送るか添付ファイルを送るかを決めます。","VIAL_PAGE_URL 决定 Agent 发的是链接还是附件。 填上你部署的功能页地址，Agent 就能发一个用户点开即填的链接；不填则只能产出 HTML 附件。 部署方式：把 site/app.html 放到任意 https 静态空间。":"{0} デプロイ済みの機能ページ URL を設定すると、Agent はユーザーが開いて入力できるリンクを送れます。設定しない場合は HTML 添付ファイルしか生成できません。デプロイ方法：{1} を任意の https 静的ホスティングに置きます。","Vial 提供 MCP Server 与 Agent Skill。AI 生成一个只含公钥的页面给用户填写，回传的密文由本机解密；明文默认只注入子进程环境变量，不进入模型上下文。":"Vial は MCP サーバーと Agent Skill を提供します。AI は公開鍵のみを含むページを生成してユーザーに入力してもらい、返送された暗号文は端末上で復号します。平文は子プロセスの環境変数にのみ注入され、モデルのコンテキストには入りません。","Vial 瓶中信":"Vial","Vial 瓶中信 · 把密码装进瓶里，不留在聊天里":"Vial · パスワードは瓶の中。チャットには残さない","Vial 瓶中信 推荐":"Vial {0}","bit）· 已命中":" bit）· 一致 ","https://你的域名/app.html#clreq=eyJ2Ijox…":"https://your-domain/app.html#clreq=eyJ2Ijox…","vial_use 只把凭据注入子进程环境变量，返回值只有退出码与输出。":"vial_use は認証情報を子プロセスの環境変数に注入するだけで、戻り値は終了コードと出力のみです。","© 2026 Vial 瓶中信":"© 2026 Vial","· 会显示给对方":"· 相手に表示されます","· 偏弱，建议 12 位以上或点「随机生成」":" · 弱い — 12 文字以上にするか「ランダム生成」を押してください","· 分钟":"· 分","· 可选":"· 任意","· 对方点开即可填写":"· 相手が開いて入力します","· 对方点开即可查看":"· 相手が開いて確認します","· 对方点开并输入口令即可查看":"· 相手が開いてパスフレーズを入力すると確認できます","· 对方粘贴到「我来填写密码」里":"· 相手が「パスワードを入力する」に貼り付けます","· 对方粘贴到「我要查看密码」里":"· 相手が「パスワードを確認したい」に貼り付けます","· 尚未满足全部规则":" · まだすべての条件を満たしていません","· 直接粘贴到对话里发回给请求方":"· 会話に貼り付けて依頼者に返送します","① 我要索取密码":"① パスワードを請求したい","② 我来填写密码":"② パスワードを入力する","③ 我要查看密码":"③ パスワードを確認したい","⚠️ 当前环境无法加密，所以按钮点了没反应":"⚠️ この環境では暗号化できないため、ボタンを押しても反応しません","⚠️ 该请求已超过有效期，内容仍可查看。":"⚠️ このリクエストは有効期限を過ぎていますが、内容は引き続き確認できます。","✅ 已复制口令，请存进密码管理器，不要发给别人。":"✅ パスフレーズをコピーしました。パスワードマネージャーに保存し、他人に送らないでください。","✅ 已复制回传码，请粘贴到聊天窗口发给请求方。":"✅ 返送コードをコピーしました。チャットに貼り付けて依頼者に送ってください。","✅ 已复制回传链接，请粘贴到聊天窗口发给请求方。":"✅ 返送リンクをコピーしました。チャットに貼り付けて依頼者に送ってください。","✅ 已复制密码。":"✅ パスワードをコピーしました。","✅ 已复制诊断信息。":"✅ 診断情報をコピーしました。","✅ 已复制请求码。":"✅ リクエストコードをコピーしました。","✅ 已复制请求链接（含说明），可直接粘贴到群里。":"✅ リクエストリンク（説明付き）をコピーしました。グループチャットにそのまま貼り付けられます。","✅ 已复制账号。":"✅ アカウントをコピーしました。","✓ 两次输入一致":"✓ 2 回の入力が一致しました","✗ 两次输入不一致":"✗ 2 回の入力が一致しません","一旦口令与令牌出现在同一处，凭据等于公开。需要解密时，让用户通过环境变量提供口令。":"パスフレーズとトークンが同じ場所に現れると、認証情報は事実上公開されます。復号が必要な時は、ユーザーに環境変数でパスフレーズを提供してもらってください。","一次性链接工具":"使い捨てリンクツール","三步完成一次无服务端加密交接，全程不经过任何第三方服务器。":"3 ステップでサーバーなしの暗号化引き渡し。途中で第三者サーバーを一切経由しません。","下载 vial-mcp.zip":"vial-mcp.zip をダウンロード","下载并解压后，假设解压到 ~/vial-mcp， 则入口是 ~/vial-mcp/mcp/vial-mcp-server.mjs。下文配置里的 /path/to/vial 都指这个目录。":"ダウンロードして展開したら {0} に置いたとすると、エントリポイントは {1} です。以下の設定の {2} はこのディレクトリを指します。","不同凭证交接方式的核心差异。":"認証情報の引き渡し方法ごとの本質的な違い。","不含任何明文":"平文を一切含まない","不夸大安全边界，明确列出无状态架构下的使用限制与风险提示。":"セキュリティ境界を過大に語らず、ステートレス構成における利用上の制約とリスクを明記しています。","不想装 MCP 也可用 Skill：把 ~/vial/skill 整个目录复制到客户端的 skills 目录 （WorkBuddy 为 ~/.workbuddy/skills/，Claude Code 为 ~/.claude/skills/）， Agent 会在需要登录凭据时自动启用它。":"MCP を入れたくない場合は Skill を使えます：{0} ディレクトリ全体をクライアントの skills ディレクトリ（WorkBuddy は {1}、Claude Code は {2}）にコピーします。Agent はログイン情報が必要になった時点で自動的に有効化します。","不能":"不可","不能（谁点谁看）":"不可（押した人が全員見られます）","不适用":"該当なし","两次输入的口令不一致，请检查。":"2 回のパスフレーズが一致しません。確認してください。","两次输入的密码不一致，请检查。":"2 回のパスワードが一致しません。確認してください。","为什么不能直接发在聊天里":"なぜチャットで直接送ってはいけないのか","为什么安全":"なぜ安全なのか","仅保存在本机浏览器。公共电脑或他人设备请勿勾选。":"このブラウザーにのみ保存されます。共用端末や他人の端末ではチェックしないでください。","仅在自己的设备上勾选。公共电脑、共享电脑、他人设备请不要勾选；7 天后自动清除，取消勾选也会立即清除。":"自分の端末でのみチェックしてください。共用端末や他人の端末ではチェックしないでください。7 日後に自動消去され、チェックを外すと即座に消去されます。","令牌可能被聊天工具折行截断，请对方重新完整复制一次。":"チャットツールの折り返しでトークンが途切れた可能性があります。相手に完整的にもう一度コピーしてもらってください。","作用":"用途","你打开链接，输入口令查看":"リンクを開いてパスフレーズを入力すると確認できます","你的称呼":"あなたの名前","你设口令 → 页面生成一对密钥，私钥用口令加密后随链接发出，公钥明放；":"パスフレーズを設定 → ページが鍵ペアを生成し、{0}してリンクに添付、公開鍵は平文で置きます；","使用前请了解的限制。":"利用前に知っておくべき制約。","例如：https://admin.example.com":"例：https://admin.example.com","例如：张工 · 技术支持":"例：田中 · 技術サポート","例如：排查订单同步异常，需要登录后台":"例：注文同期の不具合調査のため管理画面にログインが必要","做不到的事我们也写出来":"{0}できないことも書きます","全程不联网，可以先断网再填。":"通信は一切行いません。オフラインにしてから入力しても構いません。","内容是密文，只有持有口令的请求方能解开。":"内容は暗号文です。パスフレーズを持つ依頼者のみが復号できます。","内容是密文，只有持有口令的请求方能解开。请不要在聊天里直接发送账号或密码。":"内容は暗号文です。パスフレーズを持つ依頼者のみが復号できます。{0}","内容是密文，只有生成这个页面的那一方能解开。":"内容は暗号文です。このページを生成した側のみが復号できます。","再输入一次口令 *":"パスフレーズをもう一度入力 *","再输入一次密码 *":"パスワードをもう一度入力 *","写入 ~/.cursor/mcp.json。":"{0} に書き込みます。","写入 ~/.workbuddy/mcp.json 的 mcpServers，然后在连接器管理页点「信任」。":"{0} の {1} に書き込み、コネクター管理画面で「信頼」を押します。","列出本机请求与状态":"端末上のリクエストと状態を一覧表示","加密中…":"暗号化中…","加密失败：":"暗号化に失敗しました：","加密并生成回传链接":"暗号化して返送リンクを生成","加密能力":"暗号化機能","协议":"プロトコル","原因：页面运行在非安全上下文中（isSecureContext=":"原因：ページが非セキュアコンテキストで実行されています（isSecureContext=","双击用 Chrome / Edge 打开":"ダブルクリックして Chrome / Edge で開く","双击用 Chrome 或 Edge 打开":"ダブルクリックして Chrome または Edge で開く","双方收件箱、邮件服务器、归档备份各留一份，生命周期完全失控。":"双方の受信トレイ、メールサーバー、アーカイブバックアップにそれぞれコピーが残り、ライフサイクルは完全に制御不能になります。","发送后请提醒对方：用完即改密码。如条件允许，优先提供临时账号或只读账号。":"送信後、相手に{0}と伝えてください。可能なら一時アカウントや読み取り専用アカウントを用意してください。","取消":"キャンセル","口令":"パスフレーズ","口令 *":"パスフレーズ *","口令不符合要求：":"パスフレーズが条件を満たしていません：","口令丢了找不回来":"パスフレーズを 잃うと復元できません","口令丢了找不回来 —— 只能重新生成一次请求。":"{0} — リクエストを作り直すしかありません。","口令会以明文保存在本机浏览器 7 天。":"パスフレーズはこのブラウザーに平文で 7 日間保存されます。","口令会以明文保存在本机浏览器 7 天。任何能使用这台设备浏览器的人都可能看到它。":"{0}この端末のブラウザーを使える人なら誰でも見ることができます。","口令可被离线爆破":"パスフレーズはオフラインで総当たり攻撃可能","口令可被离线爆破 —— 8 位是下限，建议点「随机生成」用 16 位。":"{0} — 8 文字は下限です。「ランダム生成」で 16 文字にしてください。","口令请自行保管好。":"パスフレーズは自分で保管してください。","口令请自行保管好。丢失后无法找回，只能重新生成一次请求。":"{0}失うと復元できず、リクエストを作り直すしかありません。","只有输入正确口令的人才能解开私钥、看到明文。":"正しいパスフレーズを入力した人だけが秘密鍵を復元して平文を見られます。","只用公钥":"公開鍵のみ","只用公钥加密。填写方只需粘贴密码并回传，无需额外沟通解密口令。":"公開鍵のみで暗号化します。入力側はパスワードを貼り付けて返送するだけで、復号用パスフレーズを伝える必要はありません。","可以（纯密文）":"可（暗号文のみ）","可用":"利用可能","可选":"任意","可选：Agent Skill":"任意：Agent Skill","否":"いいえ","否（仅用公钥）":"いいえ（公開鍵のみ）","否（这就是按钮无响应的原因）":"いいえ（これがボタンが反応しない理由です）","否（零服务端）":"いいえ（サーバーなし）","回传内容是密文，不含任何明文，也没有任何服务器参与；":"返送される内容は暗号文で、{0}、サーバーも一切介在しません；","回传码":"返送コード","回传码 · 对方粘贴到「我要查看密码」里":"返送コード{0}","回传链接":"返送リンク","回传链接 / 回传码":"返送リンク / 返送コード","回传链接 · 对方点开并输入口令即可查看":"返送リンク{0}","在本地浏览器输入只有你知道的口令，生成包含公钥的请求链接并发送。":"ローカルのブラウザーで自分だけが知るパスフレーズを入力し、公開鍵を含むリクエストリンクを生成して送信します。","在本地输入第一步设置的口令，即时解密查看明文凭证。":"手順 1 で設定したパスフレーズをローカルで入力すると、即座に復号して平文の認証情報を確認できます。","填写凭据":"認証情報を入力","填写时间":"入力時刻","处理":"対処","备注":"備考","复制":"コピー","复制 MCP 配置":"MCP 設定をコピー","复制下面这段发给 Agent，它会自己下载、解压、写好配置并告诉你重启。 提示词里的地址已按你当前访问的域名填好，无需修改。":"これをコピーして Agent に送ると、ダウンロード・展開・設定の書き込みまで自動で行い、再起動のタイミングも教えてくれます。プロンプト内の URL は現在アクセス中のドメインで埋め込み済みなので、変更は不要です。","复制口令（自己保存）":"パスフレーズをコピー（自分で保管）","复制回传码":"返送コードをコピー","复制密码":"パスワードをコピー","复制提示词":"プロンプトをコピー","复制诊断信息":"診断情報をコピー","复制请求码":"リクエストコードをコピー","复制账号":"アカウントをコピー","复制链接":"リンクをコピー","大写":"大文字","安全":"セキュリティ","安全上下文":"セキュアコンテキスト","安全约定":"セキュリティ規約","安装":"インストール","密码":"パスワード","密码管理器":"パスワードマネージャー","对方不需要知道口令":"{0}相手はパスフレーズを知る必要がない","对方只用公钥加密，全程不需要知道口令；":"相手は{0}暗号化し、パスフレーズを知る必要はありません；","对方在浏览器里填写，复制回传链接":"相手がブラウザーで入力し、返送リンクをコピーします","对方无需知道口令，填写密码后浏览器自动用公钥加密生成回传链接。":"相手はパスフレーズを知る必要がなく、パスワードを入力するとブラウザーが公開鍵で自動暗号化して返送リンクを生成します。","对方是否需要知道秘密":"相手が秘密を知る必要があるか","对比维度":"比較軸","小写":"小文字","尚未输入口令":"パスフレーズが未入力です","工具":"ツール","工具清单":"ツール一覧","工具清单按回合生成：改完配置并信任后，需要新开一个回合。":"ツール一覧はターンごとに生成されます。設定を変更して信頼したら、新しいターンを開始してください。","已从本机恢复口令（7 天内有效），请在自己的设备上使用。":"この端末からパスフレーズを復元しました（7 日間有効）。自分の端末でのみ使用してください。","已加密，请复制并发回给请求方":"暗号化済み — コピーして依頼者に返送してください","已清空本页面的所有输入与令牌，可以关闭此页面。":"このページの入力内容とトークンをすべて消去しました。ページを閉じて構いません。","已清除，可以关闭此页面。":"消去しました。ページを閉じて構いません。","已生成 16 位随机口令，请务必复制保存。":"16 文字のランダムパスフレーズを生成しました。必ずコピーして保存してください。","已生成，请复制并发给对方":"生成しました — コピーして相手に送ってください","已解密":"復号済み","强度":"強度 ","当前环境不是安全上下文（预览面板/内嵌 iframe）。请用 Chrome 双击打开文件，或访问 https。":"この環境はセキュアコンテキストではありません（プレビューパネル / 埋め込み iframe）。Chrome でファイルをダブルクリックして開くか、https でアクセスしてください。","当前环境限制自动复制，已为您选中上面的文本框，请按 Ctrl / ⌘ + C 复制。":"この環境では自動コピーが制限されています。上のテキストボックスを選択済みです。Ctrl / ⌘ + C でコピーしてください。","当前环境限制自动复制，请手动选中页面上的对应文本后按 Ctrl / ⌘ + C 复制。":"この環境では自動コピーが制限されています。ページ上の該当テキストを手動で選択し、Ctrl / ⌘ + C でコピーしてください。","怎么用":"使い方","我来填写密码":"パスワードを入力する","我要查看密码":"パスワードを確認したい","我要索取密码":"パスワードを請求したい","或用浏览器访问 http://127.0.0.1:端口/vial.html。":"またはブラウザーで http://127.0.0.1:ポート/vial.html にアクセスします。","找不到本机私钥":"端末の秘密鍵が見つからない","技术支持在群里向客户要账号密码、AI 客户端需要用户密码时，明文永不进入聊天记录。无服务端，无账号，无网络请求。":"技術サポートがグループチャットで顧客に認証情報を求める時や、AI クライアントがユーザーのパスワードを必要とする時、平文がチャット履歴に残ることはありません。サーバーなし、アカウントなし、通信なし。","把「请求链接」发给对方即可。":"「リクエストリンク」を相手に送るだけです。","把密码装进瓶里，不留在聊天里。":"パスワードは瓶の中。チャットには残さない。","把文件部署到任意 https:// 静态空间。":"ファイルを任意の {0} 静的ホスティングにデプロイします。","把这个 HTML 文件下载到本地，双击用 Chrome 或 Edge 打开（最简单）；":"この HTML ファイルをローカルにダウンロードし、{0}（最も簡単）；","按钮点了没反应":"ボタンを押しても反応しない","排查结束立即提醒对方改密，优先索要临时/只读账号。":"調査が終わったらすぐに相手へパスワード変更を促し、一時アカウントや読み取り専用アカウントを優先して求めてください。","排错":"トラブルシューティング","推荐":"推奨","数字":"数字","新开一个回合":"新しいターンを開始","方式一：让 Agent 自己装（推荐）":"方法 1：Agent にインストールさせる（推奨）","方式二：手动配置":"方法 2：手動で設定","方案对比":"方式の比較","无":"なし","无服务端 · 零账号 · 纯浏览器端加密":"サーバーなし · アカウントなし · ブラウザー内で完結する暗号化","无账号、无存储、无网络请求。所有加解密运算均在本地浏览器内存中完成。":"アカウントなし、ストレージなし、通信なし。暗号化・復号はすべてローカルブラウザーのメモリ内で完結します。","明文是否留在聊天":"平文がチャットに残るか","明文永久留在聊天记录、搜索与备份里，任何人随时可以回溯检索。":"平文はチャット履歴・検索・バックアップに永久に残り、誰でもいつでも遡って検索できます。","是":"はい","是否返回明文":"平文を返すか","是否需要服务端":"サーバーが必要か","是（iframe）":"はい（iframe）","是（聊天平台）":"はい（チャットプラットフォーム）","显示":"表示","有效期 · 分钟":"有効期限{0}","有效期至":"有効期限","有效期需在 1 ~ 43200 分钟之间。":"有効期限は 1 〜 43200 分の範囲で指定してください。","本地加密 · 不联网":"ローカル暗号化 · 通信なし","来源":"オリジン","查看工具清单":"ツール一覧を見る","正在派生密钥（PBKDF2 60 万次，约需 1 秒）…":"鍵を導出中（PBKDF2 60 万回、約 1 秒）…","正在解密（PBKDF2 60 万次，约需 1 秒）…":"復号中（PBKDF2 60 万回、約 1 秒）…","每一次随手粘贴，都会在不受控的地方留下永久副本。":"何気ない貼り付けのたびに、管理できない場所に永久コピーが残ります。","没有可复制的链接，请改用「复制回传码」。":"コピーできるリンクがありません。「返送コードをコピー」を使ってください。","没有可复制的链接，请改用「复制请求码」。":"コピーできるリンクがありません。「リクエストコードをコピー」を使ってください。","没有服务器":"{0}サーバーなし","没有阅后即焚":"閲覧後破棄なし","没有阅后即焚 —— 无服务端即无状态，链接可被反复打开。":"{0} — サーバーがないということは状態がないということなので、リンクは何度でも開けます。","浏览器":"ブラウザー","浏览器只在安全上下文里提供加密能力（Web Crypto）：双击打开的本地文件 file://、https://、以及 http://127.0.0.1。 预览面板、内嵌 iframe 常常不是安全上下文，加密能力会被浏览器直接禁用。":"ブラウザーが暗号化機能（Web Crypto）を提供するのは{0}のみです：ダブルクリックで開いたローカルファイル {1}、{2}、および {3}。プレビューパネルや埋め込み iframe は多くの場合セキュアコンテキストではなく、暗号化機能はブラウザーによって無効化されます。","清空并关闭":"クリアして閉じる","清除并关闭":"消去して閉じる","点「随机生成」最稳妥":"「ランダム生成」が最も安全です","特殊":"記号","现象":"症状","生成凭据请求（只含公钥的页面 + 本机私钥）":"認証情報リクエストを生成（公開鍵のみを含むページ + 端末上の秘密鍵）","生成失败：":"生成に失敗しました：","生成索取链接":"リクエストリンクを生成","用完即改密码":"使い終わったらパスワードを変更","用密码学与零服务端架构替代口头承诺。":"口頭の約束ではなく、暗号技術とサーバーなし構成で代替します。","用户":"ユーザー","用户帮我看下订单同步为什么异常，后台要登录":"{0}注文同期がなぜ異常なのか調べてください。管理画面にログインが必要です。","用法示例":"使用例","用浏览器访问 http://127.0.0.1:端口/vial.html；":"ブラウザーで {0} にアクセスします；","用途":"用途","用途 * · 会显示给对方":"用途 *{0}","直接在群里发":"グループチャットで直接送る","确认在本机记住口令？":"この端末にパスフレーズを記憶させますか？","确认记住 7 天":"7 日間記憶する","私钥在另一台机器，或已被 forget 销毁。只能重新生成请求。":"秘密鍵が別の端末にあるか、{0} で破棄されました。リクエストを作り直すしかありません。","私钥用口令加密":"秘密鍵はパスフレーズで暗号化","粘贴对方发回的回传链接或回传码。":"相手から返送された返送リンクまたは返送コードを貼り付けてください。","粘贴对方发来的请求链接或请求码。":"相手から送られたリクエストリンクまたはリクエストコードを貼り付けてください。","系统":"システム","系统 / 网址":"システム / URL","给对方的话 · 可选":"相手へのメッセージ{0}","群聊会记住一切":"グループチャットはすべてを記憶する","至少 2 类字符":"2 種類以上の文字種","至少 8 位":"8 文字以上","若 Agent 说找不到工具：工具清单按回合生成，需新开一个回合；仍不行再看下方排错。":"Agent がツールを見つけられないと言う場合：ツール一覧はターンごとに生成されるので、{0}必要があります。それでもだめなら下のトラブルシューティングを参照してください。","被嵌入预览":"プレビューに埋め込み","被浏览器禁用":"ブラウザーが無効化","装好后不用主动提工具名——Agent 判断需要登录凭据时会自己调用 vial_request。":"インストール後はツール名を伝える必要はありません — Agent がログイン情報を必要と判断すると自分で {0} を呼び出します。","解决办法（任选其一）":"解决办法（いずれか一つ）","解决办法：把这个文件下载到本地，双击用 Chrome / Edge 打开；":"対処：このファイルをローカルにダウンロードし、ダブルクリックして Chrome / Edge で開きます；","解密后把凭据注入子进程环境变量并执行命令":"復号して認証情報を子プロセスの環境変数に注入し、コマンドを実行","解密失败":"復号に失敗","解密并返回明文（不推荐）":"復号して平文を返す（非推奨）","解密查看":"復号して確認","让 AI 索要密码，但密码不进对话":"AI にパスワードを請求させ、パスワードは会話に入れない","记住口令 7 天仅保存在本机浏览器。公共电脑或他人设备请勿勾选。":"パスフレーズを 7 日間記憶 {0}","设一个只有你知道的口令，生成链接发给对方。对方填写时用不到它。":"自分だけが知るパスフレーズを設定し、リンクを生成して相手に送ります。相手は入力時にそれを必要としません。","设置口令，复制链接发给对方":"パスフレーズを設定し、リンクをコピーして相手に送る","诊断信息（可直接复制发给技术支持）":"診断情報（コピーして技術サポートに送れます）","诚实边界":"正直な限界","该请求已过期，请向对方索取新的链接。":"このリクエストは期限切れです。相手に新しいリンクを請求してください。","该请求已过期，请向对方索取新的页面。":"このリクエストは期限切れです。相手に新しいページを請求してください。","说明":"説明","请不要在聊天里直接发送账号或密码。":"チャットでアカウントやパスワードを直接送らないでください。","请先粘贴回传链接或回传码。":"まず返送リンクまたは返送コードを貼り付けてください。","请先粘贴请求链接或请求码。":"まずリクエストリンクまたはリクエストコードを貼り付けてください。","请先载入请求。":"まずリクエストを読み込んでください。","请再次输入上方口令":"上のパスフレーズをもう一度入力してください","请勿把明文粘贴到聊天记录里。用完请提醒对方改密码。":"平文をチャット履歴に貼り付けないでください。使い終わったら相手にパスワード変更を促してください。","请填写用途，对方需要知道为什么索要密码。":"用途を入力してください。相手はなぜパスワードを請求されるのか知る必要があります。","请填写：":"入力してください：","请打开这个链接，填一下账号密码，填完把回传码复制发回给我：":"このリンクを開いてアカウントとパスワードを入力し、返送コードをコピーして私に送り返してください：","请把本页面文件和「请求码」一起发给对方，对方打开后粘贴请求码。":"このページファイルと「リクエストコード」を一緒に相手に送り、相手はページを開いてリクエストコードを貼り付けます。","请求信息（请核对）":"リクエスト情報（確認してください）","请求方":"依頼者","请求码 · 对方粘贴到「我来填写密码」里":"リクエストコード{0}","请求链接 / 请求码":"リクエストリンク / リクエストコード","请求链接 · 对方点开即可填写":"リクエストリンク{0}","请求链接与回传链接都只是密文，即使发在公开群聊中也不会泄露明文。":"リクエストリンクも返送リンクも暗号文に過ぎないため、公開グループチャットに投稿しても平文は漏れません。","请求链接内容不完整，请让对方重新生成一次。":"リクエストリンクの内容が不完全です。相手に生成し直してもらってください。","请求链接已损坏，请让对方重新生成一次。":"リクエストリンクが破損しています。相手に生成し直してもらってください。","请输入口令。":"パスフレーズを入力してください。","账号":"アカウント","贴进对话就进入模型上下文与会话历史，难以从日志中彻底抹除。":"会話に貼り付けるとモデルのコンテキストとセッション履歴に入り、ログから完全に消去するのは困難です。","载入":"読み込む","载入请求":"リクエストを読み込む","输入口令以解密":"パスフレーズを入力して復号","输入登录账号或邮箱":"ログインアカウントまたはメールアドレスを入力","这个页面做了什么":"このページ做了什么","这是「密钥模式」令牌（cl1），请用命令行解密：vial decrypt <令牌>":"これは「鍵モード」のトークン（cl1）です。コマンドラインで復号してください：vial decrypt <トークン>","这是你生成请求时自己设的口令。":"これはリクエスト生成時に自分で設定したパスフレーズです。","邮件会留存多年":"メールは長年残る","重启客户端后，让 Agent 跑一句：":"クライアント再起動後、Agent に次を実行させてください：","重启客户端或新开一个回合":"クライアントを再起動するか新しいターンを開始","链接可以公开":"{0}リンクは公開可能","链接能否公开":"リンクを公開できるか","销毁本机私钥":"端末の秘密鍵を破棄","销毁本机私钥，此后该请求的令牌将无法再解密。":"端末の秘密鍵を破棄します。以後このリクエストのトークンは復号できません。","随机生成":"ランダム生成","隐藏":"非表示","需双方同平台账号":"双方が同一プラットフォームのアカウント必要","需双方账号":"双方にアカウントが必要","需登录权限":"ログイン権限が必要","需要 Node ≥ 18（零依赖，无需 npm install）。两种方式：让 Agent 自己装，或手动配。":"Node ≥ 18 が必要です（依存関係ゼロ、npm install 不要）。方法は 2 つ：Agent にインストールさせるか、手動で設定します。","页面文件不完整（缺少加密核心），请向对方索取完整文件。":"ページファイルが不完全です（暗号化コアがありません）。相手に完全なファイルを請求してください。","页面脚本没有运行。":"ページのスクリプトが実行されていません。","页面脚本没有运行。如果这条提示一直显示，说明当前预览环境禁用了页面脚本。 请把本文件下载到本地后双击用 Chrome / Edge 打开，或用浏览器访问 http://127.0.0.1 / https:// 地址。":"{0}この表示が消えない場合、プレビュー環境がページスクリプトを無効にしています。このファイルをローカルにダウンロードして{1}か、{2} または {3} でアクセスしてください。","验证装好了":"インストールの確認","（已过期）":"（期限切れ）","（当前是本地文件打开，无法生成可点击链接——请复制下方请求码发给对方）":"（ローカルファイルとして開いているためクリック可能なリンクを生成できません — 下のリクエストコードをコピーして相手に送ってください）","（无）":"（なし）","（未填写）":"（未入力）","（约":"（約 ","，且被嵌入在预览面板/iframe 内":"、かつプレビューパネル / iframe に埋め込まれています","当前环境无法使用浏览器的加密能力（Web Crypto），所以无法加密或解密。":"この環境ではブラウザーの暗号化機能（Web Crypto）が使えないため、暗号化も復号もできません。","http://127.0.0.1:端口/vial.html":"http://127.0.0.1:ポート/vial.html","返回明文":"平文を返すか","、":"、","语言":"言語","非法的 base64url 字符":"不正な base64url 文字です","WebCrypto 不可用：请用 Chrome/Edge/Firefox 的 file:// 或 https 打开本页面（http 明文页面不支持）":"WebCrypto が利用できません：Chrome/Edge/Firefox で file:// または https からこのページを開いてください（http の平文ページでは使えません）","令牌格式不正确（应为 cl1.<rid>.<exp>.<fp>.<eph>.<iv>.<ct>）":"トークンの形式が不正です（cl1.<rid>.<exp>.<fp>.<eph>.<iv>.<ct> である必要があります）","令牌指纹不匹配，可能来自被篡改的页面":"トークンの指紋が一致しません。改ざんされたページの可能性があります","令牌过期时间与请求不一致，可能被重放":"トークンの有効期限がリクエストと一致しません。リプレイの可能性があります","浏览器未导出私钥标量，无法使用口令模式":"ブラウザーが秘密鍵スカラーをエクスポートしなかったため、パスフレーズモードを使えません","令牌格式不正确（应为 cl2.<rid>.<exp>.<iter>.<salt>.<wiv>.<wd>.<pub>.<eph>.<iv>.<ct>）":"トークンの形式が不正です（cl2.<rid>.<exp>.<iter>.<salt>.<wiv>.<wd>.<pub>.<eph>.<iv>.<ct> である必要があります）","令牌的 KDF 参数异常":"トークンの KDF パラメータが異常です","口令不正确，无法解开私钥":"パスフレーズが違います。秘密鍵を復元できません","私钥数据异常":"秘密鍵のデータが異常です","口令正确但内容解密失败，令牌可能被截断或改动":"パスフレーズは正しいですが内容の復号に失敗しました。トークンが途切れているか改ざんされた可能性があります","请求码已损坏，请让索取者重新复制一次":"リクエストコードが破損しています。依頼者にもう一度コピーしてもらってください","请求码内容不完整":"リクエストコードの内容が不完全です","需包含数字、大写字母、小写字母、特殊字符中的至少 2 类":"数字・大文字・小文字・記号のうち 2 種類以上を含めてください","很强":"非常に強い","强":"強い","中":"中","弱":"弱い","未识别到令牌，应形如 cl1.… 或 cl2.…（可直接粘贴整条链接或整段聊天文本）":"トークンを認識できません。cl1.… または cl2.… の形式である必要があります（リンク全体やチャット本文をそのまま貼り付けて構いません）","未识别到请求码，应形如 clr1.…（可直接粘贴整条链接或整段聊天文本）":"リクエストコードを認識できません。clr1.… の形式である必要があります（リンク全体やチャット本文をそのまま貼り付けて構いません）","(空)":"(空)","已复制":"コピーしました","已选中，请按 Ctrl/⌘+C":"選択しました — Ctrl/⌘+C を押してください"},
  };
  window.VialI18n.init({ dicts: dicts });
})();