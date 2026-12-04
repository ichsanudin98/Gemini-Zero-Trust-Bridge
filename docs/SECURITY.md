# Security boundaries

The page and every model response are untrusted input. The extension code, browser extension isolation, local server process, installed executables, local OS account, and explicitly approved project code form the trusted environment.

## Enforced checks

- Server listens only on `127.0.0.1`, checks exact Host and registered extension Origin, accepts authenticated POST, compares the bearer credential with `timingSafeEqual`, and disables caching.
- Input body is bounded to 2 MB; authenticated requests are limited to 120/minute. Malformed JSON/config/tool arguments fail without changing configuration partially.
- File tools enforce canonical workspace boundaries and sensitive-name restrictions. Read symlinks must resolve safely; writes never traverse symlinks. Dangling symlinks, binary/invalid UTF-8 edits, and hardlinked file contents are refused.
- Protected names include `.git`, `.env*`, private-key/keystore suffixes, `id_rsa`/`id_ed25519`/`id_ecdsa`, and credentials/secrets/service-account JSON names. This is a naming policy, not content-based secret detection.
- Manual edits require preview plus matching expected SHA256, full-payload identity and a fresh approval token. Auto-Edit is explicit delegation to apply that same preview automatically.
- `ls` is implemented as a bounded workspace listing rather than invoking host `ls` on arbitrary paths. Git arguments are allowlisted by subcommand; writes use explicit files. Commit inspects staged paths, and Git hooks/fsmonitor/external diff/textconv are disabled. Custom executable Git filters are refused. These commands rely on trusted Git installation and metadata.
- CLI uses `spawn` with `shell: false`, limited inherited environment, ignored stdin, a 30-second process deadline, and a 512 KB combined-output cap. On Unix timeout kills the child process group. On Windows termination is best effort for descendants.
- Browser credentials stay in the trusted worker/session store. Content-script messages cannot change pairing, server config, binding, or enable Auto-Allow. Each binding can have an optional automatic step budget; new bindings are unlimited by step count and require manual tool approval. Automatic modes also pause on three failures of a tool/target without progress. Initial chat history is never automatically executed.

## Limits that matter

1. **Host terminal toolchains are not a sandbox.** npm/npx, Node/Python scripts, Gradle, Go and pytest can execute arbitrary project/dependency code with the user's filesystem and network access. An approved script can read secrets, delete files, or invoke Git push indirectly. Blocking the literal `git push`/`rm` bridge commands does not block those actions inside approved code.
2. **Docker does not hide mounted workspace secrets.** Containers have no network, dropped capabilities and resource limits, but the complete workspace is mounted read/write. Secret-named files remain accessible to code inside that mount. File tools themselves run on the host under their separate checks. Image contents/entrypoint are trusted. Docker daemon/image compatibility is deployment-specific.
3. **DOM adapters are not stable provider APIs.** Selectors, streaming indicators, editor state management and navigation can change. Idle+stability is conservative but heuristic. Review diagnostics and keep manual mode when compatibility is uncertain.
4. **Closed Shadow DOM and trusted clicks have limits.** They prevent direct script access to approval controls and synthetic click approvals. They do not prevent the host page from hiding/covering the widget or manipulating surrounding UI. They are not an OS-level trusted display.
5. **Local adversaries and races are outside the jail guarantee.** Host/Origin are browser-side boundary checks, not identity against local software that can forge headers. The token is the credential. A hostile process running as the same OS user can read local process/runtime state or race filesystem checks. The server is not designed to defend against a compromised local account.
6. **Approval and dedupe are in memory.** Restart rotates credentials and discards server previews/results. Across a crash/restart, inspect file/Git state before issuing a new mutation. At 5,000 request IDs, restart and reconnect deliberately.
7. **Output is intentionally disclosed when inserted/sent.** File contents stay local until copied, exported or inserted into the provider's editor. Automatic send delegates that disclosure. Existing user drafts are never automatically appended to or submitted by the loop.
8. **Session storage is not a universal secure-erasure guarantee.** Chrome session storage is browser managed. Manager logs prefer `/dev/shm` but fall back to `/tmp`; startup output contains the token. Shell logs, system swap, browser/OS crash dumps, clipboards, `.txt` exports, and provider chat histories are outside deletion guarantees.

Use Manual mode with project terminal toolchains disabled as the default. The Docker option is useful process isolation, not a claim of complete zero-trust execution.
