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
node tests/serve-fixtures.mjs
```

Open [the local test runner](http://127.0.0.1:43199/tests/browser-tests.html). It runs 60 checks against three representative DOM fixtures, including paragraph-based rich editors, multi-line/blank-line preservation, manual and combined result receipts, ready-result recovery without replay, failed-patch feedback, explicit policy resume, persistent manual pause, and uncertain-send non-retry. Fixtures mock the bridge: no real filesystem operations, credentials, provider messages or external requests. They exercise real provider adapter/core/widget source files. A test-only mock retains widget/controller handles to exercise internal actions and separately verify that synthetic approval clicks are rejected; those handles are never loaded by the extension manifest. The fixture server only serves `tests/` and `extension/` on localhost.

The [popup runner](http://127.0.0.1:43199/tests/popup-tests.html) runs 12 checks against the real popup HTML/JS with test-only Chrome APIs: mode presets, custom dependencies, optional limits, combined/revoked toolchains, save errors, onboarding, reconnection, pause status, old/offline servers, narrow/enlarged layouts and forgetting connections. Its HTML is served from the actual extension file with a test-only mock injected by the local fixture server.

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
6. Enable Auto-Read for one binding. Make a trusted manual send and verify only the next new latest assistant response runs. Existing history must remain manual. Check step limit, Pause, Resume, and Off. Confirm another tab stays in Manual. Also test unlimited mode past 30 requests and a deliberate finite limit.
7. Enable Auto-Insert/Send only in the disposable chat. Check empty-editor insertion, full-text preservation, single accepted send, and a pause when editor/send readiness is missing. Pre-existing drafts must prevent automatic insertion/submission.
8. Enable Auto-Edit deliberately. Use an expected hash; verify a changed file is rejected and its error is returned according to Auto-Insert/Send permissions; the model must read again before creating a corrected call. `run_command` must always stay manual.
9. Bind a different workspace while a card is pending; old cards must be discarded. Navigate to another chat while a command runs; its output must not enter the new chat. Returning to an earlier conversation must load its scoped log.
10. Run strict Git status/diff/log/show; try `.env`, path traversal, symlink escape, `git add .`, `git push`, raw `rm`, and dangerous flags. Enable Git Write and stage explicit safe files; commit/rm require the checkbox. A pre-staged sensitive path must block commit.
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
