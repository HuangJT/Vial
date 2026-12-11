<div align="center">

<img src="brand/logo-mark.svg" alt="Vial" width="96" height="96">

# Vial 瓶中信

**把密码装进瓶里，不留在聊天里。**

[![CI](https://github.com/HuangJT/Vial/actions/workflows/ci.yml/badge.svg)](https://github.com/HuangJT/Vial/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-amber.svg)](LICENSE)
[![Node ≥ 18](https://img.shields.io/badge/node-%E2%89%A518-1B1F3B.svg)](package.json)
[![Zero Dependencies](https://img.shields.io/badge/dependencies-0-0F7B45.svg)](package.json)

[English](README.en.md) · [日本語](README.ja.md) · **简体中文**

[**在线体验 →**](https://huangjt.github.io/Vial/app.html) · [官网](https://huangjt.github.io/Vial/) · [AI 接入](https://huangjt.github.io/Vial/mcp.html)

</div>

---

Vial 解决一个具体问题：**技术支持在群里向客户要账号密码、AI 客户端需要用户登录凭据时，明文会永久留在聊天记录、搜索索引、备份和模型上下文里。**

它让索取方发一个链接，对方在浏览器里填写、回传一串密文。全程**无服务端、无账号、无网络请求**——加密在页面本地完成，聊天记录里只有密文。

```
索取方                          填写方
  │  发出请求链接（只含公钥）  ──▶  │
  │                              │ 浏览器本地加密，明文不出本机
  │  ◀──  回传 cl1.… / cl2.… 密文 │
  │  本机解密，明文只进子进程环境变量
```

## 两种模式

| 模式 | 令牌 | 秘密持有者 | 适合 |
|---|---|---|---|
| **口令模式** | `cl2.…` | 索取者自设口令（仅他本人知道） | 技术支持向客户索要；人对人 |
| **密钥模式** | `cl1.…` | 请求方本机私钥 | AI 客户端（Claude Code / Cursor / Codex / WorkBuddy） |

口令模式的核心设计：**填写方不需要知道口令**。页面为每次请求生成一对 ECDH P-256 密钥，私钥用口令加密（PBKDF2-HMAC-SHA256 60 万轮 + AES-256-GCM）后随链接发出；填写方只用公钥加密；索取方输入口令解开私钥再解密。因此请求链接与回传链接都可以公开留在聊天记录里。

## 快速开始

### 方式一：直接用在线版

打开 [huangjt.github.io/Vial/app.html](https://huangjt.github.io/Vial/app.html)，无需安装任何东西。

### 方式二：让 AI 客户端自己装

复制 [AI 接入页](https://huangjt.github.io/Vial/mcp.html) 里的提示词发给 Agent，它会自己下载、解压、写好配置。

### 方式三：手动装 MCP

```bash
# 下载并解压运行时
curl -LO https://huangjt.github.io/Vial/vial-mcp.zip
unzip vial-mcp.zip -d ~/vial-mcp
```

写入 MCP 配置（路径替换成实际位置）：

```json
{
  "mcpServers": {
    "vial": {
      "command": "node",
      "args": ["/path/to/vial-mcp/mcp/vial-mcp-server.mjs"],
      "env": { "VIAL_PAGE_URL": "https://huangjt.github.io/Vial/app.html" }
    }
  }
}
```

装完**重启客户端或新开一个回合**，工具清单才会刷新。

### 方式四：CLI

```bash
git clone https://github.com/HuangJT/Vial.git && cd Vial

node bin/vial.mjs new --label "排查订单同步异常" --requester "张工" --ttl 60
node bin/vial.mjs decrypt "<令牌>"            # 默认打码
node bin/vial.mjs exec "<令牌>" -- <命令>     # 明文只进子进程环境变量
node bin/vial.mjs forget <请求ID>             # 销毁私钥
```

零依赖，无需 `npm install`。需要 Node ≥ 18。

## MCP 工具

| 工具 | 作用 | 返回明文 |
|---|---|---|
| `vial_request` | 生成凭据请求（只含公钥的页面 + 本机私钥） | 否 |
| `vial_status` | 列出本机请求与状态 | 否 |
| `vial_use` | 解密后把凭据注入子进程环境变量并执行命令 | 否 |
| `vial_reveal` | 解密并返回明文（不推荐） | 是 |
| `vial_forget` | 销毁本机私钥 | 否 |

Agent 判断需要登录凭据时会自主调用 `vial_request`，无需用户点名工具。

## 安全边界

如实说明做不到的事，比宣称完美更可信。

**口令模式可被离线爆破。** 链接可公开，口令是唯一防线。硬性规则为 ≥8 位且至少命中数字 / 大写 / 小写 / 特殊中的 2 类，配合 PBKDF2 60 万轮。

| 口令 | 熵 | 8×RTX 4090 期望破解时间 |
|---|---|---|
| 8 位两类随机 | ~41 bit | 约 0.5 年 |
| 8 位四类随机 | ~48 bit | 约 26 年 |
| **16 位四类随机（页面默认生成）** | **~96 bit** | **约 9×10¹⁵ 年** |

8 位是**下限不是推荐值**。高价值凭据请用「随机生成」或密钥模式。

**口令模式没有阅后即焚，也无法作废。** 无服务端即无状态。作废只能靠对方改密码。口令丢失不可找回，只能重新生成请求。

**保护的是通道与留存**，不解决：对方设备被控、钓鱼页面替换公钥、请求方本机被攻破。仍应优先索要临时 / 只读账号，用完改密。

**「记住口令 7 天」会把口令明文存在本机 localStorage。** 只在自己的设备勾选；公共电脑请勿勾选。

### 密码学规格

| 环节 | 选择 |
|---|---|
| 密钥交换 | ECDH P-256（WebCrypto 原生支持） |
| 密钥派生 | ECDH → HKDF-SHA256 |
| 对称加密 | AES-256-GCM，12 字节随机 IV |
| 口令包裹 | PBKDF2-HMAC-SHA256 600,000 轮 |
| AAD 绑定 | 请求 ID + 公钥指纹（v1 另含过期时间） |

页面是单文件自包含，零外链资源，CSP 为 `default-src 'none'; connect-src 'none'`——即使托管到不可信空间也无法向外发数据。

## 浏览器要求

Web Crypto 只在**安全上下文**可用：`file://`（双击）、`https://`、`http://127.0.0.1`。

IDE / AI 客户端的内置预览面板通常不是安全上下文，页面会显示自诊断卡片并提示正确打开方式。`http://<局域网IP>` 不是安全上下文，不要用它。

## 仓库结构

```
vial/
├── brand/          品牌规范（命名、slogan、色彩、Logo 几何约束）
├── docs/           产品需求说明书（PRD）
├── site/           官网 + 功能页 + MCP 安装说明（GitHub Pages 部署源）
├── src/core/       浏览器与 Node 共用的密码学核心
├── src/app/        功能页模板与逻辑
├── src/i18n/       多语言运行时与词典（中文为原文，en / ja 各一份）
├── bin/            CLI 入口
├── mcp/            MCP server
├── skill/          Agent Skill 形态
├── scripts/        构建脚本
└── tests/          自动化测试
```

## 开发

```bash
node scripts/build.mjs     # 构建 site/app.html、site/assets/i18n.js 与 site/vial-mcp.zip
node tests/run.mjs         # 全部测试（e2e / site / i18n-e2e 需要 ego-browser）
node tests/run.mjs crypto  # 密码学单元测试（零依赖）
node tests/run.mjs i18n    # i18n 静态校验（零依赖）
node tests/run.mjs cli     # CLI 与 MCP 测试（零依赖）
```

`site/` 下的 `app.html`、`assets/i18n.js` 与 `vial-mcp.zip` 是构建产物并已入库。改了 `src/` 需重新构建后一并提交，CI 会校验产物与源码一致。

## 贡献

欢迎 PR。提交前请确认：

1. `node tests/run.mjs crypto`、`node tests/run.mjs i18n` 与 `node tests/run.mjs cli` 通过（这三个零依赖，CI 会跑）
2. 改了 `src/` 或 `site/` 源码时执行 `node scripts/build.mjs`，把产物一并提交
3. 改了界面文案时，`src/i18n/en.json` 与 `src/i18n/ja.json` 要同步补上对应条目（`node tests/run.mjs i18n` 会指出漏了哪条）
4. 涉及密码学时，在 PR 描述里说明威胁模型变化
5. 不要提交任何真实凭据、密钥或本机绝对路径

```bash
git checkout -b feat/your-change
# ... 改动 ...
node tests/run.mjs crypto && node tests/run.mjs i18n && node tests/run.mjs cli
git commit -m "feat: 你的改动"
git push origin feat/your-change
```

发现安全漏洞请**不要**开公开 issue，见 [SECURITY.md](SECURITY.md)。

## Star

如果 Vial 帮到了你，欢迎点个 ⭐ —— 这能让更多需要的人找到它。

## 路线图

- [x] 口令模式与密钥模式双通道
- [x] MCP Server（5 个工具）
- [x] Agent Skill 形态
- [x] GitHub Pages 在线版
- [ ] 功能页多语言（当前仅中文）
- [ ] 移动端独立 App
- [ ] 浏览器扩展（从密码管理器直接填入）

## License

[MIT](LICENSE) © 2026 Vial contributors
