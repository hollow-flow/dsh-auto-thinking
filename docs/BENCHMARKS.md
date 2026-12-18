# Benchmarks & Engineering Notes

## 1. Key Upstream Finding: Effort-Bucketed KV Prefix Cache

Live probing against `deepseek-v4.1-flash` (`WorkBuddy` / OpenAI-compatible gateway) revealed two critical facts that govern the entire router design:

1. **Upstream KV Prefix Cache is strictly partitioned by `reasoning_effort` bucket**:
   * Same bucket (`low → low` or `none → none`): **89%–99% prefix cache hit rate**.
   * Cross bucket (`low → none` or `low → high`): **0% cache hit rate** (full prompt re-prefill).
2. **`reasoning_effort: "none"` works cleanly with tool calling**:
   * Returns `HTTP 200`, `0` hidden reasoning tokens, `~0.4–0.6s` TTFT, and valid structured `tool_calls`.

### Why Naive Per-Turn Routers Hurt Long Sessions
In real coding-agent sessions (often 100k–400k+ prompt tokens), a naive router that drops a simple follow-up (*"Looks good, what port is it on?"*) from `low` to `none` destroys 400k cached tokens — costing **~10s extra prefill latency** and **10–20× more input credits** just to save 30 thinking tokens.

**Our solution — Dual-Zone Routing**:
* **Short Zone (`estTokens < 24,000`)**: Classify per-turn via Guarded Simple Fast-Path + Weak-Scoring Classifier (`none` / `low` / `high`). Hysteresis is disabled below `1,500` tokens (no micro-session trap) and capped at 1 turn above `1,500` tokens for non-simple follow-ups.
* **Protected Zone (`estTokens ≥ 24,000`)**: On first takeover, cap runaway `max` once to `low`, then lock the session bucket for all subsequent turns regardless of message length or whether `tools` are attached.
* **Tool-Chain Lock**: Across intermediate `role: "tool"` turns, lock the active bucket; escalate to `high` only after 2 consecutive tool failures.

---

## 2. Adversarial Test Suite (28 / 28 Pass, 0 False Positives, 0 False Negatives)

Run locally in ~20 ms with zero API cost:

```bash
npm test
```

The suite covers:
* **T1–T9**: Core everyday queries, keyword-trap definitions (`deadlock`, `concurrency`, `config file`), 320-char translation (`≥ 280` char trap), math/QPS formula, PowerShell word-boundary regex, Windows atomic JSON write, and complex WebSocket protocol architecture.
* **S1–S8 (Looks Complex, Actually Simple)**: 8 adversarial queries loaded with engineering buzzwords (`distributed lock`, `refactor`, `Redis vs Memcached`, `backpressure`, code comment containing `deadlock` & `race condition` & `distributed refactor`) — **8/8 routed to `none`**.
* **C1–C8 (Looks Simple / Paraphrased, Actually Complex)**: 8 adversarial complex engineering prompts phrased *without* legacy exact keywords (offline sync with conflict merge + weak-network retry, concurrency model selection, order timeout scheduler, config center with schema + sequence diagram, stack trace, mathematical proof, inline numbered sharding refactor, SQL composite index optimization) — **8/8 routed to `high`**.
* **INC1–INC2 & T10 & Static-Prefix Key**: Incremental coding edits (`leading=false`, `flush()`), micro-session hysteresis break (`high → none`), and cross-turn `sessionKey v2` invariance under `<turn_context>` mutations.

---

## 3. End-to-End Live Verification Summary

### Simple & Adversarial-Simple Queries (Sent as `reasoning_effort: "max"`)
| ID | Prompt | Routed | TTFT | Total | Think Tok | Lines |
| :--- | :--- | :---: | ---: | ---: | ---: | ---: |
| T1 | 在吗 | `none` | 881 ms | 1,064 ms | 0 | 1 |
| T2 | 一句话解释什么是死锁 | `none` | **421 ms** | **733 ms** | 0 | 1 |
| T3 | 并发和并行有什么区别？ | `none` | **432 ms** | 1,282 ms | 0 | 2 |
| T4 | nginx 的默认配置文件在 Linux 哪个路径？ | `none` | 877 ms | 1,388 ms | 0 | **1** |
| T5 | 320-char English paragraph translation | `none` | 1,190 ms | 1,687 ms | 0 | 1 |
| S6 | Translate `// Prevent deadlock and race condition during distributed refactor` | `none` | **407 ms** | **654 ms** | 0 | 1 |
| T7 | PowerShell replace `\bfoo\b` without breaking `foobar` | `none` | 700 ms | 1,059 ms | 0 | 3 |

### Complex Engineering Prompts (No Degradation)
| ID | Prompt | Routed | Think Tok | Output Verification |
| :--- | :--- | :---: | ---: | :--- |
| T9 | WebSocket bridge protocol (reconnect + idempotency + backpressure) | `high` (`score=8`) | 686 | Full 4-layer orthogonal design (`seq/ack`, resume buffer, TTL/LRU idempotency, credit + token bucket) |
| C1 | Multi-device offline sync (paraphrased, zero legacy keywords) | `high` (`score=8`) | 1,377 | Field-level HLC + CRDT LWW + monotonic `seq` incremental `/sync` |

### Multi-Turn KV Cache Curve (Static `system` Prefix + Tail `<turn_context>`)
| Turn | Request | Route | Latency | Prompt Tok | Cached Tok | Hit Rate |
| :---: | :--- | :---: | ---: | ---: | ---: | :---: |
| R1 | Write minimal JS `throttle(fn, ms)` | `low` | 2,629 ms | 1,716 | 0 *(cold)* | 0% |
| R2 | Add `leading=false` support | `low` | 2,616 ms | 1,842 | 1,664 | **90%** |
| R3 | Add `cancel()` timer cleanup | `low` | **952 ms** | 2,004 | 1,792 | **89%** |
| R4 | Write 2 minimal boundary unit tests | `low` | 1,991 ms | 2,156 | 1,920 | **89%** |
| R5 | Mid-session simple lookup: *"Redis default port?"* | `none` | 1,007 ms | 2,313 | 0 *(bucket switch)* | 1 line (`6379`) |
| 37k C2 | 37k-token long session pure follow-up | `low` (sticky) | 1,470 ms | 37,378 | 37,120 | **99%** |
| 37k C3 | 37k-token long session tool step | `low` (sticky) | 1,790 ms | 37,698 | 37,248 | **99%** |
