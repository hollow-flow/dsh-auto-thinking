# Changelog

All notable changes to `dsh-auto-thinking` are documented here.

## [3.2.1] - 2026-12-23

Minimalist regression release returning `Auto` to a pure zero-configuration automatic experience: removes redundant manual thinking presets (`fast`/`balanced`/`deep`), composer quick pill/popover, and global shortcuts while keeping all `v3.2.0` routing intelligence, cross-model guard, live KV telemetry, and `v3.1.1` safety red lines intact.

### Removed
- **Composer quick pill, popover & `react-dom` dependency (`dsh/client.js`)**: Removed `conversation.input.right` slot mounting, `createQuickButton`, Portal popover positioning (`computePopoverPosition`), `useSessionModelAutoState`, `modelDirectories`/`sessions` injection, and multi-instance panel focus state (`dsh/client.js` reduced from 2,053 lines to 645 lines).
- **Global shortcuts (`dsh/client.js`)**: Removed `shortcuts` injection, `SHORTCUT_IDS`, `buildShortcutCommands`, `filterDefaultsForHost`, `readShortcutHints`, `formatShortcutKeys`, and `createKeycap`.
- **Three-tier manual presets (`src/adaptive-effort.mjs`, `dsh/index.js`, `src/adaptive-effort.example.json`)**:
  - Removed `PRESETS`, `DEFAULTS.preset`, `resolvePresetConfig`, and `"preset"` in `adaptive-effort.example.json`. Legacy `adaptive-effort.json` files with a leftover `"preset"` field are safely ignored without error and do not override standard routing defaults (explicit low-level fields like `shortCodingEffort`/`deepEffort` continue to apply).
  - Removed `PRESETS` import/re-export and `config.preset` from `GET /dsh-auto-thinking/api`; `POST /dsh-auto-thinking/api` now returns HTTP `400` JSON error if `preset` is supplied (accepting only `lockAfterFirstTurn`, `auditLog`, and `action: 'clearSessions'`).
- **Plugin-page preset buttons & shortcut hints (`dsh/client.js`)**: `plugins.bundle.config` (`key: 'dsh-auto-thinking'`) now retains only the version/mode/provider header, 4-grid live KV telemetry (+ heuristic saved tokens), two troubleshooting toggles (`Lock after Turn 1`, `Audit log`), last 5 routing traces, and `Refresh` / `Clear Session Locks` buttons. `exports.__card` slimmed to `{ createDashboardCard, createStore, pickLabels }`.

### Changed
- **Version bumps & docs**: Updated `package.json`, `dsh/index.js`, `dsh/client.js`, `src/adaptive-effort.mjs`, `src/standalone-proxy.mjs`, `src/provider-adapters.mjs`, `bin/kv-router-reset.mjs`, `skills/dsh-auto-thinking/SKILL.md`, `docs/FOR_AGENT_INSTALL.md`, `README.md`, `README.zh-CN.md`, `screenshots.json`, and `docs/evidence/`.
- **Evidence refreshed**: Replaced the 3 `v320_*.png` screenshots with 2 `1280×800` dark-mode `v321_*.png` screenshots verifying clean composer bar + native `Auto` dropdown and streamlined plugin diagnostics card.
- **Test coverage**: **227/227** offline tests + **635** fuzz invariants (`148 + 28 + 51`).

## [3.2.0] - 2026-12-23

Flagship intelligence, UX, and observability upgrade with zero runtime dependencies, preserving all `v3.1.1` safety red lines (no `llm.registerAdapter` hook, no silent `sibling` fallback, audit log default OFF + 5 MB rotation).

### Added & Changed
- **Pure `Auto` label + cross-model stale `'auto'` crash guard (`dsh/index.js`)**:
  - Default dropdown label changed from `'Auto (KV-Aware)'` to clean **`'Auto'`** (customizable via optional `config.autoLabel`).
  - `kvInPlacePrepareCall` now wraps `call.stream` on 0/1-effort models so only stale `reasoningEffort: 'auto'` is sanitized to that model's non-`auto` `defaultEffort` (or deleted), while non-`auto` requests pass through verbatim (`===`, zero clone) — preventing `UNSUPPORTED_REASONING_EFFORT` when switching models inside an existing session.
- **Routing engine upgrades (`src/adaptive-effort.mjs`)**:
  - **Three-tier presets (`preset`)**: `'balanced'` (default), `'fast'` (`shortCodingEffort: 'none'`, `deepEffort: 'medium'`), `'deep'` (`shortSimpleEffort: 'none'`, `shortCodingEffort: 'medium'`, `deepEffort: 'high'`); explicit config fields always override preset defaults.
  - **Large-context Turn 1 deep breakout (`kv_long_init_deep`)**: Complex Turn 1 prompts (`score >= 3`) on large isolated-KV contexts route directly to `deepEffort` and lock there; simple Turn 1 prompts keep the safe `low` floor (`kv_long_init_low`).
  - **Human correction self-healing (`user_retry_escalate`)**: Short (`<= 160` char), unquoted, non-code, non-log follow-ups expressing retry/correction feedback (`不对`, `还是报错`, `still broken`, `didn't work`, `wrong answer`, etc.) inside non-large-isolated sessions locked at `none`/`low` automatically escalate once to `deepEffort` (bounded by `maxEscalationsPerSession`) and lock at the new tier.
  - **Zero-copy streaming usage side-channel & empirical KV learning (`src/adaptive-effort.mjs`, `dsh/index.js`)**: Wraps auto-routed async streams in both `inplace` and `sibling` modes without copying or modifying chunks (`yield chunk`), accurately handles DSH `TokenUsage` where `inputTokens` excludes `cacheReadTokens`/`cacheWriteTokens` (including `inputTokens: 0` full-hit chunks) alongside OpenAI, DeepSeek, Anthropic, and Gemini shapes via `recordOutcome(...)`, exposes `telemetry` in `snapshot()`, and sets `empiricallyShared: true` when `>= 2` cross-effort samples (`inputTokens >= 2048`) average `>= 0.6` hit rate.
- **Composer quick pill, popover & native customizable shortcuts (`dsh/client.js`, `assets/icon.svg`)**:
  - Removed the manual `/thinking` slash command and invalid `settings.plugin.item` slot; synchronously mounts into `conversation.input.right` (`order: 50`, immediately left of the model selector) and `plugins.bundle.config` (`key: 'dsh-auto-thinking'`) driven by a shared lightweight store.
  - Popover supports one-click `fast`/`balanced`/`deep` presets (single keys `1`/`2`/`3`), one-click per-session `Auto` toggle via optional `modelDirectories` (hidden on subagent/unsupported models), turn-1 lock toggle, clear session locks (`R`), `Esc`/outside-click close, and 1-line live telemetry.
  - Registers two native DSH shortcut commands editable in **Settings → Shortcuts**: `auto-thinking.cycle-preset` (`Ctrl+Shift+E` / `⌘⇧E` desktop, `Ctrl+Alt+E` / `⌘⌥E` web Win/macOS) and `auto-thinking.toggle-panel` (`Ctrl+Shift+Y` / `⌘⇧Y` desktop Win/macOS, `Ctrl+Alt+Y` / `⌘⌥Y` web Win/macOS; `desktop:linux` and `web:linux` omitted to pass DSH `bindingIssue` / `isWebBindingAllowed` validation).
  - Pre-checks active-profile defaults via `shortcuts.describeBinding` and cleans up via `scope.effect`; silently hides all UI (`return null`) when `/dsh-auto-thinking/api` returns 401/403/404 or fails.
- **Loopback-socket + DSH auth fence & same-ms hot reload (`dsh/index.js`, `src/adaptive-effort.mjs`)**:
  - `/dsh-auto-thinking/api` checks `connection.requestRejection(req)` (401/403) when exposed and enforces `req.socket.remoteAddress` loopback IP verification (blocking spoofed `Host: 127.0.0.1` over `--host 0.0.0.0`) alongside `Host`, `sec-fetch-site`, `Origin`, and 16 KB POST limits.
  - Added `router.reloadConfig()` invoked by `updateAdaptiveConfigFile` after atomic writes so same-byte-size, same-millisecond switches (`fast` ↔ `deep`) never hit stale `statSync` cache.
  - Added `assets/icon.svg` and updated `package.json` (`icon`, `exports["./client"]`, `dsh.client`, `files: ["assets", ...]`).
- **Version bumps & docs**: Updated `bin/kv-router-reset.mjs`, `src/standalone-proxy.mjs`, `src/provider-adapters.mjs`, `src/adaptive-effort.example.json`, `README.md`, `README.zh-CN.md`, `skills/dsh-auto-thinking/SKILL.md`, and `docs/FOR_AGENT_INSTALL.md`.
- **Test coverage**: **235/235** offline tests + **635** fuzz invariants (`156 + 28 + 51`).

## [3.1.1] - 2026-12-18

Independent audit hardening release addressing every finding from `review_v31.md`: reduced DSH runtime intrusion, honest technical disclosure, `gpt-5-pro` legality guard, audit log default-off + 5 MB rotation, real 3-phase disable/uninstall-residue/re-enable verification archived in `docs/evidence/`, and `kv-router-reset` cleanup utility.

### Changes
- **Removed `llm.registerAdapter` hook (`dsh/index.js`)**: No longer patches DSH's core `llm.registerAdapter` method (`llm.registerAdapter === origRegister` stays untouched). Late-mounted adapters are discovered cleanly through `llm/adapters-updated` + `sweep()`.
- **No silent fallback to `mode: 'sibling'`**: If a future DSH runtime does not expose `llm.adapters` as a `Map`, the plugin logs an explicit warning and stays `mode: 'inactive'` instead of silently spawning duplicate groups (users must opt into `mode: 'sibling'` explicitly).
- **Honest runtime disclosure**: Documentation now explicitly states that In-Place Mode wraps existing DSH adapter instances' `resolveModel` / `prepareCall` / `stream` methods in memory and reads DSH's internal `llm.adapters` `Map`, while never modifying external bridge scripts on disk (such as `WorkBuddyBridge/server.mjs`).
- **Uninstall / disable residue handling (`bin/kv-router-reset.mjs`)**:
  - Live-verified in DSH (`docs/evidence/v311_phase2_disabled_same_session.png`): disabling the plugin leaves all original providers and new chats intact, but resuming an *already-persisted* `Auto` session without switching its effort selector triggers `UNSUPPORTED_REASONING_EFFORT` (DSH does not auto-fallback).
  - Added `bin/kv-router-reset.mjs` (`--dry-run` / `--apply`) to back up and strip persisted `reasoningEffort: auto` from `~/.dsh/profiles/*/cordis.patch.yml`, and documented switching existing sessions back to `Default` before/after uninstall.
- **`gpt-5-pro` effort guard (`src/provider-adapters.mjs`)**: `gpt-5-pro` (and dated snapshots) now always map all logical tiers to `'high'` on both OpenAI Chat Completions and Responses API (never sending unsupported `low`/`minimal`/`none`/`xhigh`).
- **Audit logging OFF by default + 5 MB rotation (`dsh/index.js`)**: `auditLog` now defaults to `false` (eliminating per-request synchronous disk I/O); opt in via `auditLog: true` or `KV_ROUTER_AUDIT_LOG=1`, with automatic rotation to `kv-router-dsh.log.1` at 5 MB (`maxLogBytes`).
- **Archived live verification evidence (`docs/evidence/`)**: Permanently committed the verbatim 3-phase lifecycle log (`dsh-live-lifecycle-v311.log`) and sanitized screenshots.
- **Test coverage**: **216/216** offline tests + **635** fuzz invariants (`143 + 28 + 45`).

## [3.1.0] - 2026-12-18

**In-Place Mode (`mode: 'inplace'`, now default)** — injects **`Auto (KV-Aware)`** directly into every existing reasoning-capable DSH model with **zero duplicate provider groups**, **zero `@liustack/modlens` group duplication**, and **zero modification or conflict with WorkBuddyBridge / third-party bridge scripts**.

### Highlights
- **In-Place DSH Adapter Enhancement (Default)**:
  - Decorates existing & late-mounted DSH provider adapters (`resolveModel`, `prepareCall`, `stream`) in-place and intercepts future `llm.registerAdapter` calls — **no duplicate `<Provider> (Auto Effort)` groups** are created.
  - **Zero `@liustack/modlens` group explosion**: Because no `*-auto` provider IDs are registered, `@liustack/modlens` no longer creates extra `(Auto Effort) (modlens vision)` groups (verified live in DSH with `@liustack/modlens` mounted).
  - **Zero bridge-script conflict & original defaults preserved (`defaultToAuto: false`)**:
    - Never touches, patches, or hooks WorkBuddyBridge or any external bridge script, credentials, budget/TPD checks, headers, or `cordis.patch.yml` provider URLs.
    - Preserves every model's original `defaultEffort` (`Default` / `Provider default`, `Off`, `Low`, `High`, `Max` all remain intact); simply adds **`Auto (KV-Aware)`** to each routable model's dropdown.
    - Selecting `Default` (`undefined`) or any concrete manual level passes the exact `options` object verbatim (zero clone, zero router execution).
    - Hard-gated against literal `'auto'` leakage (`filterConcreteEfforts` + final `'auto' → undefined` safety gate), including on models whose upstream metadata natively declares `{ id: 'auto' }` and on auxiliary `options.purpose` calls (`session-title`, `compaction`).
  - **100% native `replayState` preservation**: Because the original adapter instance identity is unchanged in DSH `LlmRuntime`, native replay state works out of the box without source rewriting.
  - **Lifecycle & Concurrency Hardening** (verified by DeepSeek line-by-line code-diff review):
    - Anti-double-decoration guard (`KV_INPLACE_SYMBOL`) across HMR / duplicate plugin instances, with reference-identity-checked `restore()` and idempotent `deactivate()` that also refreshes UI catalogs (`llm/models-updated` + `llm.emitAdaptersUpdated()`).
    - `WeakSet`-based passthrough deduplication (`DISPATCHED_OPTIONS`) prevents duplicate `manual_passthrough` logs on both synchronous and lazy `async function*` `prepareCall → this.stream` adapters while preserving frozen `options` identity (`===`).
    - Shared multi-provider adapters (e.g., `PiAiAdapter` hosting `workbuddy` + `kimi-coding`) notify `llm/models-updated` for every eligible provider on both startup and late `llm/adapters-updated`.
    - Graceful capability fallback to `mode: 'sibling'` if a runtime does not expose `llm.adapters` as a `Map`; explicit `mode: 'sibling'` and `defaultToAuto: true` remain supported as opt-in config options.
- **Upgrade note from `v3.0.x`**: Separate `*-auto` provider groups are no longer created by default; simply select your original provider/model (e.g., `WorkBuddy → DeepSeek V4.1 Flash (WorkBuddy)`) and pick **`Auto (KV-Aware)`** in its reasoning effort dropdown.
- **Test coverage**: **213/213** offline unit/regression/concurrency tests + **635** effort-map fuzz invariants (`143 + 28 + 42`), plus live DSH Desktop & `dsh web` verification alongside untouched original `WorkBuddyBridge` and `@liustack/modlens`.

## [3.0.1] - 2026-12-18

Comprehensive audit-driven reliability release addressing all 7 critical findings (`R1`–`R7`), 11 hardening items (`Y1`–`Y11`), and a real-DSH late-mount provider discovery bug.

### Critical Fixes (`R1`–`R7`)
- **R1 — OpenAI Chat & Responses `none` fast-path no longer deletes `reasoning_effort`/`reasoning`**: Deleting the parameter caused GPT-5 / o3 / o4-mini to revert to OpenAI's default `medium` effort (slower instead of faster). Logical `none` now maps to `'none'` on GPT-5.1+, `'minimal'` on base GPT-5 / mini / nano, and `'low'` on `o1`/`o3`/`o4-mini`/`codex`.
- **R2 — Proxy defaults to `strictAutoMode=true`, never injects into unknown models, and respects all explicit client manual effort**:
  - `DEFAULTS.strictAutoMode` and `standalone-proxy.mjs` CLI/server now default to `true` (opt-in only via `:auto`, `x-kv-auto: 1`, `?kvAuto=1`, or `effort: 'auto'`).
  - Unrecognized/non-reasoning OpenAI-compatible models (`gpt-4o`, `gpt-4.1`, `kimi-k2-0905-preview`, etc.) resolve to dialect `'unknown'` and never receive injected `reasoning_effort` (and never receive unsupported `'max'`).
  - Explicit client `reasoning_effort`, `reasoning.effort`, `thinking` (`enabled`/`disabled`/`adaptive`/`budget_tokens`), `output_config.effort`, `enable_thinking`, and `generationConfig.thinkingConfig` pass through byte-identically (`mutated: false`).
- **R3 — True `lock-after-first-turn` primary strategy (`lockAfterFirstTurn: true`)**: Once Turn 1 selects a session's effort bucket, all subsequent turns stay locked regardless of token count (eliminating short-session `high → none → high` cache thrash), except explicit per-turn `#tag` overrides, bounded 2-error tool escalation, or opt-in conservative downshift on confirmed `cache_shared` upstreams.
- **R4 — Explicit session identity priority & hash-collision guard**: Prefers DSH `options.sessionId`, HTTP `x-session-id` / `x-conversation-id`, `body.prompt_cache_key`, and `body.previous_response_id` before falling back to content hashing. Fallback hash mode includes a message-length + `call_id` collision guard so two unrelated sessions sharing the same first prompt never share tool-error escalation counts.
- **R5 — DSH plugin now observes `options.system`, `options.tools`, `options.toolHistory`, `options.sessionId`, and bypasses auxiliary `options.purpose`**:
  - Prepends `options.system` and accounts for `options.tools` + `options.toolHistory` during token estimation and routing (so a 120k-char system prompt accurately estimates `>30k` tokens and enters `kv_long_init_low` / `kv_cache_sticky`).
  - Auxiliary requests where `options.purpose` is set (e.g., `session-title`, `compaction`) bypass routing completely without touching session state and sanitize `'auto'` to the upstream's default effort so upstream never receives literal `'auto'`.
- **R6 — Anthropic Claude mid-tool-chain thinking guard & output headroom reserve**:
  - Never turns `thinking` ON mid-tool-loop if the prior assistant `tool_use` turn lacks a leading `thinking` / `redacted_thinking` block; defers escalation cleanly to the next fresh user turn.
  - Reserves at least `1024` output tokens (`budget_tokens <= max_tokens - 1024`) instead of clamping to `max_tokens - 1`, and omits `thinking` when `max_tokens < 2048`.
- **R7 — Overhauled `kv-probe` methodology**:
  - Anthropic probe places `cache_control: { type: 'ephemeral' }` on `messages` (multi-turn conversation prefix), not only `system`.
  - Probes **both** `low ↔ high` (effort switch) and `off ↔ on` (thinking toggle), requiring both to be shared before declaring `cacheSafe: true`.
  - OpenAI Chat reasoning models (`o1`/`o3`/`o4`/`gpt-5`/`codex`) send `max_completion_tokens` instead of `max_tokens`.
  - Defaults to `repeats = 3` alternating trials (`A→A→B`, `B→B→A`, `A→A→B`) with fresh cold nonces and median aggregation.

### Additional Hardening (`Y1`–`Y11` & Live DSH Verification)
- **Y1**: Preserves outer `options.via` (`options.via ?? providerId`) in `dsh/index.js` and documents empirically verified `@liustack/modlens` coexistence behavior on text-only models.
- **Y2**: `providerInfo()` returns documented `{ id, name }` only; wrapper tracking uses module-level `Set` + `Symbol` without depending on undocumented `LlmProviderInfo.__kv` or private `llm.adapters`.
- **Y3**: Debounced (`sweepDebounceMs: 150`), self-mutation-guarded, incremental `llm/models-updated(providerId)` probing plus real-DSH late-mount fix (never permanently caches empty `listModels()` results on boot; listens to `settings/document-updated` and credential events).
- **Y4**: Tracks `DUPLICATE_ADAPTER` ownership in `claimedElsewhere` without corrupting `registrations`.
- **Y5**: Skips `thinkingConfig` injection on non-thinking Gemini models (`gemini-1.5-*`, `gemini-2.0-flash`); maps `gemini-3-pro` logical `none` to `'low'` (avoiding unsupported `'minimal'`).
- **Y6**: Anthropic thinking guard skips enabling thinking when `tool_choice` forces tool use (`any`/`tool`) and cleans incompatible `top_k`, `top_p`, and non-1 `temperature`.
- **Y7**: OpenAI Responses API treats `previous_response_id` as a continuation turn and tracks `resp_*` response IDs via a bounded LRU map in `standalone-proxy.mjs`.
- **Y8**: Standalone proxy passes invalid JSON bodies through verbatim (instead of 502), aborts upstream `fetch` on client disconnect, strips both `x-kv-auto` and `x-adaptive-bypass` before forwarding, and strips stale `content-length` on streaming/decompressed responses.
- **Y9**: Cold-start / TTL-expired mid-tool-chain recovery infers conservative effort from the initial user prompt with a `midRestartToolEffort` (`medium`) floor instead of silently dropping to `low`.
- **Y10**: Natural-language Chinese override phrases (`深度分析`, `认真分析`, etc.) ignore fenced code blocks, inline code, blockquotes, quoted substrings, and log lines.
- **Y11**: GLM-4.5+/5 and DeepSeek-V3.2 default to `thinking: { type: 'enabled' | 'disabled' }` instead of `enable_thinking`; fallback dialects never emit `'max'`.

## [3.0.0] - 2026-12-18
- Initial multi-protocol release (OpenAI Chat / Responses, Anthropic Messages, Google Gemini), native DSH Cordis plugin, and `kv-probe` CLI. Superseded by `3.0.1`.
