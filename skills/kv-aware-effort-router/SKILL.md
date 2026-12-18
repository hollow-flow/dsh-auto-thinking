---
name: kv-aware-effort-router
description: Universal KV-cache-aware adaptive reasoning-effort router and anti-overthinking kit for DeepSeek Harness (DSH), OpenAI GPT/o-series, Anthropic Claude, Google Gemini, DeepSeek, Kimi, Qwen, and custom APIs. Use when the user wants to stop overthinking latency, add an Auto (KV-Aware) effort level in DSH for any API provider, probe upstream KV cache bucket isolation, or install/configure the zero-conflict multi-protocol proxy.
---

# KV-Aware Adaptive Effort Router (v3)

Eliminate 15–50s overthinking latency on simple questions while protecting **90%–99% KV Prefix Cache hit rates** on long agentic sessions — across **GPT, Claude, Gemini, DeepSeek, Kimi, Qwen, OpenRouter, and custom APIs**, with **zero conflict** against manual effort selection.

## Choose the Best Integration Path

### Path A: Native DSH Cordis Plugin (Recommended for DeepSeek Harness Desktop & `dsh web`)
Works automatically for **every provider configured in DSH** (OpenAI/GPT, Anthropic/Claude, Google/Gemini, DeepSeek Official, WorkBuddy, Kimi, custom relays) without running any external proxy:

1. Install the package into the user's DSH profile:
   - **DSH Desktop**: Plugins → Add Plugin → install `github:hollow-flow/kv-aware-effort-router` (or local folder / release `.tgz`) → Enable.
   - **`dsh web`**:
     ```sh
     dsh plugin --profile web add github:hollow-flow/kv-aware-effort-router
     ```
2. Reload DSH. Every provider with models supporting `>= 2` reasoning effort levels automatically gains a sibling **`<Provider> (Auto Effort)`** group in the model selector:
   - Select **`Auto (KV-Aware)`** (default on the wrapper) → adaptive routing + KV-cache bucket protection + automatic 2-error tool-chain escalation.
   - Select any concrete level (`off` / `low` / `medium` / `high` / `max`) → **100% strict passthrough**, zero conflict!
   - Original upstream providers remain completely untouched.

### Path B: Universal Multi-Protocol Standalone Proxy (Claude Code, Codex, Cursor, Cline, Custom DSH `baseURL`)
Supports all 4 major protocols with zero external npm dependencies:
- **OpenAI Chat Completions** (`/v1/chat/completions`) — GPT-5, o3, o4-mini, DeepSeek, Kimi, Qwen (`enable_thinking`), OpenRouter
- **OpenAI Responses API** (`/v1/responses`) — GPT-5, o3, o4-mini, Codex
- **Anthropic Messages API** (`/v1/messages`) — Claude Sonnet / Opus (`thinking.budget_tokens` & `output_config.effort`)
- **Google Gemini API** (`/v1beta/models/<model>:generateContent` & `:streamGenerateContent`) — Gemini 2.5 / 3.x

Start single-upstream or multi-upstream proxy:
```sh
# Single upstream (strict zero-conflict `:auto` suffix mode optional via STRICT_AUTO_MODE=1)
UPSTREAM_BASE_URL=https://api.openai.com/v1 PORT=18778 node src/standalone-proxy.mjs

# Multi-upstream unified gateway
UPSTREAMS_JSON='{"/openai":"https://api.openai.com/v1","/anthropic":"https://api.anthropic.com","/gemini":"https://generativelanguage.googleapis.com"}' PORT=18778 node src/standalone-proxy.mjs
```
- **Zero-conflict `:auto` isolation**: send `gpt-5:auto` or `claude-sonnet-4-6:auto` in JSON body (or `x-kv-auto: 1` / `?kvAuto=1` for Gemini URLs). With `STRICT_AUTO_MODE=1`, plain model IDs pass through byte-for-byte untouched.
- **Per-turn inline escape hatches** (priority #1): `#fast` (`none`), `#low`, `#deep` (`high`), `#max`.

### Path C: Empirically Probe Any Upstream's KV Cache Isolation (2 Seconds + Auto-Write Config)
Before enabling cross-effort downshifting on a new provider, verify empirically whether switching effort wipes its KV Prefix Cache and automatically write the safe profile into `adaptive-effort.json`:
```sh
node bin/kv-probe.mjs --base-url https://your-provider/v1 --model your-model --api-key "$API_KEY" --write-config src/adaptive-effort.json
```
- `cacheSafe: false` (`kvBucketIsolated: true`) → automatically locks `plannerExecutorMode: "off"` + `cacheProtectTokens: 24000`.
- `cacheSafe: true` (`kvBucketIsolated: false`) → automatically enables `plannerExecutorMode: "conservative"`.
- **Important**: On `cache_isolated_by_effort` upstreams, the value of `Auto` mode is **first-turn right-sizing + zero cache thrash + 2-error escalation**, NOT mid-session effort downshifting.

## Companion Anti-Overthink Behavior Rules
Copy `rules/AGENTS.md` to `~/.dsh/AGENTS.md` (or merge with existing workspace instructions) so simple queries also avoid 1,000-word filler essays:
- Answer-first sentence; ≤ 3 lines for simple factual/path/command lookups.
- Only enter full multi-section architectural planning for genuinely complex tasks.

## Verification Checklist
1. Run `npm test` — confirm **100% pass (0 failed)** across router, effort-map fuzzing, phase state machine, all 4 protocol adapters, proxy loopback E2E, and DSH plugin lifecycle tests.
2. Check live telemetry at `GET http://127.0.0.1:18778/v1/adaptive` (proxy mode) or verify `Auto (KV-Aware)` appears at the top of the effort picker in DSH (plugin mode).
