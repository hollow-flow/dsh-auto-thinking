# Agent Auto-Install SOP (`kv-aware-effort-router v3`)

> Hand this file to your coding agent (**DSH / DeepSeek Harness**, Claude Code, Codex, Cursor, etc.). The agent will detect your local setup, back up any edited files first, install the best integration path, run the 165-test verification suite, and report back.

---

## Step 1: Detect Environment & Choose Path

Inspect the user's machine and choose the cleanest path:

1. **Path A — Native DSH Cordis Plugin (Best for DeepSeek Harness Desktop & `dsh web`, works for ALL configured APIs: GPT, Claude, Gemini, DeepSeek, Kimi, WorkBuddy, custom relays)**:
   - Check if `~/.dsh/profiles/desktop` or `~/.dsh/profiles/web` exists.
   - Install this repo as a DSH plugin:
     - For `dsh web`: `dsh plugin --profile web add <repo-path-or-github:hollow-flow/kv-aware-effort-router>`
     - For DSH Desktop: guide the user (or use DSH Plugin Manager) to add `<repo-path>` or `github:hollow-flow/kv-aware-effort-router` under **Plugins → Add Plugin**, then enable it.
   - Do **NOT** delete or overwrite the user's existing providers; the plugin mounts non-destructive `<Provider> (Auto Effort)` wrapper groups with `Auto (KV-Aware)` as the default alongside all original manual levels.

2. **Path B — WorkBuddyBridge Embedded Upgrade (Existing WorkBuddyBridge users)**:
   - If `%LOCALAPPDATA%\WorkBuddyBridge\server.mjs` exists, back up `server.mjs`, `adaptive-effort.mjs`, and `adaptive-effort.json` with a `.bak-<timestamp>` suffix first.
   - Copy `src/adaptive-effort.mjs`, `src/effort-map.mjs`, and `src/phase-router.mjs` into `%LOCALAPPDATA%\WorkBuddyBridge\`, preserve existing `adaptive-effort.json` (or copy `src/adaptive-effort.example.json`), and restart WorkBuddyBridge cleanly.

3. **Path C — Universal Multi-Protocol Standalone Proxy (Any OpenAI / Anthropic / Gemini / Custom Relay Client)**:
   - Copy `src/adaptive-effort.example.json` to `src/adaptive-effort.json`.
   - Start `src/standalone-proxy.mjs` with `UPSTREAM_BASE_URL` or `UPSTREAMS_JSON` (set `STRICT_AUTO_MODE=1` if you want `:auto` suffix isolation so plain model names pass through untouched).
   - Optionally run `node bin/kv-probe.mjs --base-url <URL> --model <MODEL> --api-key <KEY>` to empirically detect whether the upstream isolates KV Prefix Cache by effort bucket.

---

## Step 2: Install Companion Anti-Overthink Rules (Recommended)

- Back up `~/.dsh/AGENTS.md` (if present) to `~/.dsh/AGENTS.md.bak-<timestamp>`.
- Copy or merge `rules/AGENTS.md` into `~/.dsh/AGENTS.md` so simple factual queries stay concise (1–3 lines, answer-first) while complex tasks keep full engineering depth.

---

## Step 3: Mandatory Self-Test & Verification

1. Run the offline verification suite (zero API cost):
   ```bash
   npm test
   ```
   Confirm **100% pass (0 failed)** across both `tests/v3-suite.test.mjs` (137 tests + 635 effort-map fuzz invariants) and `tests/router.test.mjs` (28 adversarial tests).
2. If running in Proxy or WorkBuddyBridge mode, check:
   - `GET http://127.0.0.1:<PORT>/v1/adaptive` returns `"ok": true, "version": "v3"`.
3. If running in Native DSH Plugin mode, confirm in DSH that `<Provider> (Auto Effort)` appears with **`Auto (KV-Aware)`** at the top of the effort dropdown while original manual levels remain selectable.
4. Report exact backup paths, modified files, and test counts to the user.
