# Agent Auto-Install SOP (`dsh-auto-thinking v3.2.0`)

> Hand this file to your coding agent (**DSH / DeepSeek Harness**, Claude Code, Codex, Cursor, etc.). The agent will detect your local setup, back up any edited files first, install the best integration path, run the full offline verification suite, and report exact outputs back.

---

## Step 1: Detect Environment & Choose Path

1. **Path A — Native DSH Cordis Plugin (Recommended for DeepSeek Harness Desktop & `dsh web`)**:
   - Check if `~/.dsh/profiles/desktop` or `~/.dsh/profiles/web` exists.
   - Back up `<profile>/package.json` (`package.json.bak-<timestamp>`) before editing.
   - Install the plugin:
     - For `dsh web`: `dsh plugin --profile web add <repo-path-or-github:hollow-flow/dsh-auto-thinking>`
     - For DSH Desktop: install via **Plugins → Add Plugin** (`github:hollow-flow/dsh-auto-thinking` or local directory) or link into `~/.dsh/profiles/desktop/package.json` (`dependencies` + `dsh.profile.bundles`) and run DSH's `pnpm install --prefer-offline`.
   - **RECOMMENDED INSTALLATION**: Install from a release package / GitHub tag (e.g., `github:hollow-flow/dsh-auto-thinking#v3.2.0` or a release `.tgz` tarball), NOT via `link:` to a live development directory.
   - **CRITICAL SAFETY RULE**: Do **NOT** modify external bridge files on disk (such as `WorkBuddyBridge/server.mjs`, tokens, login/budget/TPD scripts) and do **NOT** overwrite existing providers or `defaultEffort`. Note transparently to the user that In-Place Mode wraps existing DSH adapter methods in memory and reads DSH's internal `llm.adapters` `Map` (without patching `llm.registerAdapter`).
   - Reload DSH and verify **zero duplicate `(Auto Effort)` groups** appear — instead, open the effort dropdown directly on the user's existing model (e.g., `WorkBuddy → DeepSeek V4.1 Flash (WorkBuddy)`) and confirm **`Auto`** appears alongside all original options (`Default` / `Off` / `Low` / `High` / `Max`), and the compact preset pill appears in the composer toolbar left of the model selector (popover/cycle-preset defaults: Desktop `Ctrl+Shift+Y` / `Ctrl+Shift+E`, macOS `⌘⇧Y` / `⌘⇧E`; Web `Ctrl+Alt+Y` / `Ctrl+Alt+E`, macOS `⌘⌥Y` / `⌘⌥E`; Linux defaults unassigned — customizable in **Settings → Shortcuts**).
   - **Before/after uninstalling**: Run `node bin/kv-router-reset.mjs --apply` to remove `reasoningEffort: auto` from `cordis.patch.yml`, and remind the user to switch any previously-`Auto` sessions back to `Default`.

2. **Path B — Opt-In 4-Protocol Standalone Proxy (`STRICT_AUTO_MODE=1` default)**:
   - Copy `src/adaptive-effort.example.json` to `src/adaptive-effort.json`.
   - Start `src/standalone-proxy.mjs` with `UPSTREAM_BASE_URL` or `UPSTREAMS_JSON`.
   - Note that `STRICT_AUTO_MODE=1` is enabled by default: clients opt in via `:auto` suffix, `x-kv-auto: 1`, or `?kvAuto=1`, while plain requests, explicit manual effort/thinking params, and non-reasoning models (`gpt-4o`) pass through untouched.
   - Run `node bin/kv-probe.mjs --base-url <URL> --model <MODEL> --api-key <KEY> --repeats 3 --write-config src/adaptive-effort.json` to empirically detect KV bucket isolation (`low↔high` and `off↔on`).

---

## Step 2: Companion Anti-Overthink Rules (Optional)

- Back up `~/.dsh/AGENTS.md` (if present) to `~/.dsh/AGENTS.md.bak-<timestamp>`.
- Merge `rules/AGENTS.md` into `~/.dsh/AGENTS.md`.

---

## Step 3: Mandatory Self-Test & Real-Runtime Verification

1. Run the offline test suite (zero API cost) and report the **verbatim** summary lines:
   ```bash
   npm test
   ```
   This executes `tests/v3-suite.test.mjs`, `tests/router.test.mjs`, and `tests/repro-v301.test.mjs`.
2. In Native DSH Plugin mode:
   - Confirm **`Auto`** appears in-place inside existing models' effort dropdowns (with **zero duplicate provider groups**), while `Default` and manual levels (`Off`/`Low`/`High`/`Max`) remain selectable.
   - Confirm the compact preset pill appears in `conversation.input.right` (left of the model selector) and both shortcuts (`auto-thinking.cycle-preset` / `auto-thinking.toggle-panel`) appear in **Settings → Shortcuts** (no `/thinking` slash command is registered).
   - Audit logging is OFF by default; to verify routing logs during setup, run with `KV_ROUTER_AUDIT_LOG=1` (or `auditLog: true`) and check `~/.dsh/kv-router-dsh.log` for `decorate_inplace` / `auto_routed` / `manual_passthrough`.
3. In Proxy mode:
   - Verify `GET http://127.0.0.1:<PORT>/v1/adaptive` returns `"ok": true, "version": "v3.2.0"`.
4. Report exact backup paths, modified files, and raw test output to the user.
