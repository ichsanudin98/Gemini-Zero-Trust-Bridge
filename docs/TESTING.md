# Testing and provider acceptance

Verification snapshot (2026-12-05): Node.js 24.22.1; syntax/manifest/Bash checks passed; 26 Node tests passed with `ZT_TEST_DOCKER=1`; 60 provider fixture checks plus 12 popup fixture checks passed. Docker used the already installed `golang:alpine` image. Authenticated ChatGPT/Claude production sessions were not available, so their live acceptance checklist remains a separate verification step.

## Automated checks

```bash
node tests/check.mjs
node --test tests/*.test.mjs
```

The Node suite uses temporary workspaces, dummy secrets, an ephemeral-port bridge and a mocked Chrome runtime. It never pairs with an existing server or changes real workspace files. It covers auth/Host/Origin, malformed bodies/config, file jail/symlinks/hardlinks, expected hashes, preview conflicts, request deduplication, staging exclusions, CLI exit codes, timeout, environment filtering, server responsiveness, sender validation, per-binding budgets, navigation/rebind and history scoping.

## Browser fixtures

```bash
node tests/run-browser-tests.mjs
# Or manually:
node tests/serve-fixtures.mjs
```

Open [the local test runner](http://127.0.0.1:43199/tests/browser-tests.html). It runs 69 checks against three representative DOM fixtures, including paragraph-based rich editors, multi-line/blank-line preservation, manual and combined result receipts, ready-result recovery without replay, failed-patch feedback, explicit policy resume, persistent manual pause, and uncertain-send non-retry. Fixtures mock the bridge: no real filesystem operations, credentials, provider messages or external requests. They exercise real provider adapter/core/widget source files. A test-only mock retains widget/controller handles to exercise internal actions and separately verify that synthetic approval clicks are rejected; those handles are never loaded by the extension manifest. The fixture server only serves `tests/` and `extension/` on localhost.

The [popup runner](http://127.0.0.1:43199/tests/popup-tests.html) runs 14 checks against the real popup HTML/JS with test-only Chrome APIs: mode presets, custom dependencies, optional limits, combined/revoked toolchains, save errors, onboarding, reconnection, pause status, old/offline servers, narrow/enlarged layouts and forgetting connections. Its HTML is served from the actual extension file with a test-only mock injected by the local fixture server.

Standalone pages are useful for trusted-click UI checks:

- [Gemini fixture](http://127.0.0.1:43199/tests/fixtures/gemini.html)
- [ChatGPT fixture](http://127.0.0.1:43199/tests/fixtures/chatgpt.html)
- [Claude fixture](http://127.0.0.1:43199/tests/fixtures/claude.html)

A fixture is a regression contract, not proof that an authenticated production page still uses those selectors. The current ChatGPT logged-out textarea (`mobile-composer-prompt`) and send label were directly inspected; the Claude session available here stops at login. Gemini v1 was already verified by the project owner. Re-test all three after upgrading the extension because the shared core has changed.

## Live acceptance checklist (each provider)

Use a disposable repository with dummy `.env`, ordinary UTF-8 files, a symlink to a disposable external folder, and scripts with known effects. Start with strict/manual mode and a new chat.

1. Reload the extension and tab; connect the v2 server; verify provider/workspace/port and diagnostics.
2. Copy/send Prompt. Confirm JSON in user prompts does not create tool cards, while completed assistant tool blocks do.
3. Approve `list_files`, `read_file`, and `search_text`. Insert results, verify exact draft and send manually. Try large output Copy/`.txt` fallback.
4. Read a file hash; request a patch using it. Preview the full diff, apply it, and check disk. Change the file externally after preview; application must fail. Try a new file with `expectedHash: "missing"`.
5. Reject/Skip a request, reload the page, and confirm the same ID does not execute again. A reused ID with different args should pause automation/report conflict.
6. Enable Auto-Read for one binding. Verify an active read runs without a separate trusted-send prerequisite, including when the permission was enabled before the request or while it was pending. Older requests superseded by a new user task must not run or appear as an approval blocker. Check step limit, Pause, Resume, and Off. Confirm another tab stays in Manual. Also test unlimited mode past 30 requests and a deliberate finite limit.
7. Enable Auto-Insert/Send only in the disposable chat. Check empty-editor insertion, full-text preservation, single accepted send, and a pause when editor/send readiness is missing. Pre-existing drafts must prevent automatic insertion/submission.
8. Enable Auto-Edit deliberately. Use an expected hash; verify a changed file is rejected and its error is returned according to Auto-Insert/Send permissions; the model must read again before creating a corrected call. Routine build/test/lint commands may run automatically only with Auto-Tasks and an enabled toolchain. Installation, arbitrary runners and Git rm must remain manual. Local Git add/commit require both Auto-Tasks and Git Write.
9. Bind a different workspace while a card is pending; old cards must be discarded. Navigate to another chat while a command runs; its output must not enter the new chat. Returning to an earlier conversation must load its scoped log.
10. Run strict Git status/diff/log/show; try `.env`, path traversal, symlink escape, `git add .`, `git push`, raw `rm`, and dangerous flags. Enable Git Write and stage explicit safe files; manual commit and all Git rm requests require the checkbox. A pre-staged sensitive path must block commit.
11. Run an approved slow/failing project script with a selected toolchain; popup health remains responsive and nonzero exit status is an error. Check a timeout using the same request ID rather than creating a new mutation.
12. Record handoff notes, copy Handoff, bind the same workspace on another provider, paste/send, and confirm the target verifies file/Git state before continuing.

## Docker / manager acceptance

Docker requires a local daemon, a prepared image and appropriate toolchain cache. Verify no network, correct UID/GID, writable workspace, resource limits, and container cleanup after a timeout. The locally available `golang:alpine` image passed the fixture below, including a timed-out task and container cleanup. No image was pulled. Other toolchains/images have not been tested.

```bash
ZT_TEST_DOCKER=1 node --test tests/docker.test.mjs
# Optional existing Go image: ZT_TEST_DOCKER_IMAGE=your-go-image
```

For the manager, use an isolated config and a disposable workspace; start two sessions, inspect each port, restart with its Docker selection unchanged, then stop/kill tracked sessions. Verify an unrelated `server.mjs` process is not targeted. The manager must exit on stdin EOF and remove managed runtime files on stop.

## Compact payload check

Compared with commit `59bad14`, the shared prompt decreased from 1,651 to 1,179 characters (29%). A representative handoff with a long write argument and repeated tool result decreased from 3,091 to 1,436 characters (54%). These are character counts, not tokenizer measurements. Result bodies remain verbatim; list/search now page complete rows rather than relying on output clipping.

## Pending/delivery regression

Reproduce the reported bugs by inserting a completed tool result into a paragraph-based editor, sending it manually, or returning `oldText ditemukan 0 kali` from patch preview. The fixtures assert that manual delivery moves to SENT, that failed preview sends an ERROR result under Auto-Insert/Send without executing, and that resume never repeats completed mutations or uncertain send clicks. Live authenticated provider acceptance is still required after reloading the extension and tab.

## Popup visual and keyboard acceptance

Check the connected state at 370px popup width and a 320px viewport with enlarged text: no horizontal scroll, visible labels/focus, mode changes keep their selected value while saving. Tab to Cara kerja; choose Baca & edit otomatis; open Akses perintah, enable Terminal proyek, select two toolchains, then disable it. An error must restore actual server permissions. Check the empty/disconnected state opens the right connection form and success clears the token and collapses it. These checks use dummy local fixtures; authenticated provider acceptance remains separate.

## Appearance, pairing and payload checks

The popup runner covers single-paste code parsing, failed connections, clearing credentials after success, and reopening settings without restoring permissions. Provider fixtures cover expanded request details, code scroll and keyboard focus through panel updates, as well as the brief SENT confirmation. Appearance is saved separately in local storage; request expansion state remains in memory and resets when binding/conversation changes.

Run `node tests/measure-payloads.mjs` to compare actual HTTP read results formatted for provider delivery. The fixture uses generated source files, ephemeral credentials and a temporary workspace. It reports UTF-8 byte counts, not tokens, and deletes its temporary workspace after completion. The server suite verifies that conditional reads preserve current file hashes, changed contents and sensitive-path protections.

Live checks: reopen popup/panel after changing appearance; send a tool result and check the transient Terkirim notice; connect using the code printed by the updated CLI; request a conditional read, then externally edit the file and request another recheck with a new call ID. Confirm new content is returned. Reloaded tabs still start with the actual binding policy, never an appearance-derived permission.

For 2.3, the browser fixtures exercise npm, pytest, Go and Gradle auto execution plus result delivery on all three providers, and confirm installation remains pending. Core/background tests cover disabled/revoked permissions, missing toolchains, legacy policies, unsafe command classifications and per-command failure accounting. Server tests independently reject automatic Git rm/arbitrary runners and execute a generated npm build script in a temporary project. Real toolchain builds may need a timeout longer than the fixture's 30-second default; timeouts still pause and require checking the result.

## Recovery (2.4)

Editor absence/generation and an unavailable send button wait with 1–8 second backoff. Since 2.6.1, transient editor/send readiness waits continue without the former 60-second manual-attention cutoff. An occupied user draft waits without a deadline and resumes when empty; edited/partially inserted bridge drafts still require checking. Dispatched-but-unconfirmed sends wait for a matching receipt without sending again; late confirmation resumes the permitted queue automatically. The provider suite checks draft recovery and send-button recovery without execution replay on all three providers.

The worker makes at most three recovery attempts after transport failures. `/result` is an authenticated read-only lookup of the exact provider/conversation/request ID and argument fingerprint. Existing results are returned without execution; only an explicit notFound from the same server/workspace permits redispatch with the identical deduplicated ID. A restarted server or unsupported lookup fails closed as uncertain. Network tests cover a lost result, missing request, restarted server and old endpoint. No recovery creates a fresh execution ID.

## Local Git automation (2.5)

Core and worker tests require both routine automation and Git Write for add/commit, including revocation and rejected broad staging/flags. Server integration tests use a temporary repository: explicit add and commit succeed automatically, request replay keeps the same HEAD, Git Write denial is enforced, and a pre-staged sensitive file prevents commit. Browser fixtures exercise automatic add/commit and result delivery on Gemini, ChatGPT and Claude; these fixtures do not mutate a real workspace.

## Invalid request recovery (2.5.1)

Core tests identify raw newlines without repairing or echoing source. Browser fixtures on all three providers verify malformed write requests never execute, automatic feedback stops after two attempts, a valid correction resumes work, and manual feedback is removed from Activity after sending. For visual review, open `/tests/fixtures/gemini.html?visual=1&format=1` on the fixture server.

## Portable local skills (2.6)

`tests/skills.test.mjs` covers standard roots, folded/quoted metadata, duplicate precedence, blocked Impeccable, paging/conditional resource reads, root changes, external symlinks, hardlinks, binary data and traversal. HTTP tests verify token authentication and reads from configured skill roots across all three provider identities while general outside-workspace reads stay blocked. Core/worker tests cover prompt/handoff budgets, Auto-Read, context mismatch and revocation. Browser fixtures exercise automatic list/read/delivery on each provider. The visual fixture `/tests/fixtures/gemini.html?visual=1&skills=1` uses a fake skill bundle; it never reads installed personal skills. Live provider selection/following of skill instructions still requires a real provider smoke test.

## Composer recovery (2.6.1)

`tests/adapter-recovery.html` runs focused adapter tests for all providers: ignored input returns retryable, delayed accepted paste commits once, partial input and user drafts stay untouched, disabled composers wait, and a composer replaced after dispatch is not mistaken for receipt. Browser-controller regression tests cover hidden streaming/disabled editor decoys, a composer replacement before dispatch, and enabling a previously disabled editor, verifying a single tool execution and a single send. A simulated 65-second clock jump checks that readiness waits do not force a manual pause; focusing the page wakes delivery after the clock is restored. Existing uncertain-send and cancellation checks remain active.

## Shared progress (2.7)

`tests/progress.test.mjs` verifies journal persistence, reported vs recorded data, CAS collisions, compaction, exclusive ownership, interrupted operations, and rejected symlink/hardlink state files. HTTP tests simulate Gemini → ChatGPT → Gemini and concurrent mutation attempts: outdated cursors are refused before executing, checkpoints cannot overwrite newer reports, and endpoints enforce authentication/context. Core/worker tests exercise payload/Handoff limits, edit-only report publishing and cursor forwarding.

`tests/progress-sync.html` uses a shared fake journal and real controller/adapters: one provider works, another receives context before any stale tool runs, returning to the old chat imports new work, a fresh Claude chat receives both progress and protocol bootstrap, manual sync resolves Activity after sending, Handoff reads the newest global facts, and a final assistant summary checkpoints once without generating a self-sync loop. These are local fixture tests; model interpretation on real provider pages still needs live smoke validation.


## Stable draft verification

The adapter recovery runner (`tests/adapter-recovery.html`) also covers intermediate partial input completing later, composer replacement during insertion, rechecking a timed-out partial draft without appending, late complete draft adoption, transient exact matches followed by edits, and CRLF/paragraph serialization with blank lines and indentation. Each case runs against Gemini, ChatGPT and Claude fixtures. The controller runner supports `?provider=gemini`, `?provider=chatgpt` or `?provider=claude` for focused runs, and checks the visible verification status and exactly one execution, insertion and accepted send for staged provider input.

Insertion verification observes up to three seconds and requires a complete match stable for at least 300 ms on the same composer. Nonempty mismatches are preserved for review; retry retains the expected draft and verifies it instead of appending another copy. Missing or empty editors remain recoverable readiness waits. These local fixtures do not replace authenticated provider testing.


## Automatic receipt recovery (2.7.1)

Open `tests/delivery-receipts.html` for targeted controller regressions against all three providers: flattened receipts with detached request elements, failed typecheck feedback followed by an automatic read, a receipt arriving after the six-second fast confirmation window while the next read is queued, and reused user/assistant DOM elements. The late case asserts one execution/send per request, automatic transfer to history, no approval label on an already permitted read, no forced pause, and continued work without interaction.

Core/adapter tests also cover wrapped protocol attributes, invalid-request feedback receipts, wrong IDs/statuses/tools/revisions, quoted examples and a rerendered preexisting receipt that must not confirm a new send. A matching anchored header remains required; neither an empty composer nor a new AI response alone acknowledges delivery. Manual pause/Off and navigation invalidation remain authoritative.


## Permission-driven automation (2.7.2)

`tests/permission-automation.html` runs nine controller checks per provider: permission already granted before a new AGENTS.md read without arming, granting read permission to a pending read, enabling Auto-Send for existing invalid-JSON feedback, preventing an edit with read-only permission then automatically applying that edit when granted, processing multiple requests from the same task, excluding superseded requests, and using preexisting automatic permissions after mount without another Send or Resume gesture, recovering a provider-retained complete draft after reload, and recovering an editor remount without re-executing the tool. The `allowAuto` queue flag and “Permintaan sebelumnya” UI category no longer exist. Current worker/server permissions remain authoritative.


## Native draft roundtrip (2.7.3)

`tests/draft-roundtrip.html` exercises actual browser editing instead of only the mock paste handler. It reproduces native `insertText` storing the first line as a bare text node followed by DIV lines; the old reader incorrectly joined the header to the first body line. Twenty Gemini/Claude checks cover direct native roundtrips, adopting an existing complete native draft without another input event, the real adapter native fallback through exact verification and one accepted send, repeated blank lines, indentation, tabs, code fences and mixed inline/block markup. All data is local sample text; there are no authenticated provider requests. The mock paste tests remain separate coverage and are not evidence of live-provider acceptance.

## Native-first Gemini delivery (2.7.4)

The native draft runner now defines 26 checks, including bypassing a clipboard formatter, staged native input with one insertion/send, exact rendered-text agreement for alternate block markup, and a true mismatch that never sends. The controller's staged-input check listens to native `input` for Gemini, while other providers retain their appropriate input/paste path. Node tests verify diagnostics sanitization, binding validation, persistence through normal history saves and authenticated server auditing without payload disclosure.

Validation on 2026-12-06: the earlier 25-check draft runner and 27 permission checks passed. The subsequent staged-native case and corrected controller event listener have syntax validation, but their browser rerun was blocked by the browser tool's URL security policy when reopening the unavailable test tabs. They are not recorded as passing. Authenticated Gemini delivery remains unverified in this environment.

## MCP, Native Host & UX suite (2.8.0)

- `tests/mcp.test.mjs`: covers `initialize` capabilities (`tools`, `resources`, `prompts`), `tools/list` annotations, `read_file`/`file_outline`/`search_text` (`regex` + `excludeDirs`), `dryRun`, read-only rejection, `undo_edit` rollback, command redaction, NDJSON stdio lifecycle, `resources/list` + `resources/read`, `prompts/list` + `prompts/get` redaction, and authenticated loopback HTTP (`Mcp-Session-Id`, `DELETE /mcp`, 401/403/404 enforcement).
- `tests/native-host.test.mjs`: covers native messaging 4-byte length framing, Linux/macOS/Windows manifest `--install` & `--uninstall`, `launchWorkspaceServer` PID recording, and `stopWorkspaceServer`.
- `tests/server.test.mjs` & `tests/core.test.mjs` & `tests/background.test.mjs`: cover `resolveToolchainPath` across version managers, `POST /bootstrap`, `POST /handoff-context` (`dirtyFiles` + redacted `diffStat`), persisted `commandTimeout`, expanded toolchains (`pnpm`, `yarn`, `bun`, `uv`, `ruff`, `cargo`), multi-format `file_outline` (`.sh`, `.sql`, `.toml`, `.yaml`, `.json`), `zt-bridge.sh mcp-config`, `PING_NATIVE`, `STOP_NATIVE`, `GET_TAB_STATE` `checkHealth`, and `ZT.promptWithSkills` bootstrap formatting.
- Headless Chromium (`node tests/run-browser-tests.mjs`): `tests/popup-tests.html` covers 16 checks (including `commandTimeout`, Rust toolchain, `PING_NATIVE`, `STOP_NATIVE`, `recentWorkspaces`, and `dockerImage`), and `tests/browser-tests.html` covers 42 checks per provider (including `uploadTriggers`, `.selector-warn` banner, same-response batch reads, and manual batch read button). Live smoke testing against real browser profiles and external MCP clients remains manual.

