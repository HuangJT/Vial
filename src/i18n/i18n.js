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
