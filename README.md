# kv-aware-effort-router (v3.0)

> **Universal KV-cache-aware adaptive reasoning-effort router, 4-protocol proxy, and native DeepSeek Harness (DSH) Cordis plugin — works with GPT-5/o3, Claude, Gemini, DeepSeek, Kimi, Qwen, GLM, OpenRouter & any custom API with zero manual/auto conflict.**

<p align="center">
  <img src="https://img.shields.io/badge/Node.js-%E2%89%A518-339933?logo=node.js&logoColor=white" alt="Node.js >= 18" />
  <img src="https://img.shields.io/badge/Dependencies-0-brightgreen" alt="Zero Dependencies" />
  <img src="https://img.shields.io/badge/Tests-165%2F165%20%2B%20635%20Fuzz-blue" alt="165/165 Tests + 635 Fuzz" />
  <img src="https://img.shields.io/badge/KV%20Cache%20Hit-89%25--99%25-orange" alt="KV Cache Hit 89%-99%" />
  <img src="https://img.shields.io/badge/DSH%20Plugin-Native%20Cordis-purple" alt="Native DSH Plugin" />
  <img src="https://img.shields.io/badge/License-MIT-lightgrey" alt="MIT License" />
</p>

<p align="center">
  <b>English</b> | <a href="./README.zh-CN.md">简体中文</a> | <a href="./docs/BENCHMARKS.md">Benchmarks</a> | <a href="./docs/FOR_AGENT_INSTALL.md">Auto-Install via Your Agent</a> | <a href="./skills/kv-aware-effort-router/SKILL.md">Agent Skill</a>
</p>

---

## Why This Exists

Modern reasoning models (**OpenAI GPT-5 / o3 / o4-mini**, **Anthropic Claude 4.5 / 4.6**, **Google Gemini 2.5 / 3**, **DeepSeek V4.1**, **Kimi K3.1**, **Qwen3 / GLM-5**) expose thinking-effort controls. In coding agents like **DSH (DeepSeek Harness)**, Claude Code, or Codex:

1. **Simple questions overthink for 14–50s**: Sending a static `high`/`max` effort burns **2,000–10,900 hidden thinking tokens** on *"What is Redis's default port?"*.
2. **Naive per-turn effort switching destroys KV Prefix Cache**: Empirical probing (`bin/kv-probe.mjs`) proves upstream engines like DeepSeek V4.1 partition **KV Prefix Cache strictly by reasoning-effort bucket** (`91.5%` same-bucket hit → **`0%`** cross-bucket hit!). Switching effort mid-session on a 300k-token coding context triggers a full re-prefill — slower and 10× pricier than not switching!
3. **Manual UI vs Auto-Router Conflict**: When a client UI only offers static `low / high / max`, blindly overriding requests conflicts with manual selection, while honoring static UI settings disables adaptive routing.

**`kv-aware-effort-router v3`** solves all three with **zero runtime dependencies**:
* 🔌 **Native DSH Cordis Plugin (`dsh/index.js`)**: Automatically wraps **every provider configured in DSH** (OpenAI/GPT, Claude, Gemini, DeepSeek, Kimi, WorkBuddy, custom relays) into a sibling **`<Provider> (Auto Effort)`** group with **`Auto (KV-Aware)`** prepended alongside all original manual levels — **100% zero conflict**!
* 🌐 **Universal 4-Protocol Transparent Proxy (`src/standalone-proxy.mjs`)**: Supports **OpenAI Chat (`/v1/chat/completions`)**, **OpenAI Responses (`/v1/responses`)**, **Anthropic Messages (`/v1/messages`)**, and **Google Gemini (`:generateContent` / `:streamGenerateContent`)**, plus Chinese `enable_thinking` & opt-in cold-start `model-pair` switching.
* 🧪 **2.2-Second Live KV-Cache Bucket Probe (`bin/kv-probe.mjs`)**: Empirically measures real `cached_tokens` hit rates (with per-run cold-prefix nonce isolation) to verify whether any upstream shares or isolates KV cache across effort levels.
* 🛡️ **Strict Parameter Legality (Zero HTTP 400s)**: Automatically omits `reasoning`/`reasoning_effort` for OpenAI `o3`/`gpt-5` on `none`, deletes Anthropic `thinking` on `none` & clamps `1024 <= budget_tokens < max_tokens`, clamps Gemini 2.5 Pro `thinkingBudget >= 128`, switches Gemini 3.x to `thinkingLevel`, and maps logical efforts onto any upstream's exact declared `reasoning.efforts` set (verified across all $2^7 - 1 = 127$ subsets × 5 tiers = **635 fuzz invariants**).

---

## Supported Providers & Protocols

| Ecosystem / Model Family | Native DSH Plugin | Standalone Proxy Protocol | Parameter Mapping & Legality Guard |
| :--- | :---: | :--- | :--- |
| **OpenAI GPT-5 / o3 / o4-mini / Codex** | ✅ Auto-wrapped | `/v1/chat/completions` & `/v1/responses` | Omits `reasoning` on `none` (zero 400), preserves `reasoning.encrypted_content` when `store: false`, clamps `max` → `high` |
| **Anthropic Claude 3.7 / 4 / 4.5 / 4.6** | ✅ Auto-wrapped | `/v1/messages` | Deletes `thinking` on `none`, clamps `1024 <= budget_tokens < max_tokens`, strips non-1 `temperature`, allowlisted `output_config.effort`, preserves `cache_control` untouched |
| **Google Gemini 2.5 Flash / 2.5 Pro / 3.x** | ✅ Auto-wrapped | `:generateContent` & `:streamGenerateContent` | Disambiguates `:auto` / `?kvAuto=1` / `x-kv-auto: 1` from `:generateContent`; 2.5 Flash `0`, 2.5 Pro `>= 128`, 3.x `thinkingLevel` |
| **DeepSeek V4.1 Flash / Pro / WorkBuddy** | ✅ Auto-wrapped | `/v1/chat/completions` | Native `none` / `low` / `high` / `max`, 0.4s TTFT simple path, 89%–99% KV cache hit |
| **Kimi K3.1 / MiniMax M3.1 / Step-5 / OpenRouter** | ✅ Auto-wrapped | `/v1/chat/completions` | Automatic `effort-map.mjs` clamp onto exact model effort set + OpenRouter `reasoning.effort` object |
| **Qwen3 / GLM-4.5 / GLM-5 / DeepSeek-V3.2** | ✅ Auto-wrapped | `/v1/chat/completions` | `enable_thinking: true/false` + `thinking_budget` |
| **DeepSeek Official (`chat` ↔ `reasoner`)** | ✅ Auto-wrapped | `/v1/chat/completions` | Opt-in (`KV_ALLOW_MODEL_PAIR=1`), cold-start Turn 1 ONLY (strictly locked mid-session) |

---

## Quick Start

### Option 1: Native DSH Cordis Plugin (Recommended for DeepSeek Harness Desktop & `dsh web`)

Works automatically for **GPT, Claude, Gemini, DeepSeek, Kimi, and every custom API** configured in DSH — no external proxy needed!

* **DSH Desktop**: Open **Plugins → Add Plugin**, install from `github:hollow-flow/kv-aware-effort-router` (or local cloned folder), and enable.
* **`dsh web`**:
  ```bash
  dsh plugin --profile web add github:hollow-flow/kv-aware-effort-router
  ```

After reload, every reasoning-capable provider gets a sibling **`<Provider> (Auto Effort)`** group:
* **`Auto (KV-Aware)`** (default): adaptive routing + KV-cache protection + 2-error `call_id`-deduped tool-chain escalation.
* **Any manual level (`off` / `low` / `medium` / `high` / `max`)**: **100% strict passthrough** (zero conflict).
* Original upstream providers stay completely untouched; skips `modlens` and own wrappers automatically (no double-wrapping).

### Option 2: Universal 4-Protocol Transparent Proxy (Any Agent / SDK / Custom `baseURL`)

Requires **Node.js ≥ 18**. Zero `npm install` needed!

```bash
git clone https://github.com/hollow-flow/kv-aware-effort-router.git
cd kv-aware-effort-router

# Run full offline test suite (165 tests + 635 effort-map fuzz invariants, 0 API cost)
npm test

# Single upstream with zero-conflict `:auto` suffix mode (STRICT_AUTO_MODE=1)
STRICT_AUTO_MODE=1 UPSTREAM_BASE_URL=https://api.openai.com/v1 PORT=18778 node src/standalone-proxy.mjs

# Or multi-upstream unified gateway (OpenAI + Anthropic + Gemini in one process)
STRICT_AUTO_MODE=1 UPSTREAMS_JSON='{"/openai":"https://api.openai.com/v1","/anthropic":"https://api.anthropic.com","/gemini":"https://generativelanguage.googleapis.com"}' PORT=18778 node src/standalone-proxy.mjs
```

* **Zero-conflict `:auto` routing**: send `gpt-5:auto` or `claude-sonnet-4-6:auto` in JSON body (or `x-kv-auto: 1` / `?kvAuto=1` for Gemini). Plain model names pass through **byte-for-byte untouched** under `STRICT_AUTO_MODE=1`.
* **Live telemetry**: `GET http://127.0.0.1:18778/v1/adaptive`

### Option 3: Probe Any Upstream's KV-Cache Isolation in 2 Seconds (Auto-Lands Config)

```bash
node bin/kv-probe.mjs \
  --base-url https://your-provider.com/v1 \
  --model your-model-id \
  --api-key "$API_KEY" \
  --write-config src/adaptive-effort.json
```

Live output on DeepSeek V4.1 Flash (`2.2s` total, cold-prefix nonce per run):
```json
{
  "verdict": "cache_isolated_by_effort",
  "cacheSafe": false,
  "kvBucketIsolated": true,
  "sameBucketHitRate": 0.9152,
  "crossBucketHitRate": 0
}
```
* `cacheSafe: false` → automatically writes `kvBucketIsolated: true, plannerExecutorMode: "off"` (hot-reloaded by router).
* `cacheSafe: true` → automatically writes `kvBucketIsolated: false, plannerExecutorMode: "conservative"` for gated one-way planner→executor downshift.
* **Key takeaway**: On `cache_isolated_by_effort` upstreams, the win of `Auto` mode is **accurate first-turn bucket selection + zero cache thrash + 2-error escalation** — NOT mid-session effort downshifting (which would wipe prefix cache).

### Option 4: Let Your Coding Agent Auto-Install It

Point DSH / Claude Code / Codex to [`skills/kv-aware-effort-router/SKILL.md`](./skills/kv-aware-effort-router/SKILL.md) or [`docs/FOR_AGENT_INSTALL.md`](./docs/FOR_AGENT_INSTALL.md).

---

## Measured Benchmarks (DeepSeek V4.1 Flash)

> Full methodology and benchmark tables in [`docs/BENCHMARKS.md`](./docs/BENCHMARKS.md).

| Scenario | Before (Static `max`/`high`) | After (`kv-aware-effort-router` + `AGENTS.md`) | Result |
| :--- | :--- | :--- | :--- |
| **"Explain deadlock in 1 sentence"** | `high` · 1.16s | `none` · **0.73s** (`421ms` TTFT · `0` think) | Zero false positive |
| **"Windows slow-boot troubleshooting"** | 14.33s (`11.35s` TTFT · 2,075 think) | `none` · **1.77s** (`0.38s` TTFT · `0` think) | **8.1× faster · 30× TTFT** |
| **"USB-C→DP vs HDMI 2.1"** | 17.59s (`14.28s` TTFT · 2,843 think) | `none` · **2.42s** (`0.60s` TTFT · `0` think) | **7.3× faster · 24× TTFT** |
| **37k-token long coding session** | Cross-bucket switch → **0%** cache | `low` (sticky) · **99%** cache (`37,248/37,698`) | ~1.5s latency, zero rebuild |
| **6-turn incremental coding (`R2–R4`)** | 0% cache (prefix drift) | `low` (sticky) · **89%–90%** cache | `R3` rewrite in **952ms** |
| **Live `kv-probe` (`low` → `high`)** | Unverified assumptions | `same=91.5%` → `cross=0%` in **2.2s** | Empirically verified isolation |

---

## Inline Per-Turn Overrides (Priority #1)

| Tag in Message | Forced Effort | Behavior |
| :--- | :---: | :--- |
| `#fast`, `#none`, `#极速` | `none` | Instant 0-think response for this turn |
| `#low` | `low` | Light reasoning for routine edits |
| `#deep`, `#high`, `深度思考` | `high` | Deep architecture / debugging |
| `#max`, `极限推理` | `max` | Maximum reasoning budget (clamped legally per provider) |

> Set HTTP header `x-adaptive-bypass: 1` to bypass routing completely with byte-for-byte passthrough.

---

## Architecture & Module Map

```text
dsh/index.js                       Native zero-dep DSH Cordis plugin (all providers -> Auto (KV-Aware))
cordis.patch.yml                   DSH bundle manifest
src/adaptive-effort.mjs            Core v3 KV-aware router (guarded fast-path + weak scoring + hysteresis)
src/effort-map.mjs                 Logical tier -> upstream-declared legal effort clamp (635 fuzz invariants)
src/phase-router.mjs               Unified tool-error normalizer + call_id dedup + gated phase state machine
src/provider-adapters.mjs          4-protocol adapter (OpenAI Chat / Responses / Anthropic / Gemini / Qwen / Model-Pair)
src/standalone-proxy.mjs           Multi-protocol, multi-upstream transparent HTTP proxy
src/kv-probe-core.mjs              Normalized usage parser + cold-nonce KV-bucket isolation analyzer
bin/kv-probe.mjs                   2-second empirical KV-cache probe CLI
skills/kv-aware-effort-router/     Standard Agent Skill (SKILL.md)
rules/AGENTS.md                    Companion prompt-layer anti-overthinking guidelines
tests/v3-suite.test.mjs            137 v3 unit, adversarial, plugin & HTTP loopback E2E tests (+ 635 fuzz)
tests/router.test.mjs              28 v2.1 adversarial regression tests
```

---

## License

[MIT](./LICENSE)
