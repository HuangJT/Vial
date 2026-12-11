<div align="center">

<img src="brand/logo-mark.svg" alt="Vial" width="96" height="96">

# Vial

**A password in a vial, not in your chat.**

[![CI](https://github.com/HuangJT/Vial/actions/workflows/ci.yml/badge.svg)](https://github.com/HuangJT/Vial/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-amber.svg)](LICENSE)
[![Node ≥ 18](https://img.shields.io/badge/node-%E2%89%A518-1B1F3B.svg)](package.json)
[![Zero Dependencies](https://img.shields.io/badge/dependencies-0-0F7B45.svg)](package.json)

**English** · [简体中文](README.md) · [日本語](README.ja.md)

[**Try it online →**](https://huangjt.github.io/Vial/app.html) · [Website](https://huangjt.github.io/Vial/) · [AI integration](https://huangjt.github.io/Vial/mcp.html)

</div>

---

Vial solves one specific problem: **when support asks a customer for credentials in a group chat, or an AI client needs a user's login, the plaintext stays forever in chat history, search indexes, backups, and model context.**

It lets the requester send a link. The other party fills it in the browser and returns a ciphertext token. **No server, no accounts, no network requests** — encryption happens locally in the page, and only ciphertext ever touches the chat.

```
Requester                        Filler
  │  sends request link (public key only)  ──▶  │
  │                                           │ encrypts locally, plaintext never leaves
  │  ◀──  returns cl1.… / cl2.… ciphertext  │
  │  decrypts locally, plaintext only enters subprocess env
```

## Two modes

| Mode | Token | Who holds the secret | Use case |
|---|---|---|---|
| **Passphrase** | `cl2.…` | Requester's own passphrase (only they know it) | Support asking a customer; human to human |
| **Key** | `cl1.…` | Requester's local private key | AI clients (Claude Code / Cursor / Codex / WorkBuddy) |

The passphrase mode's core design: **the filler never needs the passphrase.** The page generates an ECDH P-256 keypair per request; the private key is encrypted with the passphrase (PBKDF2-HMAC-SHA256, 600k rounds + AES-256-GCM) and shipped with the link. The filler encrypts with the public key only; the requester enters the passphrase to unwrap the private key and decrypt. Both links can therefore stay public in chat history.

## Quick start

### Option 1: use the hosted version

Open [huangjt.github.io/Vial/app.html](https://huangjt.github.io/Vial/app.html). Nothing to install.

### Option 2: let your AI client install it

Copy the prompt from the [AI integration page](https://huangjt.github.io/Vial/mcp.html) and send it to your agent. It downloads, extracts, and writes the config itself.

### Option 3: install the MCP server manually

```bash
curl -LO https://huangjt.github.io/Vial/vial-mcp.zip
unzip vial-mcp.zip -d ~/vial-mcp
```

Write the MCP config (replace the path):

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

**Restart the client or start a new turn** after installing — the tool list is generated per turn.

### Option 4: CLI

```bash
git clone https://github.com/HuangJT/Vial.git && cd Vial

node bin/vial.mjs new --label "Investigate order sync issue" --requester "Alice" --ttl 60
node bin/vial.mjs decrypt "<token>"            # masked by default
node bin/vial.mjs exec "<token>" -- <command>  # plaintext only enters subprocess env
node bin/vial.mjs forget <request-id>          # destroy the private key
```

Zero dependencies, no `npm install`. Requires Node ≥ 18.

## MCP tools

| Tool | Purpose | Returns plaintext |
|---|---|---|
| `vial_request` | Create a credential request (public-key-only page + local private key) | No |
| `vial_status` | List local requests and their state | No |
| `vial_use` | Decrypt and inject credentials into a subprocess env, then run a command | No |
| `vial_reveal` | Decrypt and return plaintext (not recommended) | Yes |
| `vial_forget` | Destroy the local private key | No |

The agent calls `vial_request` on its own when it decides it needs credentials — the user never has to name the tool.

## Security boundaries

Stating what the tool cannot do is more trustworthy than claiming perfection.

**The passphrase mode is brute-forceable offline.** Links are public, so the passphrase is the only defense. The hard rule is ≥8 characters hitting at least 2 of digits / uppercase / lowercase / symbols, with 600k PBKDF2 rounds.

| Passphrase | Entropy | Expected crack time on 8×RTX 4090 |
|---|---|---|
| 8 chars, 2 classes | ~41 bit | ~0.5 years |
| 8 chars, 4 classes | ~48 bit | ~26 years |
| **16 chars, 4 classes (page default)** | **~96 bit** | **~9×10¹⁵ years** |

8 characters is a **floor, not a recommendation**. For high-value credentials use "Random generate" or the key mode.

**No burn-after-reading, no revocation in passphrase mode.** No server means no state. The only way to invalidate is for the other party to change their password. A lost passphrase cannot be recovered — you must create a new request.

**What it protects is the channel and retention**, not: a compromised device on either side, a phishing page substituting the public key, or the requester's machine being breached. Still prefer temporary / read-only accounts and rotate after use.

**"Remember passphrase for 7 days" stores it in plaintext in localStorage.** Only tick it on your own device.

### Cryptographic spec

| Stage | Choice |
|---|---|
| Key exchange | ECDH P-256 (native WebCrypto) |
| Key derivation | ECDH → HKDF-SHA256 |
| Symmetric encryption | AES-256-GCM, 12-byte random IV |
| Passphrase wrapping | PBKDF2-HMAC-SHA256, 600,000 rounds |
| AAD binding | Request ID + public key fingerprint (v1 also binds expiry) |

The page is a single self-contained file with zero external resources and CSP `default-src 'none'; connect-src 'none'` — even hosted on an untrusted static host, it cannot send data anywhere.

## Browser requirements

Web Crypto is only available in a **secure context**: `file://` (double-click), `https://`, or `http://127.0.0.1`.

The built-in preview panels of IDEs and AI clients are usually not secure contexts; the page shows a self-diagnostic card with the correct way to open it. `http://<LAN-IP>` is not a secure context — do not use it.

## Repository layout

```
vial/
├── brand/          Brand guidelines (naming, slogan, colors, logo geometry)
├── docs/           Product requirements (PRD)
├── site/           Website + app page + MCP setup docs (GitHub Pages source)
├── src/core/       Crypto core shared by browser and Node
├── src/app/        App page template and logic
├── src/i18n/       i18n runtime and dictionaries (Chinese is the source text; en / ja are separate files)
├── bin/            CLI entry
├── mcp/            MCP server
├── skill/          Agent Skill form
├── scripts/        Build scripts
└── tests/          Automated tests
```

## Development

```bash
node scripts/build.mjs     # build site/app.html, site/assets/i18n.js and site/vial-mcp.zip
node tests/run.mjs         # all tests (e2e / site / i18n-e2e need ego-browser)
node tests/run.mjs crypto  # crypto unit tests (zero deps)
node tests/run.mjs i18n    # i18n static checks (zero deps)
node tests/run.mjs cli     # CLI and MCP tests (zero deps)
```

`site/app.html`, `site/assets/i18n.js` and `site/vial-mcp.zip` are build artifacts committed to the repo. If you change `src/`, rebuild and commit the artifacts too — CI verifies they match the source.

## Contributing

PRs welcome. Before submitting:

1. `node tests/run.mjs crypto`, `node tests/run.mjs i18n` and `node tests/run.mjs cli` pass (all three are dependency-free and run in CI)
2. If you changed `src/` or `site/` sources, run `node scripts/build.mjs` and commit the artifacts
3. If you changed any UI text, add the matching entries to `src/i18n/en.json` and `src/i18n/ja.json` (`node tests/run.mjs i18n` tells you which ones are missing)
4. For cryptographic changes, describe the threat-model impact in the PR
5. Never commit real credentials, keys, or local absolute paths

```bash
git checkout -b feat/your-change
# ... make changes ...
node tests/run.mjs crypto && node tests/run.mjs i18n && node tests/run.mjs cli
git commit -m "feat: your change"
git push origin feat/your-change
```

For security vulnerabilities, please **do not** open a public issue — see [SECURITY.md](SECURITY.md).

## Star

If Vial helped you, a ⭐ helps more people find it.

## Roadmap

- [x] Passphrase and key modes
- [x] MCP server (5 tools)
- [x] Agent Skill form
- [x] Hosted version on GitHub Pages
- [ ] App page localization (Chinese only today)
- [ ] Standalone mobile app
- [ ] Browser extension (fill directly from a password manager)

## License

[MIT](LICENSE) © 2026 Vial contributors
