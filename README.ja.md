<div align="center">

<img src="brand/logo-mark.svg" alt="Vial" width="96" height="96">

# Vial（瓶中信）

**パスワードは瓶の中。チャットには残さない。**

[![CI](https://github.com/HuangJT/Vial/actions/workflows/ci.yml/badge.svg)](https://github.com/HuangJT/Vial/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-amber.svg)](LICENSE)
[![Node ≥ 18](https://img.shields.io/badge/node-%E2%89%A518-1B1F3B.svg)](package.json)
[![Zero Dependencies](https://img.shields.io/badge/dependencies-0-0F7B45.svg)](package.json)

[English](README.en.md) · [简体中文](README.md) · **日本語**

[**オンラインで試す →**](https://huangjt.github.io/Vial/app.html) · [公式サイト](https://huangjt.github.io/Vial/) · [AI 連携](https://huangjt.github.io/Vial/mcp.html)

</div>

---

Vial が解決するのは一つの具体的な問題です。**サポートがグループチャットで顧客に認証情報を求める時や、AI クライアントがユーザーのログイン情報を必要とする時、平文がチャット履歴・検索インデックス・バックアップ・モデルのコンテキストに永久に残ります。**

依頼者はリンクを一つ送るだけ。相手はブラウザで入力し、暗号文を返します。**サーバーなし、アカウントなし、ネットワーク通信なし** — 暗号化はページ内でローカルに完結し、チャット履歴には暗号文しか残りません。

```
依頼者                            入力者
  │  リクエストリンクを送信（公開鍵のみ）  ──▶  │
  │                                          │ ブラウザ内でローカル暗号化、平文は端末外に出ない
  │  ◀──  cl1.… / cl2.… 暗号文を返送  │
  │  ローカルで復号、平文は子プロセスの環境変数のみへ
```

## 2 つのモード

| モード | トークン | 秘密を保持する者 | 用途 |
|---|---|---|---|
| **パスフレーズ** | `cl2.…` | 依頼者自身のパスフレーズ（本人しか知らない） | サポートが顧客に求める場合。人と人 |
| **鍵** | `cl1.…` | 依頼者のローカル秘密鍵 | AI クライアント（Claude Code / Cursor / Codex / WorkBuddy） |

パスフレーズモードの核心：**入力者はパスフレーズを知る必要がありません。** ページはリクエストごとに ECDH P-256 の鍵ペアを生成し、秘密鍵をパスフレーズで暗号化（PBKDF2-HMAC-SHA256 60 万回 + AES-256-GCM）してリンクに添付します。入力者は公開鍵のみで暗号化、依頼者はパスフレーズで秘密鍵を復元して復号します。そのためリクエストリンクも返送リンクも、チャット履歴に公開のまま残せます。

## クイックスタート

### 方法 1：ホスト版をそのまま使う

[huangjt.github.io/Vial/app.html](https://huangjt.github.io/Vial/app.html) を開くだけ。インストール不要。

### 方法 2：AI クライアントに自分でインストールさせる

[AI 連携ページ](https://huangjt.github.io/Vial/mcp.html) のプロンプトをコピーして Agent に送ると、ダウンロード・展開・設定書き込みまで自動で行います。

### 方法 3：MCP サーバーを手動インストール

```bash
curl -LO https://huangjt.github.io/Vial/vial-mcp.zip
unzip vial-mcp.zip -d ~/vial-mcp
```

MCP 設定を書き込む（パスは実際のパスに置き換え）：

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

インストール後は**クライアントを再起動するか新しいターンを開始**してください。ツール一覧はターンごとに生成されます。

### 方法 4：CLI

```bash
git clone https://github.com/HuangJT/Vial.git && cd Vial

node bin/vial.mjs new --label "注文同期の不具合調査" --requester "Tanaka" --ttl 60
node bin/vial.mjs decrypt "<トークン>"            # デフォルトはマスク表示
node bin/vial.mjs exec "<トークン>" -- <コマンド>  # 平文は子プロセスの環境変数のみ
node bin/vial.mjs forget <リクエストID>            # 秘密鍵を破棄
```

依存関係ゼロ、`npm install` 不要。Node ≥ 18 が必要です。

## MCP ツール

| ツール | 用途 | 平文を返すか |
|---|---|---|
| `vial_request` | 認証情報リクエストを生成（公開鍵のみのページ + ローカル秘密鍵） | いいえ |
| `vial_status` | ローカルのリクエストと状態を一覧表示 | いいえ |
| `vial_use` | 復号して認証情報を子プロセスの環境変数に注入し、コマンドを実行 | いいえ |
| `vial_reveal` | 復号して平文を返す（非推奨） | はい |
| `vial_forget` | ローカル秘密鍵を破棄 | いいえ |

Agent はログイン情報が必要と判断すると自分で `vial_request` を呼び出します。ユーザーがツール名を指定する必要はありません。

## セキュリティ上の限界

できないことを正直に書く方が、完璧を主張するより信頼できます。

**パスフレーズモードはオフラインで総当たり攻撃が可能です。** リンクは公開されるため、パスフレーズが唯一の防御です。必須ルールは 8 文字以上で、数字 / 大文字 / 小文字 / 記号のうち 2 種類以上を含むこと。PBKDF2 60 万回と併用します。

| パスフレーズ | エントロピー | 8×RTX 4090 での期待解読時間 |
|---|---|---|
| 8 文字・2 種類 | ~41 bit | 約 0.5 年 |
| 8 文字・4 種類 | ~48 bit | 約 26 年 |
| **16 文字・4 種類（ページのデフォルト生成）** | **~96 bit** | **約 9×10¹⁵ 年** |

8 文字は**下限であって推奨値ではありません**。重要な認証情報には「ランダム生成」または鍵モードを使ってください。

**パスフレーズモードには閲覧後破棄も無効化もありません。** サーバーがないということは状態がないということです。無効化の唯一の手段は相手にパスワードを変更してもらうこと。パスフレーズを失うと復元できず、リクエストを作り直すしかありません。

**保護するのは通信経路と保存先**であって、相手の端末侵害・公開鍵をすり替えるフィッシング・依頼者端末の侵害は防げません。期限付き / 読み取り専用アカウントを優先し、使用後は変更を促してください。

**「パスフレーズを 7 日間記憶」は localStorage に平文保存します。** 自分の端末でのみチェックしてください。

### 暗号仕様

| 段階 | 選択 |
|---|---|
| 鍵交換 | ECDH P-256（WebCrypto ネイティブ） |
| 鍵導出 | ECDH → HKDF-SHA256 |
| 対称暗号 | AES-256-GCM、12 バイトのランダム IV |
| パスフレーズ包装 | PBKDF2-HMAC-SHA256 600,000 回 |
| AAD バインド | リクエスト ID + 公開鍵フィンガープリント（v1 は有効期限も） |

ページは単一ファイルの自己完結型で外部リソースゼロ、CSP は `default-src 'none'; connect-src 'none'` — 信頼できない静的ホストに置いても、データを送信できません。

## ブラウザ要件

Web Crypto は**セキュアコンテキスト**でのみ利用可能です：`file://`（ダブルクリック）、`https://`、`http://127.0.0.1`。

IDE や AI クライアントの内蔵プレビューパネルは通常セキュアコンテキストではないため、ページが自己診断カードを表示して正しい開き方を案内します。`http://<LAN-IP>` はセキュアコンテキストではないため使用しないでください。

## リポジトリ構成

```
vial/
├── brand/          ブランド規定（命名・スローガン・カラー・ロゴ幾何制約）
├── docs/           要件定義書（PRD）
├── site/           公式サイト + 機能ページ + MCP 導入手順（GitHub Pages のデプロイ元）
├── src/core/       ブラウザと Node で共有する暗号コア
├── src/app/        機能ページのテンプレートとロジック
├── src/i18n/       多言語ランタイムと辞書（中国語が原文、en / ja は別ファイル）
├── bin/            CLI エントリ
├── mcp/            MCP サーバー
├── skill/          Agent Skill 形式
├── scripts/        ビルドスクリプト
└── tests/          自動テスト
```

## 開発

```bash
node scripts/build.mjs     # site/app.html・site/assets/i18n.js・site/vial-mcp.zip をビルド
node tests/run.mjs         # 全テスト（e2e / site / i18n-e2e は ego-browser が必要）
node tests/run.mjs crypto  # 暗号ユニットテスト（依存なし）
node tests/run.mjs i18n    # i18n 静的チェック（依存なし）
node tests/run.mjs cli     # CLI と MCP のテスト（依存なし）
```

`site/app.html`・`site/assets/i18n.js`・`site/vial-mcp.zip` はビルド成果物でリポジトリにコミット済みです。`src/` を変更したら再ビルドして成果物もコミットしてください。CI が成果物とソースの整合性を検証します。

## コントリビューション

PR を歓迎します。提出前に確認してください：

1. `node tests/run.mjs crypto`・`node tests/run.mjs i18n`・`node tests/run.mjs cli` が通る（いずれも依存なしで CI で実行されます）
2. `src/` や `site/` のソースを変更した場合、`node scripts/build.mjs` を実行して成果物もコミット
3. UI 文言を変更した場合、`src/i18n/en.json` と `src/i18n/ja.json` に対応する項目を追加（`node tests/run.mjs i18n` が不足項目を指摘します）
4. 暗号に関わる変更は、PR に脅威モデルの変化を記載
5. 実際の認証情報・鍵・ローカルの絶対パスをコミットしない

```bash
git checkout -b feat/your-change
# ... 変更 ...
node tests/run.mjs crypto && node tests/run.mjs i18n && node tests/run.mjs cli
git commit -m "feat: your change"
git push origin feat/your-change
```

脆弱性を発見した場合は**公開 issue を開かないで**ください。[SECURITY.md](SECURITY.md) を参照。

## Star

Vial が役立ったなら ⭐ をいただけると、必要な人に届きやすくなります。

## ロードマップ

- [x] パスフレーズモードと鍵モードの 2 系統
- [x] MCP サーバー（5 ツール）
- [x] Agent Skill 形式
- [x] GitHub Pages でのホスト版
- [ ] 機能ページの多言語化（現在は中国語のみ）
- [ ] モバイル単体アプリ
- [ ] ブラウザ拡張（パスワードマネージャーから直接入力）

## License

[MIT](LICENSE) © 2026 Vial contributors
