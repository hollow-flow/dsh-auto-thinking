---
name: dsh-auto-thinking
description: KV-cache-aware adaptive reasoning-effort router and anti-overthinking kit for DeepSeek Harness (DSH), OpenAI GPT/o-series, Anthropic Claude, Google Gemini, DeepSeek, Kimi, Qwen, GLM, and custom APIs. Use when the user wants to stop overthinking latency, add an Auto effort level in DSH for configured API providers, probe upstream KV cache bucket isolation, or run the opt-in multi-protocol proxy.
---

# KV-Aware Adaptive Effort Router (v3.2.0)

Reduce overthinking latency on simple questions while protecting KV Prefix Cache hit rates via **lock-after-first-turn** routing — across DSH providers and 4 HTTP protocols, with strict opt-in semantics so manual effort choices are respected.

## Choose the Best Integration Path

### Path A: Native DSH Cordis Plugin (Live-Verified in DeepSeek Harness)
1. Install into the target DSH profile:
   - **`dsh web`**: `dsh plugin --profile web add github:hollow-flow/dsh-auto-thinking`
   - **DSH Desktop**: Plugins → Add Plugin → `github:hollow-flow/dsh-auto-thinking` (or local folder) → Enable & reload.
2. Behavior after reload (default **In-Place Mode**):
   - Reads DSH's internal `llm.adapters` `Map` and wraps eligible provider adapter instances' `resolveModel` / `prepareCall` / `stream` methods in memory (does **NOT** patch `llm.registerAdapter`, and never modifies external bridge files on disk such as `WorkBuddyBridge/server.mjs`). Adds clean **`Auto`** (customizable via `config.autoLabel`) directly into existing models with **ZERO duplicate `(Auto Effort)` groups** and **ZERO `@liustack/modlens` group duplication**.
   - Includes a cross-model stale `'auto'` crash guard in `prepareCall` for 0/1-effort models, zero-copy streaming usage telemetry (`recordOutcome` across both `inplace` and `sibling` modes, properly summing DSH `TokenUsage` `inputTokens + cacheReadTokens + cacheWriteTokens`), a composer quick pill + popover (`conversation.input.right`, single keys `1`/`2`/`3`/`R`/`Esc`, one-click session `Auto` toggle via optional `modelDirectories`), native customizable shortcuts (`auto-thinking.cycle-preset` `Ctrl+Shift+E` / `auto-thinking.toggle-panel` `Ctrl+Shift+Y`, Web Win/macOS `Ctrl+Alt+E`/`Ctrl+Alt+Y`, Linux omitted), plugin detail cockpit (`plugins.bundle.config`), and auth + loopback-socket fenced `/dsh-auto-thinking/api` (no `/thinking` slash command).
   - If a future DSH version hides `llm.adapters`, logs a warning and stays inactive instead of silently creating duplicate groups (explicit `mode: 'sibling'` required for separate groups).
   - Preserves each model's original `defaultEffort` (`defaultToAuto: false` by default) so `Default` / `Off` / `Low` / `High` / `Max` remain untouched. Selecting `Default` or any manual level passes the exact `options` object verbatim.
   - Auxiliary calls (`options.purpose` set, e.g. `session-title`, `compaction`) bypass routing cleanly, and literal `'auto'` is hard-gated from ever leaving DSH.
   - Audit logging is **OFF by default** (`auditLog: true` or `KV_ROUTER_AUDIT_LOG=1` opt-in, rotating at 5 MB to `~/.dsh/kv-router-dsh.log.1`).
   - **Before/after uninstalling**: Run `node bin/kv-router-reset.mjs --apply` to clean `reasoningEffort: auto` from `cordis.patch.yml`, and switch any previously-`Auto` chat session back to `Default` (DSH does not auto-fallback persisted `auto` sessions after plugin disable).

### Path B: Opt-In 4-Protocol Standalone Proxy (Default `STRICT_AUTO_MODE=1`)
Supports OpenAI Chat (`/v1/chat/completions`), OpenAI Responses (`/v1/responses`), Anthropic Messages (`/v1/messages`), and Google Gemini (`:generateContent` / `:streamGenerateContent`) with zero npm dependencies:
```sh
# Single upstream (STRICT_AUTO_MODE=1 by default — plain requests pass through byte-identically)
UPSTREAM_BASE_URL=https://api.openai.com/v1 PORT=18778 node src/standalone-proxy.mjs

# Multi-upstream gateway
UPSTREAMS_JSON='{"/openai":"https://api.openai.com/v1","/anthropic":"https://api.anthropic.com","/gemini":"https://generativelanguage.googleapis.com"}' PORT=18778 node src/standalone-proxy.mjs
```
- Opt into routing via `:auto` suffix (`gpt-5:auto`, `claude-sonnet-4-6:auto`), `x-kv-auto: 1`, or `?kvAuto=1`.
- Non-opted requests, explicit client manual effort/thinking params, unknown/non-reasoning models (`gpt-4o`), and invalid JSON bodies pass through untouched.
- Send `x-session-id` (or `prompt_cache_key` / `previous_response_id`) for strict per-session locking.
- OpenAI/Anthropic/Gemini/GLM/Qwen protocol adapters are verified against official API docs and offline unit/loopback tests (run `kv-probe` before relying on them against a new commercial key).

### Path C: Multi-Trial Alternating KV-Cache Bucket Probe
```sh
node bin/kv-probe.mjs --base-url https://your-provider/v1 --model your-model --api-key "$API_KEY" --repeats 3 --write-config src/adaptive-effort.json
```
- Tests **both** `low↔high` and `off↔on` transitions over `>= 3` alternating trials with fresh cold nonces.
- Anthropic probes place `cache_control` on `messages` (multi-turn prefix); OpenAI Chat reasoning probes use `max_completion_tokens`.
- On `cache_isolated_by_effort` upstreams, `Auto` wins via first-turn bucket accuracy + lock-after-first-turn zero cache thrash + bounded 2-error tool escalation (NOT mid-session downshifting).

## Companion Rules & Verification
1. Optionally merge `rules/AGENTS.md` into `~/.dsh/AGENTS.md` for concise simple replies.
2. Run `npm test` and verify all suites pass (`tests/v3-suite.test.mjs`, `tests/router.test.mjs`, `tests/repro-v301.test.mjs`).
3. Verify `GET http://127.0.0.1:18778/v1/adaptive` (proxy mode) or verify `Auto` at the top of the DSH effort selector, test the composer quick pill (`Ctrl+Shift+Y` / `Ctrl+Shift+E`), and optionally check `~/.dsh/kv-router-dsh.log` when `auditLog: true` (plugin mode).
