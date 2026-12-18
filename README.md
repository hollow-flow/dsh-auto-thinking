# kv-aware-effort-router

> **Stop burning 18 seconds and 5,000 hidden thinking tokens on *"What port does Redis use?"* — without nuking your 400k-token KV Prefix Cache.**

<p align="center">
  <img src="https://img.shields.io/badge/Node.js-%E2%89%A518-339933?logo=node.js&logoColor=white" alt="Node.js >= 18" />
  <img src="https://img.shields.io/badge/Dependencies-0-brightgreen" alt="Zero Dependencies" />
  <img src="https://img.shields.io/badge/Adversarial%20Tests-28%2F28%20Pass-blue" alt="28/28 Tests" />
  <img src="https://img.shields.io/badge/KV%20Cache%20Hit-89%25--99%25-orange" alt="KV Cache Hit 89%-99%" />
  <img src="https://img.shields.io/badge/License-MIT-lightgrey" alt="MIT License" />
</p>

<p align="center">
  <b>English</b> | <a href="./README.zh-CN.md">简体中文</a> | <a href="./docs/BENCHMARKS.md">Benchmarks</a> | <a href="./docs/FOR_AGENT_INSTALL.md">Auto-Install via Your Agent</a>
</p>

---

## Why This Exists

Modern reasoning models (such as **DeepSeek V4.1 Flash** and other OpenAI-compatible reasoning endpoints) expose `reasoning_effort` (`none` / `low` / `high` / `max`). In coding agents like **DSH (DeepSeek Harness)**, clients frequently send a static `high` or `max` on *every single turn*:

* Simple lookups, translations, or 1-line command questions spend **14–50 seconds** generating **2,000–10,900 hidden thinking tokens**.
* Meanwhile, **naive per-turn adaptive routers actually make long sessions slower and more expensive**: upstream inference engines partition **KV Prefix Cache strictly by `reasoning_effort` bucket**. Switching from `low` → `none` on a 400k-token session wipes your prefix cache to **0%**, triggering a full re-prefill!
* Worse still, coding agents inject `<system-reminder>` and `AGENTS.md` blocks into `user` messages — causing keyword-based routers to falsely trigger `high` thinking because your *system rules* contain words like `"architecture"` or `"refactor"`.

**`kv-aware-effort-router`** solves all of this in **~450 lines of zero-dependency Node.js ESM** (0 ms routing latency, hot-reloaded JSON config, works as a standalone OpenAI-compatible proxy or embedded middleware).

---

## Highlights

* ⚡ **0.4s First Token on Everyday Queries**: Cuts simple Q&A latency from **14–18s → 0.7–2.4s** with `0` wasted thinking tokens.
* 🛡️ **KV-Cache Bucket Protection (`89%–99%` Hit Rate)**:
  * **Long contexts (`≥ 24k` est. tokens)**: Caps runaway `max` to `low` once and enforces **session-wide single-bucket stickiness** — never invalidates your prefix cache on short follow-ups.
  * **Multi-step tool chains**: Locks the active effort bucket across intermediate `role: "tool"` turns (escalating to `high` only after 2 consecutive tool failures).
* 🎯 **Guarded Fast-Path + Weak-Scoring Classifier (`28/28` Adversarial Suite)**:
  * **Zero false positives**: *"Explain deadlock in one sentence"*, *"Translate this comment: `// Prevent deadlock during distributed refactor`"*, or a 320-char translation stay at `none` (`0` think tokens).
  * **Zero false negatives**: Paraphrased complex architecture/protocol/sync designs with zero legacy keywords still score `≥ 3` and escalate cleanly to `high`.
* 🧹 **Agent-Framework Aware**: Strips `<system-reminder>`, `<available_skills>`, `<skill_content>`, `<compacted-summary>`, and `<turn_context>` before classifying prompts or hashing `sessionKey`.
* 🎛️ **Instant Inline Overrides**: Type `#fast`, `#low`, `#deep`, or `#max` anywhere in your message for highest-priority manual control.
* 🤖 **Agent-Executable Install SOP**: Includes [`docs/FOR_AGENT_INSTALL.md`](./docs/FOR_AGENT_INSTALL.md) so you can literally hand this repo to your own coding agent (DSH / Claude Code / Codex) and have it safely back up, patch, and verify your setup automatically.

---

## Measured Benchmarks (DeepSeek V4.1 Flash)

> Full methodology, raw metrics, and the 28-case adversarial test suite are documented in [`docs/BENCHMARKS.md`](./docs/BENCHMARKS.md).

### 1. Everyday Queries & False-Positive Traps (Before vs After)

| Scenario | Before (Static `max`/`high`) | After (`kv-aware-effort-router` + `AGENTS.md`) | Improvement |
| :--- | :--- | :--- | :--- |
| **"Explain deadlock in 1 sentence"** *(contains `deadlock`)* | `high` · 1.16s | `none` · **0.73s** (`421ms` TTFT · `0` think · 1 line) | **Zero false-positive** |
| **"Concurrency vs parallelism?"** *(contains `concurrency`)* | `high` · 2.17s · 4 lines | `none` · **1.28s** (`432ms` TTFT · `0` think · 2 lines) | **1.7× faster · 0 think** |
| **"Default nginx config path on Linux?"** | `low` · 1.47s · 7 lines | `none` · **1.39s** (`0` think · **1 line**) | **7 lines → 1 line** |
| **Translate code comment (`// Prevent deadlock & refactor`)** | `high` *(naive regex trap)* | `none` · **0.65s** (`407ms` TTFT · `0` think) | **0.4s TTFT · 0 think** |
| **Windows slow-boot troubleshooting advice** | 14.33s (`11.35s` TTFT · 2,075 think) | `none` · **1.77s** (`0.38s` TTFT · `0` think) | **8.1× faster · 30× TTFT** |
| **USB-C→DP vs HDMI 2.1 comparison** | 17.59s (`14.28s` TTFT · 2,843 think) | `none` · **2.42s** (`0.60s` TTFT · `0` think) | **7.3× faster · 24× TTFT** |

### 2. Complex Engineering & Multi-Turn KV Cache Protection

| Scenario | Route | KV Cache Hit | Thinking Tokens | Result |
| :--- | :--- | :---: | :---: | :--- |
| **WebSocket bridge protocol (reconnect + idempotency + backpressure)** | `high` (`score=8`) | — | 686 | Full 4-layer orthogonal design, zero regression |
| **Paraphrased multi-device offline sync (zero legacy keywords)** | `high` (`score=8`) | — | 1,377 | Full HLC + CRDT LWW + monotonic `seq` sync |
| **37k-token long session (follow-up Q&A & tool steps)** | `low` (sticky) | **99%** (`37,248/37,698`) | 32–83 | Preserves prefix cache; ~1.5s total latency |
| **6-turn incremental coding stream (`throttle` → `leading` → `cancel` → tests)** | `low` (sticky) | **89%–90%** (`R2–R4`) | 18–375 | `R3` complete rewrite in **952ms**, 0-byte prefix drift |

---

## Routing Architecture

```mermaid
flowchart TD
    Req["Incoming /v1/chat/completions"] --> Strip["Strip framework blocks\n(<system-reminder>, <turn_context>, etc.)"]
    Strip --> Tag{"Explicit user tag?\n#fast / #low / #deep / #max"}
    Tag -- Yes --> OutTag["Honor tag immediately\n(log cacheWarn if cross-bucket)"]
    Tag -- No --> Off{"Client sent\nreasoning_effort=none?"}
    Off -- Yes --> OutOff["none (client_off)"]
    Off -- No --> Tool{"Last message\nrole === 'tool'?"}
    Tool -- Yes --> ToolLock["Lock session bucket\n(escalate to high only on 2+ errors)"]
    Tool -- No --> Large{"estTokens >= 24k?"}
    Large -- Yes --> Sticky["Long-Session Sticky Bucket\n(cap runaway max -> low once, lock forever)"]
    Large -- No --> Guard{"Guarded Simple Fast-Path?\n(1-line def / lookup / pure translate\n& NO code-edit verbs / multi-artifacts)"}
    Guard -- Yes --> OutFast["none (0-think instant reply)"]
    Guard -- No --> Score["Weak-Scoring Classifier\n+3 stack trace | +2 system design\n+1..4 engineering constraints | +2 multi-req"]
    Score -->|"score >= 3"| OutHigh["high (deep reasoning)"]
    Score -->|"score == 2 or coding verb"| OutLow["low (balanced coding)"]
    Score -->|"score <= 1"| OutNone["none (fast)"]
    OutLow & OutNone --> Hyst{"1500 <= estTokens < 24k\n& non-simple follow-up?"}
    Hyst -- Yes --> Hold["Hold prior bucket (max 1 turn)"]
    Hyst -- No --> Final["Forward to upstream"]
```

---

## Quick Start

### Option 1: Standalone Transparent Proxy (Works with ANY OpenAI-Compatible Provider)

Requires **Node.js ≥ 18**. Zero `npm install` needed!

```bash
git clone https://github.com/hollow-flow/kv-aware-effort-router.git
cd kv-aware-effort-router

# Copy default config (hot-reloaded automatically on save)
cp src/adaptive-effort.example.json src/adaptive-effort.json

# Run the 28-case offline adversarial test suite (takes ~20ms, zero API cost)
npm test

# Start the transparent proxy (passes Authorization header through untouched)
UPSTREAM_BASE_URL=https://api.your-provider.com/v1 PORT=18778 node src/standalone-proxy.mjs
```

Point your client (DSH, OpenAI SDK, Cursor/Cline custom endpoint, etc.) to:
* Base URL: `http://127.0.0.1:18778/v1`
* Live telemetry endpoint: `GET http://127.0.0.1:18778/v1/adaptive`

### Option 2: Let Your Coding Agent Auto-Install It (Recommended for DSH / WorkBuddyBridge Users)

1. Download / unzip this repo anywhere on your machine (e.g. `D:\kv-aware-effort-router`).
2. Paste this single instruction to your **DSH** (or coding agent):

```text
Please read "D:\kv-aware-effort-router\docs\FOR_AGENT_INSTALL.md" and apply the full adaptive effort & anti-overthinking upgrade to my local DSH setup. Always back up modified files first, then run the included test suite and report the verification results.
```

### Option 3: Embed Directly in Your Own Node.js Proxy / Gateway

```js
import { createAdaptiveRouter } from './src/adaptive-effort.mjs'

const adaptive = createAdaptiveRouter('./src') // watches adaptive-effort.json with hot reload

// Inside your /v1/chat/completions handler:
const decision = adaptive.route(requestBody)
if (decision.effort && decision.effort !== 'auto') {
  upstreamBody.reasoning_effort = decision.effort
}
// Expose live diagnostics:
// app.get('/v1/adaptive', (req, res) => res.json(adaptive.snapshot()))
```

---

## Inline Manual Overrides

Override the router on any turn without touching config files:

| Tag in Message | Forced Effort | Use Case |
| :--- | :---: | :--- |
| `#fast`, `#none`, `#极速` | `none` | Instant 0-think response |
| `#low` | `low` | Light reasoning for routine edits |
| `#deep`, `#high`, `深度思考` | `high` | Deep architecture / debugging |
| `#max`, `极限推理` | `max` | Maximum reasoning budget |

> Set HTTP header `x-adaptive-bypass: 1` to bypass routing completely on benchmark or raw API calls.

---

## Configuration (`adaptive-effort.json` — Hot Reloaded)

```json
{
  "enabled": true,
  "models": ["deepseek-v4.1-flash"],
  "capMaxTo": "low",
  "shortSimpleEffort": "none",
  "shortCodingEffort": "low",
  "longSessionDefaultEffort": "low",
  "deepEffort": "high",
  "cacheProtectTokens": 24000,
  "hysteresisMinTokens": 1500,
  "shortMinHoldTurns": 2,
  "translateLowMinChars": 450,
  "adaptiveWhenClientSendsHighInShort": true,
  "adaptiveWhenClientSendsLowInShort": true
}
```

* Set `"models": []` to apply adaptive routing to **all** models passing through the proxy.
* Edit and save the JSON anytime — changes take effect on the very next request with **zero restart**.

---

## Bonus: Prompt-Layer Anti-Overthinking Rules (`rules/AGENTS.md`)

Routing alone removes hidden thinking latency, while [`rules/AGENTS.md`](./rules/AGENTS.md) removes bloated prose ("answer-first, ≤ 3 lines for simple lookups, zero filler openers/closers"). Drop it into `~/.dsh/AGENTS.md` (or your agent's global rules file) for the full effect.

---

## License

[MIT](./LICENSE)
