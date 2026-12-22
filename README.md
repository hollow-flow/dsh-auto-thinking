# dsh-auto-thinking (v3.2.0)

> **KV-cache-aware adaptive reasoning-effort router, opt-in 4-protocol proxy, and native in-place DeepSeek Harness (DSH) Cordis plugin — adds clean `Auto` directly to existing models with zero duplicate groups, live KV telemetry, composer quick pill + customizable shortcuts, zero-dep plugin dashboard, untouched bridge files on disk, and strict manual preservation.**

<p align="center">
  <img src="https://img.shields.io/badge/Version-3.2.0-blue" alt="v3.2.0" />
  <img src="https://img.shields.io/badge/Node.js-%E2%89%A518-339933?logo=node.js&logoColor=white" alt="Node.js >= 18" />
  <img src="https://img.shields.io/badge/Dependencies-0-brightgreen" alt="Zero Dependencies" />
  <img src="https://img.shields.io/badge/Tests-235%2F235%20%2B%20635%20Fuzz-blue" alt="235/235 Tests + 635 Fuzz" />
  <img src="https://img.shields.io/badge/DSH%20Plugin-3--Phase%20Live%20Verified-purple" alt="DSH 3-Phase Live Verified" />
  <img src="https://img.shields.io/badge/License-MIT-lightgrey" alt="MIT License" />
</p>

<p align="center">
  <b>English</b> | <a href="./README.zh-CN.md">简体中文</a> | <a href="./CHANGELOG.md">Changelog</a> | <a href="./docs/BENCHMARKS.md">Benchmarks</a> | <a href="./docs/FOR_AGENT_INSTALL.md">Auto-Install via Your Agent</a> | <a href="./skills/dsh-auto-thinking/SKILL.md">Agent Skill</a>
</p>

<p align="center">
  <img src="https://raw.githubusercontent.com/hollow-flow/dsh-auto-thinking/main/docs/evidence/v320_conversation_auto_preview.png" alt="dsh-auto-thinking v3.2.0 clean Auto dropdown and composer quick pill" width="100%" />
</p>
<table>
  <tr>
    <td width="50%" align="center">
      <img src="https://raw.githubusercontent.com/hollow-flow/dsh-auto-thinking/main/docs/evidence/v320_plugin_cockpit.png" alt="dsh-auto-thinking v3.2.0 plugin cockpit" width="100%" />
      <br /><sub>Plugin Cockpit (Live KV Telemetry &amp; Presets)</sub>
    </td>
    <td width="50%" align="center">
      <img src="https://raw.githubusercontent.com/hollow-flow/dsh-auto-thinking/main/docs/evidence/v320_shortcuts_settings.png" alt="dsh-auto-thinking v3.2.0 customizable shortcuts in Settings" width="100%" />
      <br /><sub>Customizable Shortcuts in Settings (Web Defaults Shown)</sub>
    </td>
  </tr>
</table>

---

## Why This Exists

Modern reasoning models expose thinking-effort controls. In coding agents like **DSH (DeepSeek Harness)**, Claude Code, or Codex:

1. **Simple questions overthink for 14–50s**: Sending a static `high`/`max` effort burns thousands of hidden thinking tokens on *"What is Redis's default port?"*.
2. **Naive mid-session effort switching destroys KV Prefix Cache**: Empirical multi-trial probing (`bin/kv-probe.mjs --repeats 3`, alternating `A→A→B` / `B→B→A`) proves upstreams like **DeepSeek V4.1 Flash** (`same=91.5%/92.4%` → **`cross=0%`**) and **Step-5 Preview** (`same=98.4%` → **`cross=0%`**) strictly partition KV Prefix Cache by reasoning effort across **both** `low↔high` and `off↔on` transitions.
3. **Manual UI vs Auto-Router Conflict**: Without explicit opt-in, an effort router overwrites manual user selections or injects unsupported parameters into non-reasoning models (such as `gpt-4o`).

**`dsh-auto-thinking v3.2.0`** solves these with **zero runtime dependencies**:
* 🔌 **Native In-Place DSH Cordis Plugin (`dsh/index.js`, default `mode: 'inplace'`)**: Adds clean **`Auto`** directly into each existing reasoning-capable model's dropdown (optional `config.autoLabel` override) with **ZERO duplicate provider groups**, **ZERO `@liustack/modlens` group duplication**, and **100% native `replayState` preservation**.
  * **How it works (honest runtime disclosure)**: Never modifies external bridge files on disk (`WorkBuddyBridge/server.mjs`, credentials, budget/TPD scripts) and **does not patch `llm.registerAdapter`**. Inside DSH's memory, it reads DSH's internal `llm.adapters` `Map`, wraps eligible provider adapter instances' `resolveModel` / `prepareCall` / `stream` methods, and refreshes UI catalogs via `llm/models-updated` / `llm.emitAdaptersUpdated()`. If a future DSH upgrade hides `llm.adapters`, the plugin logs a warning and stays **inactive** (never silently creates duplicate groups unless you explicitly set `mode: 'sibling'`).
  * **Cross-model crash guard**: If a session switches from `Auto` to a 0/1-effort model, `prepareCall` sanitizes only stale `reasoningEffort: 'auto'` to that model's non-`auto` `defaultEffort` (or deletes the field) while passing non-`auto` requests verbatim (`===`, zero clone) to prevent `UNSUPPORTED_REASONING_EFFORT`.
  * Preserves each model's original default effort (`defaultToAuto: false` by default) — `Default` (`Provider default`), `Off`, `Low`, `Medium`, `High`, and `Max` all remain intact.
  * Selecting `Default` or any concrete manual level passes the exact `options` object verbatim without calling the router.
  * Selecting **`Auto`** runs **lock-after-first-turn** adaptive routing (observing `options.system`, `options.tools`, `options.toolHistory`, and `options.sessionId`) and maps `'auto'` to one of that model's own declared concrete efforts before leaving DSH — literal `'auto'` never reaches WorkBuddyBridge or upstream APIs.
  * Auxiliary DSH requests (`options.purpose` set, e.g., `session-title`, `compaction`) bypass routing cleanly without forwarding literal `'auto'`.
  * Audit logging is **OFF by default** (`auditLog: true` or `KV_ROUTER_AUDIT_LOG=1` opt-in, with 5 MB rotation to `.log.1`). Historical v3.1.1 3-phase enable/disable/re-enable live evidence is archived in [`docs/evidence/`](./docs/evidence/).
* 🧠 **v3.2.0 Smart Routing Engine (`src/adaptive-effort.mjs`)**:
  * **Three presets (`preset`)**: `'balanced'` (default), `'fast'` (`shortCodingEffort: 'none'`, `deepEffort: 'medium'`), `'deep'` (`shortSimpleEffort: 'none'`, `shortCodingEffort: 'medium'`, `deepEffort: 'high'`); explicit field overrides always take precedence over preset values.
  * **Large-context Turn 1 deep breakout (`kv_long_init_deep`)**: On Turn 1 with large context (`>= cacheProtectTokens`), complex prompts (`score >= 3`) jump directly to `deepEffort` and lock there; simple prompts (`'好的'`, etc.) still keep the safe `low` floor (`kv_long_init_low`).
  * **Human correction self-healing (`user_retry_escalate`)**: On short (≤160 char), unquoted, non-code, non-log follow-ups expressing correction/retry (`不对`, `还是报错`, `still broken`, `didn't work`, `wrong answer`, etc.) inside non-large-isolated sessions locked at `none`/`low`, automatically escalates once to `deepEffort` (bounded by `maxEscalationsPerSession`) and locks at the new tier.
  * **Zero-copy streaming usage telemetry & empirical cache learning**: Wraps auto-routed streams (both `inplace` and `sibling` modes) without cloning or modifying any chunk (`yield chunk`), accurately handles DSH `TokenUsage` where `inputTokens` excludes `cacheReadTokens`/`cacheWriteTokens` (plus OpenAI, DeepSeek, Anthropic, Gemini shapes) via `recordOutcome`, reports `observedCacheHitRate` and heuristic `estimatedSavedReasoningTokens`, and marks `empiricallyShared: true` when `>= 2` cross-effort samples (`inputTokens >= 2048`) average `>= 0.6` cache hit rate.
* 🎛️ **Composer Quick Pill + Popover + Native Shortcuts + Control Cockpit (`dsh/client.js`, `assets/icon.svg`)**:
  * Synchronous zero-build, zero-dependency mounting into two real official DSH slots: `conversation.input.right` (compact quick pill & popover immediately left of the model selector) and `plugins.bundle.config` (full dashboard on the plugin detail page). No `/` slash command pollution.
  * Popover actions (single keys while open: `1`/`2`/`3` switch `fast`/`balanced`/`deep`, `R` clears session locks, `Esc`/outside click closes): 3-preset switcher, one-click current-session `Auto` toggle (via optional `modelDirectories`, hidden on subagent/unsupported models), turn-1 lock toggle, clear session locks, and 1-line live telemetry.
  * Native customizable shortcuts (editable in **Settings → Shortcuts**): `auto-thinking.cycle-preset` (Desktop: `Ctrl+Shift+E` / `⌘⇧E`; Web Win/macOS: `Ctrl+Alt+E` / `⌘⌥E`) and `auto-thinking.toggle-panel` (Desktop Win/macOS: `Ctrl+Shift+Y` / `⌘⇧Y`; Web Win/macOS: `Ctrl+Alt+Y` / `⌘⌥Y`; Linux defaults left unassigned to satisfy DSH's `bindingIssue` / `isWebBindingAllowed` rules).
  * Backed by `/dsh-auto-thinking/api` fenced by DSH `connection.requestRejection` (401/403 when present), real loopback `req.socket.remoteAddress`, `Host` (`127.0.0.1` / `localhost` / `[::1]`), `sec-fetch-site !== 'cross-site'`, matching `Origin`, and 16 KB POST limit; `dsh/client.js` silently hides on 401/403/404 or network failure.
* 🌐 **Opt-In 4-Protocol Proxy (`src/standalone-proxy.mjs`)**: Defaults to **`strictAutoMode = true`** — only requests explicitly opting in via `:auto` suffix, `x-kv-auto: 1`, `?kvAuto=1`, or `effort: 'auto'` are routed. Plain model requests, explicit manual effort/thinking payloads, unknown/non-reasoning models (`gpt-4o`, `gpt-4.1`, etc.), and invalid JSON bodies pass through untouched (`Buffer.compare === 0`).
* 🔒 **True `lock-after-first-turn` Primary Strategy**: Turn 1 picks the effort bucket; subsequent turns in the same session stay locked regardless of token count (preventing mid-session `high → none → high` cache thrash), unless overridden by an explicit `#tag`, a bounded 2-error tool escalation, or opt-in conservative downshift on a confirmed `cache_shared` upstream.
* 🧪 **Multi-Trial Alternating KV Probe (`bin/kv-probe.mjs`)**: Tests **both** `low↔high` and `off↔on` transitions over `≥3` alternating trials with fresh cold nonces, places Anthropic `cache_control` on `messages`, uses `max_completion_tokens` for OpenAI Chat reasoning models, and optionally writes the safe config via `--write-config`.

---

## Supported Providers, Parameter Rules & Verification Status

| Ecosystem / Model Family | Native DSH Plugin | Standalone Proxy Protocol | Parameter Mapping & Guards | Verification Status |
| :--- | :---: | :--- | :--- | :--- |
| **DeepSeek V4.1 Flash / Pro / WorkBuddy** | ✅ Auto-wrapped | `/v1/chat/completions` | Native `none` / `low` / `high` / `max`; `effort-map` clamps to declared DSH IDs | ✅ **Live verified** (DSH UI + Auto/Manual tool loops + `repeats=3` `kv-probe`: `91.5%→0%`) |
| **Step-5 / MiniMax M3.1 / Kimi K3.1** | ✅ Auto-wrapped | `/v1/chat/completions` | Clamps to model's declared effort set; unknown models (`gpt-4o`, `kimi-k2`) never get injected params | ✅ Step-5 (`98.4%→0%`) & MiniMax (`6.1%`, inconclusive) live-probed; Kimi live probe returned HTTP 403 (subscription) |
| **OpenAI GPT-5 / o3 / o4-mini / Codex** | ✅ Auto-wrapped | `/v1/chat/completions` & `/v1/responses` | `none` → `'none'` (GPT-5.1+), `'minimal'` (base GPT-5), `'low'` (o1/o3/o4-mini/codex) — never omits field; `gpt-5-pro` locked to `'high'` only; `store:false` preserves `reasoning.encrypted_content`; tracks `previous_response_id` | ⚠️ Spec-verified + unit & loopback tests (not live-billed against OpenAI API key) |
| **Anthropic Claude 3.7 / 4 / 4.5 / 4.6** | ✅ Auto-wrapped | `/v1/messages` | `none` deletes `thinking`; reserves ≥1024 output tokens (`max_tokens - 1024`, omits if `<2048`); never enables thinking mid-tool-loop without prior assistant `thinking` block (defers to next user turn); skips thinking on forced `tool_choice` (`any`/`tool`); strips `top_k`/`top_p`/non-1 `temperature`; never mutates `cache_control` | ⚠️ Spec-verified + unit & loopback tests (not live-billed against Anthropic API key) |
| **Google Gemini 2.5 / 3.x** | ✅ Auto-wrapped | `:generateContent` & `:streamGenerateContent` | Disambiguates `:auto` / `?kvAuto=1` / `x-kv-auto: 1` from `:generateContent`; 2.5 Pro `>=128`; 3 Pro clamps `none→low` (never `minimal`); 3 Flash uses `minimal`; skips non-thinking models (`1.5`/`2.0-flash`) | ⚠️ Spec-verified + unit & loopback tests (not live-billed against Gemini API key) |
| **GLM-4.5+ / GLM-5 / DeepSeek-V3.2 / Qwen3** | ✅ Auto-wrapped | `/v1/chat/completions` | GLM & DeepSeek-V3.2 use `thinking: { type: 'enabled' \| 'disabled' }`; Qwen3/QwQ use `enable_thinking` + `thinking_budget` | ⚠️ Spec-verified + unit tests |
| **DeepSeek Official (`chat` ↔ `reasoner`)** | ✅ Auto-wrapped | `/v1/chat/completions` | Opt-in (`KV_ALLOW_MODEL_PAIR=1`), cold-start Turn 1 ONLY | ⚠️ Unit tests |

---

## Quick Start

### Option 1: Native DSH Cordis Plugin (Recommended for DeepSeek Harness Desktop & `dsh web`)

* **`dsh web`**:
  ```bash
  dsh plugin --profile web add github:hollow-flow/dsh-auto-thinking
  ```
* **DSH Desktop**: Install via **Plugins → Add Plugin** (`github:hollow-flow/dsh-auto-thinking` or local directory) and reload.

After reload, **no duplicate provider groups** are created — simply stay on your existing model (e.g., `WorkBuddy → DeepSeek V4.1 Flash (WorkBuddy)`) and open its reasoning effort dropdown to see **`Auto`** alongside all original options (`Default` / `Off` / `Low` / `High` / `Max`). External bridge files on disk (`WorkBuddyBridge/server.mjs`), credentials, and original defaults remain untouched. Audit logging is OFF by default (`auditLog: true` or `KV_ROUTER_AUDIT_LOG=1` writes rotating 5 MB logs to `~/.dsh/kv-router-dsh.log`). Click the compact preset pill left of the model selector (or use the customizable shortcuts in **Settings → Shortcuts**: Desktop defaults `Ctrl+Shift+Y` / `Ctrl+Shift+E`, macOS `⌘⇧Y` / `⌘⇧E`; Web defaults `Ctrl+Alt+Y` / `Ctrl+Alt+E`, macOS `⌘⌥Y` / `⌘⌥E` — Linux defaults stay unassigned per DSH validation rules) or open the plugin detail page in DSH **Plugins** to monitor live cache telemetry, switch `fast` / `balanced` / `deep` presets, toggle session `Auto`, toggle turn-1 lock & audit logging, or clear session locks.

*(Optional plugin config: `autoLabel` to customize the `'Auto'` option label, `defaultToAuto: true` to make `Auto` default, `auditLog: true` + `maxLogBytes` for audit logs, `mode: 'sibling'` for explicit separate `<Provider> (Auto Effort)` groups, `excludeProviders` / `includeProviders` for provider filtering.)*

**Clean Uninstall / Disable**:
1. Run `node bin/kv-router-reset.mjs --dry-run` (then `--apply`) to back up and remove any `reasoningEffort: auto` from `~/.dsh/profiles/*/cordis.patch.yml`.
2. For any existing chat session that previously used `Auto`, switch its bottom-right effort selector back to `Default` (or `Off`/`Low`/`High`/`Max`) — DSH does not auto-fallback a persisted session's `auto` setting after the plugin is disabled (verified live in [`docs/evidence/v311_phase2_disabled_same_session.png`](./docs/evidence/v311_phase2_disabled_same_session.png)). New chats and all original providers remain intact automatically.

### Option 2: Opt-In 4-Protocol Transparent Proxy (Default `STRICT_AUTO_MODE=1`)

Requires **Node.js ≥ 18**, zero `npm install`:

```bash
git clone https://github.com/hollow-flow/dsh-auto-thinking.git
cd dsh-auto-thinking

# Run full offline suite (235 tests + 635 effort-map fuzz invariants, 0 API cost)
npm test

# Single upstream (STRICT_AUTO_MODE=1 is ON by default!)
UPSTREAM_BASE_URL=https://api.openai.com/v1 PORT=18778 node src/standalone-proxy.mjs

# Or multi-upstream unified gateway
UPSTREAMS_JSON='{"/openai":"https://api.openai.com/v1","/anthropic":"https://api.anthropic.com","/gemini":"https://generativelanguage.googleapis.com"}' PORT=18778 node src/standalone-proxy.mjs
```

* **Safe opt-in routing**: append `:auto` to model IDs (`gpt-5:auto`, `claude-sonnet-4-6:auto`) or pass `x-kv-auto: 1` / `?kvAuto=1`. Plain requests, explicit manual effort/thinking payloads, and non-reasoning models (`gpt-4o`) pass through byte-identically.
* **Session isolation in proxy mode**: pass `x-session-id` (or `prompt_cache_key` / `previous_response_id`) for exact session keys; otherwise falls back to content hash with a message-length collision guard.
* **Live telemetry**: `GET http://127.0.0.1:18778/v1/adaptive`

### Option 3: Empirical Multi-Trial KV-Cache Bucket Probe

```bash
node bin/kv-probe.mjs \
  --base-url https://your-provider.com/v1 \
  --model your-model-id \
  --api-key "$API_KEY" \
  --repeats 3 \
  --write-config src/adaptive-effort.json
```

Live results (`repeats=3` alternating order, testing both `low↔high` and `off↔on`):
* **DeepSeek V4.1 Flash**: `low↔high` median `same=91.48%` → `cross=0%`; `off↔on` median `same=92.42%` → `cross=0%` → **`cache_isolated_by_effort`** (`cacheSafe=false`).
* **Step-5 Preview**: `low↔high` median `same=98.41%` → `cross=0%`; `off↔on` median `same=98.36%` → `cross=0%` → **`cache_isolated_by_effort`** (`cacheSafe=false`).
* **MiniMax M3.1 Flash**: `same=6.14%` → `cross=6.14%` → **`inconclusive_no_cache_observed`** (`cacheSafe=false`, safely defaults to locked mode).

> On `cache_isolated_by_effort` upstreams, the win of `Auto` mode is **accurate first-turn bucket selection + lock-after-first-turn zero cache thrash + 2-error tool escalation**, NOT mid-session effort downshifting.

---

## Known Limitations & Coexistence

1. **Runtime adapter wrapping & DSH upgrades**: In-Place Mode wraps existing DSH provider adapter instances' `resolveModel` / `prepareCall` / `stream` methods in memory and reads DSH's internal `llm.adapters` `Map` (it does **not** patch `llm.registerAdapter` and never modifies external bridge files on disk). If a future DSH update renames or hides `llm.adapters`, the plugin logs a warning and stays inactive rather than silently creating duplicate groups; you can explicitly set `mode: 'sibling'` if needed.
2. **Coexistence with `@liustack/modlens` & external bridges (`WorkBuddyBridge`, etc.)**: In default **In-Place Mode (`v3.2.0`)**, no `*-auto` provider groups are created — baseline 3-phase coexistence (enable → disable → re-enable, archived in [`docs/evidence/`](./docs/evidence/) from v3.1.1) was verified live with `@liustack/modlens` and an untouched original `WorkBuddyBridge/server.mjs`.
3. **Disabling/uninstalling after selecting `Auto`**: Original providers and new chats keep working immediately after disable. However, resuming an *already-persisted* `Auto` session without switching its effort selector will trigger DSH's `UNSUPPORTED_REASONING_EFFORT` until you switch that session back to `Default`/`Low`/`High` (and run `node bin/kv-router-reset.mjs --apply` to clean `cordis.patch.yml`).
4. **Proxy mode without explicit session headers**: Without `x-session-id`, `prompt_cache_key`, or `previous_response_id`, session keys fall back to hashing `(provider, model, system, firstUser)` plus a message-length collision guard. Use the native DSH plugin (which reads `options.sessionId`) or send `x-session-id` for strict isolation.
5. **Vendor API verification scope**: Official OpenAI, Anthropic, Google Gemini, GLM, and Qwen rules are implemented against published API documentation and covered by offline unit/loopback tests, not live-billed API calls from this repo's CI. Run `kv-probe` and test on a non-production prompt before deploying on a new vendor endpoint.
6. **Anthropic adaptive thinking (`claude-4.7+`)**: `output_config.effort` + `thinking: { type: 'adaptive' }` is emitted only when `preferAnthropicOutputConfig` is enabled or the request already carries `output_config.effort`.

---

## Inline Per-Turn Overrides (Priority #1)

| Tag in Message | Forced Effort | Notes |
| :--- | :---: | :--- |
| `#fast`, `#none`, `#极速` | `none` | Per-turn override (mapped legally per provider, e.g., `minimal`/`low` on OpenAI) |
| `#low` | `low` | Light reasoning |
| `#deep`, `#high` | `high` | Deep architecture / debugging |
| `#max` | `max` | Maximum legal reasoning budget for the target model |

Natural-language triggers (`深度思考`, `认真分析`, `关闭思考`, etc.) are only matched on short (`≤120` char), unquoted, non-log first/last lines and ignore fenced code blocks and blockquotes.

*(HTTP header `x-adaptive-bypass: 1` bypasses the proxy byte-for-byte and is stripped before forwarding upstream.)*

---

## Architecture & Test Suite

```text
assets/icon.svg                    Minimalist vector icon for DSH plugin storefront
dsh/index.js                       Native zero-dep DSH Cordis plugin (inplace/sibling + loopback/auth API + usage side-channel)
dsh/client.js                      Zero-build, zero-dep composer quick pill, popover, shortcuts & plugin cockpit
cordis.patch.yml                   DSH bundle manifest (portable, zero absolute paths)
src/adaptive-effort.mjs            Core v3.2.0 router (presets, kv_long_init_deep, user_retry_escalate, telemetry)
src/effort-map.mjs                 Logical tier -> upstream-declared legal effort clamp (635 fuzz invariants)
src/phase-router.mjs               Unified tool-error normalizer + call_id dedup + gated phase state machine
src/provider-adapters.mjs          4-protocol adapter (OpenAI Chat/Responses, Anthropic, Gemini, GLM/Qwen/Model-Pair)
src/standalone-proxy.mjs           Opt-in multi-protocol HTTP proxy (abort on disconnect, invalid-JSON passthrough)
src/kv-probe-core.mjs              Multi-trial alternating KV probe (low<->high + off<->on, messages cache_control)
bin/kv-probe.mjs                   CLI wrapper with --repeats and --write-config
bin/kv-router-reset.mjs            Safe backup & cleanup helper for persisted reasoningEffort: auto
skills/dsh-auto-thinking/          Standard Agent Skill (SKILL.md)
rules/AGENTS.md                    Companion prompt-layer anti-overthinking guidelines
tests/v3-suite.test.mjs            156 unit, adversarial, plugin, client UI/shortcuts & HTTP loopback tests (+ 635 fuzz)
tests/router.test.mjs              28 classifier & lock-after-first-turn regression tests
tests/repro-v301.test.mjs          51 regression tests covering R1–R7, Y1–Y11, v3.1.x & v3.2.0 suites
```

---

## License

[MIT](./LICENSE)
