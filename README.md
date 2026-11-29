# 🛡️ Gemini Zero-Trust Bridge

A **zero-trust, zero-dependency** bridge that connects **Gemini Web Chat** (`gemini.google.com`) to your local workspace—giving you an Antigravity/Claude-Code-style local coding workflow using your existing Gemini web session, without API keys, third-party proxies, or unverified background execution.

---

## ✨ Key Features

- **Zero External Dependencies:** Pure Node.js (`node:*` built-ins) server and vanilla Manifest V3 Chrome Extension—no `npm install` required.
- **6-Layer Zero-Trust Security Architecture:**
  - **RAM-Only Ephemeral Credentials:** 256-bit CSPRNG session tokens generated per run and stored exclusively in `chrome.storage.session` (wiped automatically when the browser closes).
  - **Strict Origin & Host Binding:** Binds strictly to `127.0.0.1`, validates `Host` and `chrome-extension://<ID>` origins, and verifies tokens via `crypto.timingSafeEqual`.
  - **Isolated UI & Trusted Clicks:** Floating approval widget runs inside a **Closed Shadow DOM** and enforces `event.isTrusted === true` to prevent page scripts from spoofing approvals.
  - **Workspace & Symlink Jail:** Every file operation resolves `fs.realpathSync`, blocking `../` path traversal, outbound symlinks, and sensitive files (`.env*`, `.git/`, `.pem`, `.key`, `id_rsa`, credentials).
  - **No-Shell Execution & Command Allowlists:** Uses `spawnSync` with `shell: false`, live-switchable CLI profiles (`strict`, `web`, `mobile`, `go`, `python`), and optional Docker isolation (`--network=none`).
  - **Git Guardrails:** `git push` and raw OS `rm` are permanently blocked at the server level; `git commit` and `git rm` require explicit visual checkbox confirmation in the widget.
- **Built-In Workflow Ergonomics:**
  - **Live Session Settings:** Switch CLI profiles and toggle Git write permissions on the fly from the extension popup without restarting the server.
  - **Pending & Audit Log Tabs:** Color-coded status cards (`Pending`, `Ready to Send`, `Done`, `Rejected`, `Error`) with collapsible execution history and anti-rescan persistence across page refreshes.
  - **Cross-Account / Cross-Tab Handoff:** One-click **Handoff** button packages recent chat context, tool history, and `.ai-handoff.md` instructions so you can seamlessly switch accounts when hitting rate limits.
  - **Anti-Hang Output Guard:** Smart line pagination for `read_file`, head/tail truncation for long CLI outputs, atomic paste insertion, and `.txt` export for large payloads.

---

## 🏗️ Architecture

```text
┌─────────────────────────┐      ┌──────────────────────────────┐      ┌─────────────────────────────┐
│   gemini.google.com     │      │  Chrome Extension (MV3)      │      │  Local Node.js Server       │
│  (Untrusted Web Page)   │      │                              │      │  (127.0.0.1:43110)          │
│                         │      │  ┌────────────────────────┐  │      │                             │
│  Emits JSON tool block ─┼─────►│  │ content.js             │  │      │  • Host & Origin Check      │
│                         │      │  │ (Closed Shadow DOM +   │  │      │  • timingSafeEqual Token    │
│  Receives [TOOL_RESULT]◄┼──────┼──┤  Human Approval UI)    │  │      │  • Workspace & Symlink Jail │
└─────────────────────────┘      │  └───────────┬────────────┘  │      │  • Allowlist CLI / Docker   │
                                 │              │ (No Token)    │      └──────────────▲──────────────┘
                                 │              ▼               │                     │
                                 │  ┌────────────────────────┐  │   Bearer Token      │
                                 │  │ background.js + popup  ├──┼─────────────────────┘
                                 │  │ (RAM Session Storage)  │  │   (POST /health, /config, /execute)
                                 │  └────────────────────────┘  │
                                 └──────────────────────────────┘
