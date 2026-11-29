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
```

---

## 🚀 Quick Start

### Prerequisites
- **Node.js** v18+ (v20/v22/v24 recommended)
- **Google Chrome** or any Chromium-based browser (Brave, Edge, Arc)
- *(Optional)* **Docker** if you want sandboxed CLI execution via `--docker`

### 1. Load the Chrome Extension
1. Open `chrome://extensions/` in your browser.
2. Enable **Developer mode** (top right).
3. Click **Load unpacked** and select the `extension/` directory from this repository.
4. Click the **Gemini Zero-Trust Bridge** icon in your toolbar and copy your **Extension ID**.

### 2. Start the Local Bridge Server
Run the server pointing to the target project directory you want Gemini to work on:

```bash
node server/server.mjs \
  --workspace "/path/to/your/target-project" \
  --ext-id "<YOUR_EXTENSION_ID>"
```

> **Multiple Chrome Profiles:** Pass comma-separated Extension IDs: `--ext-id "<ID_PROFILE_A>,<ID_PROFILE_B>"`

> **Optional Docker Sandbox:** Run all allowlisted CLI commands inside an isolated container with no internet access:
> ```bash
> node server/server.mjs \
>   --workspace "/path/to/your/target-project" \
>   --ext-id "<YOUR_EXTENSION_ID>" \
>   --docker node:22-alpine
> ```

Keep the terminal open—it will print a randomized **Session Token** for the current session.

### 3. Pair & Start Coding
1. Copy the **Session Token** from your terminal.
2. Open the **Gemini Zero-Trust Bridge** popup in Chrome, paste the token, and click **Connect**.
3. *(Optional)* Under **Live Session Settings**, select a CLI profile (`Strict`, `Web`, `Mobile`, `Go`, `Python`) or enable `git add / commit / rm`.
4. Open [gemini.google.com](https://gemini.google.com), click **Prompt** on the floating **🛡️ ZT Bridge** widget, paste it into the chat, and send.

---

## 🛠️ Available Tools

| Tool | Description | Approval Level |
| :--- | :--- | :--- |
| `list_files` | Lists files and directories within the workspace (depth 1–4) | Read-Only |
| `read_file` | Reads line-numbered file slices (default 250 lines per call) | Read-Only |
| `search_text` | Case-insensitive text search across non-binary workspace files | Read-Only |
| `patch_file` | Replaces an exact unique text block in an existing file | Write |
| `write_file` | Creates or overwrites a file inside the workspace (max 1 MB) | Write |
| `run_command` | Executes allowlisted commands (`shell: false`) with extra confirmation for `git commit` / `git rm` | Exec |

---

## 🔄 Cross-Account / Session Handoff

When hitting Gemini chat limits or switching accounts:
1. Click **Handoff** in the top-right corner of the **🛡️ ZT Bridge** widget.
2. Open a new Gemini tab (or another paired Chrome profile).
3. Paste (`Ctrl+V` / `Cmd+V`) and send—the new session automatically receives the protocol rules, recent tool log, and conversation context, and checks `.ai-handoff.md` + `git status` to resume seamlessly.

---

## 🔒 Security Model & Threat Boundaries

- **What is trusted:** You (physical clicks verified via `event.isTrusted`), the local Node process, and the Chrome Extension's isolated background/popup contexts.
- **What is untrusted:** Everything rendered inside `gemini.google.com` (including model responses and potential prompt injections).
- **Hard guarantees:**
  - The web page content script **never** has access to the session token or `/config` endpoint.
  - Sensitive patterns (`.env*`, `.git/`, `*.pem`, `*.key`, `id_rsa`, `credentials*.json`) cannot be read, patched, written, or staged.
  - `git push` and direct `rm` commands are unconditionally rejected by the server.

---

## 📄 License

MIT License — see [LICENSE](LICENSE) for details.