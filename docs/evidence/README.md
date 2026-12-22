# Live DSH Verification Evidence (`v3.2.0` & `v3.1.1`)

Permanent, archived logs and sanitized screenshots from isolated and real DeepSeek Harness (`dsh web`) verification runs.

## `v3.2.0` Live UI & Cross-Model Verification (2026-12-23)

Captured in an isolated dark-theme `dsh web` (`0.2.0-rc.2`) instance with zero personal workspace paths (`1280×800`, headless Chrome):

| File | Size / Resolution | What It Proves |
| :--- | :--- | :--- |
| [`v320_conversation_auto_preview.png`](./v320_conversation_auto_preview.png) | 91,886 B · 1280×800 | **Composer Quick Pill & Clean `Auto` Label**: Multi-turn dark-mode conversation using native bracketless `Auto`, live composer popover (`Ctrl+Alt+E` / `Ctrl+Alt+Y`, 1/2/3 presets, one-click `Auto 已开启 · 切回默认`, Turn-1 lock toggle, reset locks, mini telemetry `轮次 2 · 命中 87.7% · 最近 Auto → off`) |
| [`v320_plugin_cockpit.png`](./v320_plugin_cockpit.png) | 70,479 B · 1280×800 | **Plugin Cockpit & Vector Icon**: Plugin detail page for `dsh-auto-thinking v3.2.0` with rendered `assets/icon.svg` (128×128), `mode: inplace`, shortcut hints, non-zero telemetry (`路由轮次 2`, `KV 锁档次数 1`, `实测缓存命中率 86.6%` / `3,100 / 3,580`, est. saved `~4,800`), presets, Turn-1 lock ON, audit log OFF by default, and recent traces (`session_first_turn_lock`, `short_simple_fast_0`) |
| [`v320_shortcuts_settings.png`](./v320_shortcuts_settings.png) | 65,717 B · 1280×800 | **Native Customizable Shortcuts**: `设置 → 编辑快捷键` lists `切换 Auto 思考预设` (`Ctrl + Alt + E`) and `打开/收起 Auto 思考快捷面板` (`Ctrl + Alt + Y`) with clickable keycap recording triggers |

### Cross-Model Anti-Crash Verification Summary (`v3.2.0`)

1. **Multi-effort model (`deepseek-v4.1-flash`, `Auto`)**: Two fast mock turns routed via `Auto → off` (`short_simple_fast_0`, then `session_first_turn_lock`), reaching `86.6%` observed cache hit rate (`3,100 / 3,580`); popover displays `Auto 已开启 · 切回默认`.
2. **Single-effort model (`single-effort-model`, `high` only)**: Switching inside the same session cleanly drops `Auto` (composer shows `Single Effort Model Default`), hides the popover's Auto toggle row (`hasAutoToggle: false`), sends zero `reasoning_effort: "auto"` upstream, and triggers zero `UNSUPPORTED_REASONING_EFFORT` errors.
3. **No-effort model (`no-effort-model`, no `reasoningEfforts`)**: Switching inside the same session keeps the popover's Auto toggle row hidden (`hasAutoToggle: false`), sends no `reasoning_effort` or `thinking` field upstream, and replies without error.
4. **Switch back to multi-effort (`deepseek-v4.1-flash`)**: Popover restores `为本会话开启 Auto` (`hasAutoToggle: true`) and completes cleanly with zero `UNSUPPORTED_REASONING_EFFORT` errors.
5. **Direct `stale_auto_guard` adapter check**: Calling wrapped `prepareCall(...).stream({ reasoningEffort: "auto" })` directly returns `high` for `single-effort-model` and deletes the `reasoningEffort` key (`hasKey: false`) for `no-effort-model`.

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
