# Zero Trust Bridge

A zero-runtime-dependency bridge from **Gemini Web, ChatGPT Web, and Claude Web** to a local workspace. It uses the browser session you already have, a Manifest V3 extension, and a Node.js server bound to `127.0.0.1`. No model API key or third-party proxy is required.

The original Gemini integration is the working baseline. ChatGPT and Claude adapters are implemented and covered by representative browser fixtures; authenticated end-to-end testing on those two services is still required before treating their current DOM compatibility as verified. Provider page changes can require adapter updates.

## What changed in v2

- Shared protocol, queue, automation, history, and widget modules; separate provider adapters.
- Per-tab workspace binding with an independent Auto-Allow policy, reset on rebind.
- Assistant-only scanning, streaming detection, stable-JSON delay, and manual-only initial history.
- Workspace/server/conversation/request identity checks; stale binding and navigation cancellation.
- Full diff preview before manual edits; required file SHA256 and a single-use, expiring approval.
- Server-side request deduplication, including concurrent requests and uncertain-result checks.
- Extension-only session history, portable cross-provider handoff, and editable handoff notes.
- Asynchronous CLI with time/output limits, serialized operations, and responsive health/config.
- Restricted `ls` and Git arguments, explicit file staging, pre-commit sensitive-path checks.
- Adapter diagnostics, Copy / `.txt` fallbacks, draft protection, Pause and Off controls.

## Requirements

- Node.js 18+ (tested here with Node.js 24).
- Chrome or another Chromium browser supporting MV3 and `chrome.storage.session`.
- Git for Git commands; Bash for the optional manager.
- Optional Docker with an image containing the commands your selected toolchains need.
- Optional `wl-copy`, `xclip`, `xsel`, or `pbcopy` for manager clipboard integration.

No `npm install` is needed to run the bridge or its Node tests.

## Setup

1. Open `chrome://extensions`, enable Developer mode, select **Load unpacked**, and choose `extension/`.
2. Open the extension popup and use **Salin ID ekstensi** in advanced settings.
3. Start a workspace server:

```bash
node server/server.mjs --workspace "/path/to/project" --ext-id "YOUR_EXTENSION_ID"
```

Or use the manager:

```bash
./zt-bridge.sh
./zt-bridge.sh start "/path/to/project"
./zt-bridge.sh start "/path/to/another-project"
```

The manager finds an available port for each workspace. Direct CLI users must assign a different `--port` to each concurrent server. Multiple browser profiles can be registered with comma-separated extension IDs.

4. Open `gemini.google.com`, `chatgpt.com`, or `claude.ai` and log in normally if needed.
5. In the popup, paste the terminal's `ztbridge:v1:PORT:TOKEN` connection code and click **Hubungkan**. The manager copies this code when clipboard support is available. Separate port/token inputs remain under **Masukkan port dan token terpisah**.
6. Use **Prompt** in the floating widget, paste it into the provider's chat, and send.
7. Review each tool request. For file edits, click **Lihat perubahan**, inspect the complete diff, then **Terapkan perubahan**. In Manual mode, results enter the draft after approval; send the draft to continue. Use **Masukkan ke draft** if automatic insertion is disabled. The card stays **Di draft** until the result is sent, then moves to **Riwayat** automatically with a brief **Terkirim** confirmation.

The same workspace can be bound to tabs on different providers. Server operations are serialized, and file hashes detect edits made since another provider read a file. Terminal toolchain and Git Write settings belong to the server and affect every tab using that server.

### Upgrade

For the one-paste connection code and conditional reads, restart the updated server, reload the extension and provider tab, reconnect, then copy the new **Prompt** into the chat. Appearance preferences persist; session permissions still follow binding rules.

For 2.1, restart the server, reload the extension and provider tab, then reconnect. This enables combined toolchains and the new Manual defaults. Existing explicit step limits can be changed to **Tanpa batas langkah** in advanced settings.

### Upgrade from v1

Restart the Node server, reload the unpacked extension, and reload existing provider tabs. The v2 popup requires a v2 server. Reconnect each workspace, bind each tab again, and send a freshly copied Prompt. v1 credentials/policies are not migrated into v2; The initial work mode is Manual: tools require approval, results enter the draft, and sending stays manual. Manager config/runtime paths retain their old `gemini-zt-bridge` names so existing defaults continue working.

## Tools and protocol

The JSON envelope remains `__agent_bridge__: "v1"`; the server transport/identity protocol is version 2. Every call needs a new ID. The extension constructs the transport identity and never exposes the bearer token to the page or content script.

```json
{
  "__agent_bridge__": "v1",
  "id": "read_001",
  "tool": "read_file",
  "args": { "filePath": "src/app.js", "startLine": 1, "endLine": 250 }
}
```

| Tool | Arguments and limits |
| --- | --- |
| `list_files` | `dir`, `depth` 1–4, `limit` (default 50, max 250), `offset` (default 0) |
| `read_file` | `filePath`, optional `startLine`/`endLine`, `numbered` (default false); default 250, maximum 400 lines; file ≤512 KB; returns full-file SHA256 |
| `search_text` | `query` (at least two characters), `dir`, `limit` (default 20, max 100), `offset` (default 0); skips binary/large files and ignored directories |
| `patch_file` | `filePath`, unique nonempty `oldText`, `newText`, required `expectedHash` from `read_file` |
| `write_file` | `filePath`, `content`, required `expectedHash` (current file SHA256, or `"missing"` for a new file); UTF-8 result ≤1 MB |
| `run_command` | `command`, string-array `args`; allowed by selected toolchains; routine tasks may be automatic with explicit permission |

Paged list/search results include `nextOffset` when more results are available (offset up to 1,000; narrow the directory/query beyond that). Read output includes a compact path/range/hash header and raw source lines; request `numbered: true` only when needed.

Edit previews expire after five minutes. A changed file, mismatched payload/context, or missing preview is rejected. After a definitive tool failure, read/inspect again and issue a **new call ID**. For a timeout with uncertain execution status, use **Check Result**: it reuses the original ID and retrieves the server's cached/in-flight result rather than repeating the action.

Request deduplication lasts for the server process lifetime (up to 5,000 IDs, then fail closed). It is not a durable transaction log across server restarts. Completed/rejected/skipped IDs also persist in extension session history, bounded to 500 per retained conversation.

## Cara kerja / work modes

The popup prioritizes the active workspace, mode and actual loop state. **Ganti workspace** selects an existing connection; the connection form closes after success. Command access, custom automation and advanced settings remain available on demand. Connection inputs retain their values after an error and clear after success. Expanded request details, code scroll, panel scroll and keyboard focus survive refreshes. Minimized state and expanded settings are saved locally as appearance preferences only; they never restore permissions or connection secrets.

Each tab binding starts in **Manual**. Switching workspace or reconnecting a new server instance restores Manual. Browser shutdown clears session settings.

| Mode | Behavior |
| --- | --- |
| **Manual** | Every tool requires approval. Its result enters an empty draft; the user sends it. |
| **Baca otomatis** | Read/list/search, read-only Git/ls and result sending are automatic. Edits and project tasks need approval. |
| **Baca & edit otomatis** | Reads, edits, routine project tasks and result sending are automatic. Other commands need approval. Hash checks still apply. |
| **Sesuaikan** | Separately choose automatic reads, edits, draft insertion and sending. |

- New bindings have **no automatic step limit** (`maxSteps: 0`). Advanced settings can impose 3/5/10/20/30 steps; existing explicit limits are retained and shown in the status. Preview and execution with the same ID count as one step in the worker, including failed previews.
- Three failures of the same tool/target without progress pause the loop after returning the last error. Successful reads do not clear failed-edit history; a successful edit clears it. Lanjutkan or an explicit mode/settings change resets failure tracking. Unknown execution/send acceptance and context changes still stop the flow.
- **Auto-Insert** requires an empty ready editor and also applies to results/errors after manual approval. **Auto-Send** implies insertion, verifies the full draft and clicks once. An uncertain click is never retried automatically.
- **Jeda / Lanjutkan** pauses or resumes this tab. Resume delivers completed work first. A manual receipt can resolve a delivery pause; an explicit manual/repeated-failure pause stays paused. **Off** disables all four automatic controls, including draft insertion.

Existing response history is manual-only after mounting, navigation, or rebind. Automatic processing is armed by a trusted manual send, or by the next send in an already active automatic loop. A call must be in the latest new assistant response after a newly observed user turn, the provider must appear idle, and JSON must remain unchanged for at least 1.2 seconds. A provider's undetected streaming state can still defeat a DOM-based heuristic: use manual approval when unsure.

Pause/Off and navigation cannot undo operations that have already been dispatched. They prevent subsequent automatic steps and insertion into a changed context.

## Command access

**Akses perintah** replaces the project-profile dropdown. File tools and restricted Git/`ls` reads are available initially. **Izinkan perubahan Git lokal** controls add/commit/rm separately. **Terminal proyek** reveals toolchains that can be combined:

| Toolchain | Commands |
| --- | --- |
| Node.js | `npm`, `npx`, `node` |
| Python | `pytest`, `python3` |
| Go | `go` |
| Gradle | `./gradlew` |

Routine build/test/lint/check commands can run automatically in **Baca + edit** when their toolchain is enabled. Read-only Git/ls follows Auto-Read. Installation (`npm install`, `npx`), arbitrary Node/Python scripts, `go generate`, Gradle `clean`, and `git rm` still require approval. Local `git add`/`git commit -m` can run automatically only when both Auto-Tasks and Git Write are enabled. Unknown tasks/flags remain manual. Selecting no toolchains disables project commands. These settings belong to the workspace server and affect all tabs using it. `/config` accepts `toolchains: ["node", "python", "go", "gradle"]` with any subset. Legacy `profile` values (`strict`, `web`, `mobile`, `go`, `python`) are still accepted individually; they cannot be combined with `toolchains` in the same update. Older v2 servers show an upgrade hint before toolchain selection.

`git push` and direct `rm` are rejected. Git writes require the popup toggle. `git add`/`git rm` accept explicit relative files, never `.`, directories, wildcard/pathspec arguments, or sensitive paths. Commit only accepts `git commit -m "message"` and rejects an index containing sensitive paths. Manual commit and all Git rm requests require an extra trusted checkbox in the widget; automatic commit uses the existing Git Write and Auto-Tasks grants. Git log/show are metadata-only; Git diff suppresses external diff/textconv and excludes sensitive tracked paths. Linked Git worktrees and repositories with custom clean/smudge/process filters are rejected by this Git wrapper.

**Build tools execute project code.** With Docker OFF they run as your OS user and can read/write outside the workspace through that code. `shell: false` and argument checks are not a process sandbox. Only approve trusted project scripts. Docker limits process access/network, but mounts the **entire workspace read/write**, including sensitive files. See [security boundaries](docs/SECURITY.md).

```bash
node server/server.mjs --workspace "/path/to/project" --ext-id "YOUR_EXTENSION_ID" --docker node:22-alpine
```

The image must already be available and contain the necessary commands. Containers run without network, with dropped capabilities and resource limits, using the host UID/GID. Toolchains may need a prepared image/cache and writable paths. The Docker Go-profile fixture was exercised with the locally available `golang:alpine` image, including network isolation, UID, writable mount, timeout and cleanup. Other images/toolchains still need their own acceptance checks.

## Handoff and diagnostics

Under **Lainnya**, use **Catatan handoff** to record goal, progress, validation, and next steps, then **Handoff** to copy the common protocol plus notes, recent tools, and recent conversation excerpts. Bind the same workspace on the destination provider, paste the handoff, and send. The model is instructed to verify `.ai-handoff.md`/`PROGRESS.md` and Git state; the widget does not read those files itself.

**Lainnya → Diagnostik** reports the detected editor, send control, assistant responses, draft, and generation state. Missing/changed provider selectors should degrade to manual Copy / `.txt`, not repeated send attempts. Handoff is bounded to 6,200 characters and carries notes, tool targets/statuses, and recent meaningful turns without repeating tool payloads or results. Logs support Copy, `.txt`, and Re-Insert. Output insertion is limited to 16,000 characters; server output is bounded to roughly 14,000 characters.

## Manager commands

```bash
./zt-bridge.sh start [workspace] [port]
./zt-bridge.sh status [port]
./zt-bridge.sh logs [port]
./zt-bridge.sh restart [port]
./zt-bridge.sh stop [port|all]
./zt-bridge.sh kill
./zt-bridge.sh config
```

Restart preserves the session's workspace, port, and Docker selection, creates a new token, and requires reconnecting the extension. `kill` targets only sessions tracked by this manager. Runtime logs/PIDs/metadata use a private `/dev/shm` directory when available, otherwise `/tmp` (which is not guaranteed to be RAM). Personal defaults remain at `${XDG_CONFIG_HOME:-~/.config}/gemini-zt-bridge.conf`. `ZT_BRIDGE_RUNTIME_DIR` can override the runtime location and `ZT_BRIDGE_NO_CLIPBOARD=1` disables clipboard writes (useful for isolated tests/headless use). Logs contain the startup token and execution metadata; stop removes managed runtime files. The system clipboard is not cleared automatically.

## Development and validation

```bash
node tests/check.mjs
node --test tests/*.test.mjs
node tests/serve-fixtures.mjs
# Open http://127.0.0.1:43199/tests/browser-tests.html
```

See [architecture](docs/ARCHITECTURE.md) and the [testing / provider acceptance checklist](docs/TESTING.md). Runtime dependencies remain Node built-ins and browser APIs.

### Compact read rechecks

Use `search_text` to locate relevant code and `read_file` with `startLine`/`endLine` for the needed range. An optional `knownHash` (the prior read's SHA256) requests a conditional recheck: the server still validates the path and rereads current bytes, but returns a short `unchanged` confirmation when the hash matches. Changed files return the normal current content and hash. Use this only when the needed content is already in the conversation; omit `knownHash` for a new range or content no longer available. This does not cache or reuse old file bytes, skip authorization, or alter edit hash checks. Older servers simply return full content.

Run `node tests/measure-payloads.mjs` for the deterministic local benchmark. Rechecking an unchanged 250-line source sample measured **14,196 → 410 UTF-8 bytes** for the provider request plus formatted result (97.11% reduction). This measures one recheck scenario, not overall conversation savings or provider-specific tokens. First reads, changed files, and errors retain their full normal results.

### Routine command automation (2.3)

After upgrading, restart the server, reload the extension and provider tab, then choose **Baca + edit** again (or enable **Jalankan perintah rutin otomatis** under custom automation). Existing policies do not gain command permission silently. Enable the needed toolchain under **Akses perintah**; this remains separate from automation permission. Newly emitted requests can then execute/send without another click: `npm run build/test/lint/typecheck/check`, `pytest`, `go build/test/vet`, and Gradle `build/test/check/assemble/lint` variants with the supported flags. Already displayed history stays manual.

These tasks execute trusted project code; task names are a workflow classification, not a sandbox. Worker policy and chain checks apply again before dispatch, and the server independently rejects automatic commands classified as manual. Existing hash checks, pause/off, step budgets, and repeated-failure stops remain active. Local Git add/commit can run automatically with both Auto-Tasks and Git Write; Git rm remains manual. Push and OS rm remain blocked.

### Temporary waits (2.4)

Temporary editor/send unavailability shows a waiting status and retries automatically while the page remains on the same bound conversation (the former 60-second attention cutoff was removed in 2.6.1). Your own draft is preserved and waits until empty. A dispatched send is never clicked again; changed bridge drafts still need attention. Network recovery checks the original request ID on the same server before retrying. Restart the server and reload the extension/tab to enable the new read-only result endpoint. Existing policies are preserved.

Explicit Pause/Off, repeated failures without progress, changed contexts, ambiguous sends and exceptional oversized legacy results remain attention states. Read/list/search pagination and the server's explicit bounded-output marker continue to keep ordinary results below the delivery limit; recovery never silently rewrites or drops output.

### Local Git automation (2.5)

Enable **Izinkan perubahan Git lokal** and select **Baca + edit** (or enable Auto-Tasks in custom settings). New `git add` requests with explicit files and `git commit -m "message"` requests can then execute and deliver results automatically. Commit includes the staged index, as usual in Git. Sensitive-path checks still inspect the entire index. `git rm` remains manual, and push is blocked. The server independently validates automatic Git commands and the Git Write grant. Restart the server, reload the extension and provider tab, reconnect, and enable Git Write again after upgrading.

### Invalid request recovery (2.5.1)

Once an assistant code block is stable and generation is idle, malformed bridge JSON appears as **Format request tidak valid**. Raw control characters include a line/column diagnostic; invalid syntax or envelopes receive a short explanation without quoting the payload. No malformed request is repaired or executed. Newly observed responses in an armed loop can send compact BRIDGE_ERROR feedback when Auto-Send is enabled, at most twice consecutively. A successful tool execution or a new trusted manual send resets this allowance. Existing history and manual mode require **Minta AI memperbaiki** then a manual send. Normal draft protection, pause/off and delivery recovery still apply.

### Shared local skills (2.6)

The same installed `SKILL.md` bundles can be used through Gemini, ChatGPT and Claude web. No skill picker is needed: the **Prompt** and **Handoff** buttons include a compact, authenticated local catalog. The model selects relevant skills and loads their instructions with `read_skill`; `list_skills` searches the remaining catalog by name/description. Model selection remains instruction-driven, not a native integration with the provider's own skills runtime.

Standard discovery includes project `.agents/skills`, `.agent/skills`, `.ai/skills`, `.claude/skills`, `.gemini/skills` and `.codex/skills`; global `~/.agents/skills`, `~/.codex/skills` (including `.system`), `~/.claude/skills`, `~/.gemini/skills`, `~/.gemini/config/skills`, and the older Antigravity/Antigravity CLI skill directories. Codex and Claude plugin caches are scanned for skill bundles with bounded depth/count. Add another installed location with repeatable server `--skills-dir PATH`. Paths are resolved on the machine running the Node server.

Project skills win name collisions; otherwise root order is shared, Codex, Claude, Gemini, then plugin caches/custom roots. Duplicate names are exported once. Impeccable is excluded from discovery and reading. Discovery refreshes within five seconds; reads revalidate immediately. Catalogs expose opaque IDs and metadata, not absolute local paths. The initial prompt catalog adds at most 1,600 characters of entries and directs the model to search for more. Tool catalogs support pagination; skill files use line ranges and optional `knownHash` to avoid repeated instruction content.

`list_skills` accepts `query?`, `limit?` (1–30, default 20), `offset?`. `read_skill` accepts `skillId` from the catalog, `path?` (default `SKILL.md`, relative to that bundle), `startLine?`, `endLine?`, `knownHash?`. Read references with the same skill ID. Only bounded UTF-8 text resources are exported. These tools follow Auto-Read: choose **Baca** or **Baca + edit** for automatic reads and delivery. Manual mode still asks approval. Skill discovery does not install skills or execute their scripts, hooks, shell substitutions, or native subagents. Skill metadata such as `allowed-tools` cannot grant permissions; `manualOnly` metadata tells the model to activate the skill only when asked. App-specific tools must already exist in the bridge or the model must report the limitation.

After upgrading, restart the Node server, reload the extension and provider tab, reconnect, and use the updated **Prompt** or **Handoff** once in the chat. Then continue giving tasks normally; individual skills do not need to be pasted or chosen manually. Newly installed skills can be found with `list_skills` without restarting the server.

Format/location references: [Agent Skills specification](https://agentskills.io/specification), [Antigravity skills](https://antigravity.google/docs/skills), [Claude Code skills](https://code.claude.com/docs/en/skills). Native provider runtimes may support additional features beyond this portable reader.

### Composer recovery (2.6.1)

Editor readiness now checks visibility, disabled/read-only state, inert containers and editability; hidden streaming markers do not hold the loop busy. Unaccepted input and delayed provider commits wait/recover automatically. A completed paste is verified before sending, including when the provider replaces its composer. If that replacement loses the draft before dispatch, the stored result is reinserted without executing the tool again. A consumed asynchronous paste does not trigger a second insertion fallback.

Temporary editor/send readiness waits no longer require Resume after 60 seconds. Retry backoff remains bounded at eight seconds, with a wake-up when returning to the tab. Existing user drafts wait untouched; partial/changed drafts still require checking. A matching new user message confirms send acceptance; an empty/replaced editor alone does not. A dispatched click is never automatically repeated. This recovers transient composer changes within the current page; it does not yet restore pending delivery across a full page reload or synchronize work context across providers.
