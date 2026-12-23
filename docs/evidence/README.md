# Live DSH Verification Evidence (`v3.2.1` & `v3.1.1`)

Permanent, archived logs and sanitized screenshots from isolated and real DeepSeek Harness (`dsh web`) verification runs.

## `v3.2.1` Minimalist Auto Verification (2026-12-23)

Captured in an isolated dark-theme `dsh web` (`0.2.0-rc.2`) instance with zero personal workspace paths (`1280×800`, headless Chrome):

| File | Size / Resolution | What It Proves |
| :--- | :--- | :--- |
| [`v321_conversation_auto_preview.png`](./v321_conversation_auto_preview.png) | 66,081 B · 1280×800 | **Clean `Auto` Dropdown & Zero Composer Clutter**: Multi-turn dark-mode Redis troubleshooting conversation (`72 tok/s · 缓存命中 88%`), native reasoning-effort dropdown open showing `Default` / `Auto ✓` / `Off` / `Low` / `High` / `Max`, and a completely clean composer toolbar with zero extra quick pill buttons or popovers |
| [`v321_plugin_cockpit.png`](./v321_plugin_cockpit.png) | 66,399 B · 1280×800 | **Streamlined Plugin Diagnostics Card**: `插件 → dsh-auto-thinking v3.2.1` with vector `assets/icon.svg`, `mode: inplace`, live telemetry refreshed immediately on mount (`路由轮次 3`, `KV 锁档次数 2`, `实测缓存命中率 87.8%` / `5,020 / 5,720`, est. saved `~7,200`), two toggles (`首轮锁档保缓存` ON, `审计日志` OFF), last 5 routing traces, and `刷新` / `清空会话锁档` — zero preset buttons and zero shortcut hints |

### Runtime & Contract Checks (`v3.2.1`)

1. **`GET dsh-auto-thinking/api` & `POST` validation**: `GET` returns `version: "3.2.1"`, `mode: "inplace"`, `config` keys strictly `["auditLog", "autoLabel", "defaultToAuto", "lockAfterFirstTurn"]` (no `preset`); `POST {"preset":"fast"}` returns HTTP `400`.
2. **Zero UI residue**: `composerCheck.badPill: []`, `dialogCount: 0`, `shortcutResidue.hasAutoThinkingShortcut: false`, `cockpitState.hasPresetUI: false`, `cockpitState.hasShortcutHints: false`, `privacyHit: false`.
3. **Live cross-model guard**: Switching from `deepseek-v4.1-flash` (`Auto`) to `no-effort-model` inside the same session sends neither `reasoning_effort` nor `thinking` and triggers zero `UNSUPPORTED_REASONING_EFFORT` errors (the automated click helper skipped the intermediate `single-effort-model` selection in this UI capture; both 1-effort and 0-effort `stale_auto_guard` paths are directly verified by `tests/repro-v301.test.mjs`).
4. **Live mount-refresh & on-demand polling verified**: `dsh/client.js` runs a single non-blocking startup probe without a global 30s background `ctx.effect` timer; `AutoThinkingCard` refreshes unconditionally on mount whenever `!store.getSnapshot().loading` (self-healing transient startup failures while keeping persistent `401`/`403`/`404` silent) and polls every 30s only while mounted (cleaned up on unmount).

---

## Live DSH Verification Evidence (`v3.1.1`)

Permanent, archived logs and sanitized screenshots (left 230px personal sidebar cropped out) from the 3-phase real DeepSeek Harness (`dsh web` + `@liustack/modlens` + untouched original `WorkBuddyBridge`) lifecycle verification run on 2026-12-18 with `KV_ROUTER_AUDIT_LOG=1`.

## Archived Artifacts

| File | What It Proves |
| :--- | :--- |
| [`dsh-live-lifecycle-v311.log`](./dsh-live-lifecycle-v311.log) | Verbatim JSONL audit trace across Phase 1 (enabled `auto_routed` + `purpose_passthrough`) and Phase 3 (re-enabled `auto_routed` + `manual_passthrough`), with `llm.registerAdapter` untouched |
| [`v311_phase1_enabled_auto.png`](./v311_phase1_enabled_auto.png) | **Phase 1 (Enabled)**: Original `DeepSeek V4.1 Flash (WorkBuddy)` using `Auto (KV-Aware)` replies `2` in 1s (`86%` cache hit, `targetEffort: "off"`, zero duplicate groups) |
| [`v311_phase2_disabled_dropdown.png`](./v311_phase2_disabled_dropdown.png) | **Phase 2 (Disabled — Dropdowns Intact)**: After disabling `dsh-auto-thinking`, all original providers (`WorkBuddy`, `DeepSeek 账号`, `Kimi For Coding`) and original dropdown options (`Default`, `Off`, `Low`, `High`, `Max`) remain intact (`Auto (KV-Aware)` cleanly removed) |
| [`v311_phase2_disabled_same_session.png`](./v311_phase2_disabled_same_session.png) | **Phase 2 (Disabled — Uninstall Residue Empirical Proof)**: Continuing the exact Phase 1 session without switching its persisted `auto` dropdown reproduces `UNSUPPORTED_REASONING_EFFORT: provider "workbuddy" model "deepseek-v4.1-flash" does not support reasoning effort "auto"` (proving DSH does NOT auto-fallback persisted session effort; switch dropdown back to `Default` or run `kv-router-reset`) |
| [`v311_phase2_disabled_normal_chat.png`](./v311_phase2_disabled_normal_chat.png) | **Phase 2 (Disabled — Normal New Chat Works)**: New chat defaults safely to `Low` and replies `6` in 1s (`86%` cache hit), proving original providers are unaffected after disable |
| [`v311_phase3_reenabled_auto.png`](./v311_phase3_reenabled_auto.png) | **Phase 3 (Re-Enabled)**: Re-enabling the plugin restores `Auto (KV-Aware)` cleanly with zero duplicate groups; the same session resumes cleanly (`4+4` → `8` on `Auto`, `5+5` → `10` on manual `Low`, `90%` cache hit) |
