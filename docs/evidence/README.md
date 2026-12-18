# Live DSH Verification Evidence (`v3.1.1`)

Permanent, archived logs and sanitized screenshots (left 230px personal sidebar cropped out) from the 3-phase real DeepSeek Harness (`dsh web` + `@liustack/modlens` + untouched original `WorkBuddyBridge`) lifecycle verification run on 2026-12-18 with `KV_ROUTER_AUDIT_LOG=1`.

## Archived Artifacts

| File | What It Proves |
| :--- | :--- |
| [`dsh-live-lifecycle-v311.log`](./dsh-live-lifecycle-v311.log) | Verbatim JSONL audit trace across Phase 1 (enabled `auto_routed` + `purpose_passthrough`) and Phase 3 (re-enabled `auto_routed` + `manual_passthrough`), with `llm.registerAdapter` untouched |
| [`v311_phase1_enabled_auto.png`](./v311_phase1_enabled_auto.png) | **Phase 1 (Enabled)**: Original `DeepSeek V4.1 Flash (WorkBuddy)` using `Auto (KV-Aware)` replies `2` in 1s (`86%` cache hit, `targetEffort: "off"`, zero duplicate groups) |
| [`v311_phase2_disabled_dropdown.png`](./v311_phase2_disabled_dropdown.png) | **Phase 2 (Disabled — Dropdowns Intact)**: After disabling `kv-aware-effort-router`, all original providers (`WorkBuddy`, `DeepSeek 账号`, `Kimi For Coding`) and original dropdown options (`Default`, `Off`, `Low`, `High`, `Max`) remain intact (`Auto (KV-Aware)` cleanly removed) |
| [`v311_phase2_disabled_same_session.png`](./v311_phase2_disabled_same_session.png) | **Phase 2 (Disabled — Uninstall Residue Empirical Proof)**: Continuing the exact Phase 1 session without switching its persisted `auto` dropdown reproduces `UNSUPPORTED_REASONING_EFFORT: provider "workbuddy" model "deepseek-v4.1-flash" does not support reasoning effort "auto"` (proving DSH does NOT auto-fallback persisted session effort; switch dropdown back to `Default` or run `kv-router-reset`) |
| [`v311_phase2_disabled_normal_chat.png`](./v311_phase2_disabled_normal_chat.png) | **Phase 2 (Disabled — Normal New Chat Works)**: New chat defaults safely to `Low` and replies `6` in 1s (`86%` cache hit), proving original providers are unaffected after disable |
| [`v311_phase3_reenabled_auto.png`](./v311_phase3_reenabled_auto.png) | **Phase 3 (Re-Enabled)**: Re-enabling the plugin restores `Auto (KV-Aware)` cleanly with zero duplicate groups; the same session resumes cleanly (`4+4` → `8` on `Auto`, `5+5` → `10` on manual `Low`, `90%` cache hit) |
