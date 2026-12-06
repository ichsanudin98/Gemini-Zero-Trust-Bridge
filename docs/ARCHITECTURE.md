# Architecture

```text
Gemini / ChatGPT / Claude (untrusted page)
                 |
    provider adapter (assistant responses, editor, send, streaming)
                 |
 content.js -> core/{protocol,queue,automation,history} -> closed widget
                 | Chrome runtime messages; no token
           background.js
     session pool + per-tab binding/policy + session history
                 | authenticated POST to 127.0.0.1 only
           server/server.mjs
     identity + dedupe + serialized operations + preview approvals
                 |
       lib/workspace.mjs        lib/commands.mjs
       jail, hash, diff, write  argument policy, async process, Docker
```

## Modules and extension loading

The manifest loads classic scripts in dependency order into Chrome's isolated content-script world. `ZT` is an isolated-world namespace, not an API exposed through `window.postMessage`. The MV3 worker uses `importScripts` for shared registry/protocol/policy definitions. No bundler, remote script, framework, or runtime package is required.

`providers/registry.js` is the exact-origin allowlist shared with the worker and popup. `common.js` implements verified editor insertion and send acceptance; provider files supply selectors. Adapters expose capabilities and diagnostics. Unsupported/missing controls never authorize another provider or enable a shell fallback.

## Identity and cancellation

- `workspaceId`: SHA256 of canonical workspace path, supplied by the server.
- `serverId`: random per-process UUID. New instance means reconnect.
- `bindingId`: random UUID for each tab rebind, created by the background worker.
- `provider`, `path`, `conversationId`: derived from the sender's currently observed tab URL. New-chat routes include Chrome's document ID, avoiding reuse across document loads.
- `requestId`: model-supplied unique ID, validated by extension and server.

The content queue captures the identity at scan time and increments its generation on context changes. The worker verifies sender extension, top frame, provider origin, actual current tab URL, and binding for every history/preview/execution message. It reconstructs the server context rather than forwarding arbitrary content-script context.

Navigation is monitored every 500 ms. Execution and insertion also check synchronously against `location.pathname` and fetch fresh worker state. An old in-flight operation can finish in its original workspace; its result cannot be inserted into a new context. Pending requests are discarded on rebind/navigation. A dispatched operation is not rolled back.

## Tool lifecycle

```text
PENDING -> PREVIEWING -> PENDING (approved diff available) -> RUNNING
PENDING (read/exec) -------------------------------------> RUNNING
RUNNING -> READY / ERROR -> IN_DRAFT -> SENT log
PREVIEWING -> ERROR result (file unchanged) -> IN_DRAFT -> SENT log
Any inactive card -> SKIPPED log
RUNNING -> uncertain ERROR -> Check Result (same request ID)
```

The scanner only parses assistant code blocks, waits for idle plus stable text, and deduplicates IDs using SHA256 payload fingerprints. Requests belonging to the current user task follow the live permissions, with local Pause and an optional worker-enforced budget. No captured per-request automatic permission or trusted-send activation is required. Requests from before a newer user task are not admitted; tool-result receipts continue the existing task. Previously acknowledged IDs are reconciled/deduplicated before execution. The worker classifies commands with the shared command policy: read-only Git/ls follows Auto-Read; routine tasks require Auto-Tasks plus the selected toolchain. Local Git add/commit require Auto-Tasks plus Git Write. The server independently rejects automatic installation, arbitrary runners and Git rm, and validates Git Write plus existing explicit-path/index checks for automatic Git add/commit.

A result inserted into the editor remains tracked as `IN_DRAFT`. A user-message result header after the originating assistant response reconciles manual sends, including legacy envelopes. Multiple known results in one submitted draft are matched by full payload. Existing submitted receipts are reconciled before automatic execution. Completed results and errors are delivered before new calls; recovery never reruns a completed tool. Preview validation failures become error results so the model can read again and issue a corrected call. Uncertain execution retains Check Result semantics.

Shared mode helpers map Manual/read/edit/custom UI to the same four permission flags. Manual defaults to approved-tool draft insertion without automatic sending; Off disables all flags. `maxSteps: 0` disables the numeric cap. Worker budget IDs cover previews and execution, counting each call ID once. Local failure tracking pauses after three failures per tool/target; intervening reads do not clear edit failures, but a successful edit does. The final error is delivered before pausing.

The server advertises a `toolchains` array and a union of allowed commands. Changes validate atomically; an empty selection revokes project commands. Legacy profile config is mapped to a single toolchain for compatibility. The worker refuses a toolchain update when connected to an older server lacking that field. Git writes stay a separate capability.

A policy revision marks explicit popup changes and resumes the local loop without changing its binding identity. The popup reads the content controller's pause reason, rather than equating enabled permissions with a running loop.

Preview approvals bind full tool arguments and context to the exact original file SHA256 and proposed contents, expire in five minutes, and are single-use. `expectedHash` is mandatory (`missing` for creation). At apply time, the server rechecks jail and file version, then uses a temporary file and same-directory rename. These checks protect against normal concurrent editing, not a hostile local OS user racing filesystem syscalls.

The server registers a request's promise before execution. Concurrent identical IDs share that promise; changed payloads using the same ID are rejected. Failures are cached too. Operations run in one promise queue while health/config requests stay responsive. This is process-lifetime idempotency, not crash-proof exactly-once execution.

## Storage and output

Credentials, binding policies, histories, notes and budgets live under `bridgeV2` in `chrome.storage.session`, restricted to trusted extension contexts. The content script accesses scoped histories through worker messages. No new state is written into the provider's localStorage/sessionStorage. Existing v1 page storage is not imported or erased.

Histories retain at most eight workspace/provider/conversation scopes, each with up to 40 logs and 500 completed IDs, with a 350,000-character serialized budget per scope. History merges completed IDs across writers and a log epoch prevents stale tabs from restoring cleared logs. Large argument strings are abbreviated in logs; request fingerprints remain full-content SHA256. Clearing logs preserves completed IDs. Wipe removes extension session data; it does not stop the local server. Provider chats and copied/exported outputs have their own retention outside the bridge.

The widget uses text nodes for model arguments/output/diffs. Only its static template uses `innerHTML`. Trusted browser events guard user actions, including destructive Git confirmation. Editor insertion is verified against the complete expected draft, and automatic insertion requires an empty editor. A send is dispatched once and observed; an uncertain click result pauses instead of retrying.

## Portable local skills (2.6)

`server/lib/skills.mjs` discovers standard global/project roots and optional CLI roots, parses scalar frontmatter metadata, and returns a deduplicated catalog with stable opaque IDs derived from canonical bundle paths. Authenticated `/skills` provides a small initial catalog for Prompt/Handoff via context-checked `GET_SKILLS`; the provider-neutral `list_skills` and `read_skill` tools use the normal validated/deduplicated execution route and Auto-Read policy. A five-second metadata cache bounds repeated discovery; each instruction/resource read forces rediscovery and path validation. Catalog pages and instruction line ranges avoid silently truncating JSON/instructions. The prompt includes a bounded subset of metadata and instructs the model to search/load only relevant skills. Handoff allocates its existing 6,200-character budget between protocol/catalog, notes and recent context.

## Composer recovery (2.6.1)

The shared adapter selects a visible enabled editable composer, prefers a focused candidate, and ignores hidden generation controls. Insertion verifies the expected draft across asynchronous commits/remounts. An unchanged/empty composer is retryable; partial or changed content remains a hard stop. `expectedDraft` lets a retry adopt a completed delayed paste without appending a second copy. Before dispatch, an empty remounted composer returns `needsInsert`; the controller returns the item to its completed result state for reinsertion. This never re-enters tool execution. Only a new matching user message confirms a dispatched send. Readiness waits use 1/2/4/8-second retry backoff without a 60-second manual pause; focus/visibility wakes recheck pending delivery. Navigation and binding cancellation still invalidate old items.

## Workspace progress synchronization (2.7)

`server/lib/progress.mjs` owns a bounded JSON journal outside the checkout. Atomic rename/fsync writes, private file modes, no-follow reads and regular-file/hardlink checks protect journal access. A PID/owner lock prevents competing live servers for the same workspace; stale dead-process locks can be reclaimed. The journal stores an epoch, monotonic revision, up to 60 operation records, and one reported checkpoint. A floor revision identifies compacted history; delta snapshots return at most 15 recent facts and an omitted count. Tool `read_progress` compacts its JSON under the normal result limit rather than cutting JSON mid-document.

File mutations and non-read commands require a current cursor at serialized execution time, before running. They record running/outcome state with source provider/conversation; interruptions become uncertain on restart. Checkpoint updates use an explicit base cursor and cannot overwrite intervening work. `/progress` and `/progress/report` use the existing authenticated context boundary; reports are serialized with tools. Worker reports require Auto-Edit, while progress transport is local coordination under the bound workspace.

Each chat persists its last delivered cursor in scoped extension history. `ensureProgress` runs before preparing/executing requests and during visible idle/focus polling. Foreign revisions invalidate unexecuted requests and produce a local completed `workspace_sync` item, never an executable server tool. Existing insert/send receipt handling delivers it and advances the cursor only on confirmed submission. The first message contains protocol bootstrap where missing; subsequent messages contain bounded reported context and facts. Local reports are acknowledged without sending a self-update; synchronization-only replies are excluded from reporting to avoid provider ping-pong. A settled, newly observed prose response can publish a CAS report, with bounded transport retry. Model-specific native memory is never altered.


## Delivery receipts (2.7.1)

The protocol layer shares anchored receipt parsing/matching between the send adapter and controller, including tool results, format-error feedback and workspace sync. Parsing tolerates rendered header/body newline changes and wrapped attributes while preserving ID/status/tool/revision checks. User text excludes UI controls and hidden chrome. A pre-dispatch snapshot records whether a matching receipt already existed; a preexisting match cannot confirm a fresh send merely by DOM remount. A newly appearing match can acknowledge even when the user element is reused or the requesting assistant element has detached.

After the six-second fast observation window, dispatch remains tracked as a receipt wait instead of a permission/error pause. The controller polls for evidence in addition to observing DOM changes, never redispatches an uncertain send, and releases the permitted queue after acknowledgement. Explicit user pauses are preserved. Turn baselines compare captured user/assistant text as well as DOM identity so reused elements do not automatically become historical requests. This is in-page recovery; pending deliveries are still not persisted over a complete reload.
