# kv-aware-effort-router (v3.0)

> **全模型零冲突 KV-Cache 感知自适应思考路由 + 四协议透明代理 + DSH 原生 Cordis 插件——完美适配 GPT-5/o3、Claude、Gemini、DeepSeek、Kimi、Qwen、GLM、OpenRouter 及任意自定义 API。**

<p align="center">
  <img src="https://img.shields.io/badge/Node.js-%E2%89%A518-339933?logo=node.js&logoColor=white" alt="Node.js >= 18" />
  <img src="https://img.shields.io/badge/%E7%AC%AC%E4%B8%89%E6%96%B9%E4%BE%9D%E8%B5%96-0-brightgreen" alt="零依赖" />
  <img src="https://img.shields.io/badge/%E5%85%A8%E9%87%8F%E5%8D%95%E6%B5%8B-165%2F165%20%2B%20635%20Fuzz-blue" alt="165/165 + 635 Fuzz" />
  <img src="https://img.shields.io/badge/KV%20Cache%20%E5%91%BD%E4%B8%AD%E7%8E%87-89%25--99%25-orange" alt="KV 缓存 89%-99%" />
  <img src="https://img.shields.io/badge/DSH%20%E6%8F%92%E4%BB%B6-%E5%8E%9F%E7%94%9F%20Cordis-purple" alt="DSH 原生插件" />
  <img src="https://img.shields.io/badge/License-MIT-lightgrey" alt="MIT" />
</p>

<p align="center">
  <a href="./README.md">English</a> | <b>简体中文</b> | <a href="./docs/BENCHMARKS.md">完整压测报告</a> | <a href="./docs/FOR_AGENT_INSTALL.md">交给你的 DSH 自动安装</a> | <a href="./skills/kv-aware-effort-router/SKILL.md">Agent Skill</a>
</p>

---

## v3 彻底解决了什么问题？

用 **DSH（DeepSeek Harness）**、Claude Code、Codex 接 **GPT / Claude / Gemini / DeepSeek / Kimi / 国产 API** 的同学都会遇到三大顽疾：

1. **简单问题疯狂过度思考**：问一句“Redis 默认端口多少”，客户端静态发 `high`/`max`，干等 **14~50 秒**、白烧 **2,000~10,900** 思考 token。
2. **乱切思考档位会把 KV Prefix Cache 炸回 0%**：实测（`bin/kv-probe.mjs` 2.2 秒可复现）DeepSeek V4.1 上游按思考档位严格隔离 KV 缓存——同桶命中 **91.5%**，跨桶瞬间掉到 **0%**！长会话里瞎切档比不切还慢、还贵 10 倍。
3. **手动选档 vs 自动路由打架**：以前由于 DSH 下拉框没有 `auto`，代理只能劫持全局 `high`/`low`，跟用户手点档位产生语义冲突。

**`kv-aware-effort-router v3` 用 0 第三方依赖纯 Node.js 一次根治**：
* 🔌 **原生 DSH Cordis 插件（`dsh/index.js`）**：装完自动发现 DSH 里**全部已配置 API 渠道**（GPT、Claude、Gemini、DeepSeek、Kimi、WorkBuddy、任意中转站），自动生成 `<渠道名> (Auto Effort)` 分组，在原生档位下拉框置顶注入 **`Auto (KV-Aware)`** 并保留全部原有手动档——**选 `Auto` 走智能路由，手点 `low`/`high`/`max`/`off` 100% 原样透传，彻底零冲突！**
* 🌐 **四协议通用透明代理（`src/standalone-proxy.mjs`）**：同时支持 **OpenAI Chat (`/v1/chat/completions`)**、**OpenAI Responses (`/v1/responses`，GPT-5/o3/Codex)**、**Anthropic Messages (`/v1/messages`，Claude)**、**Google Gemini (`:generateContent`/`:streamGenerateContent`)**，以及国产 `enable_thinking`（Qwen3/GLM/DeepSeek-V3.2）和冷启动模型对切换。
* 🧪 **2.2 秒真机 KV 分桶自动探针（`bin/kv-probe.mjs`）**：自带每轮随机冷前缀 nonce 防污染，实测任意上游 `cached_tokens` 命中率，自动告诉你该上游跨档清不清缓存并给出最优配置。
* 🛡️ **全协议参数合法性红线（零 HTTP 400）**：OpenAI `o3`/`gpt-5` 关思考删 `reasoning` 绝不发非法 `none`；Anthropic 关思考删 `thinking` 并强制 `1024 <= budget_tokens < max_tokens`、不动 `cache_control`；Gemini 2.5 Pro 最低钳制 `128`、Gemini 3 自动切 `thinkingLevel`、URL 完美消歧 `:auto` 与 `:generateContent`；`effort-map.mjs` 通过全 $2^7-1$ 子集 × 5 档 = **635 组 Fuzz 断言**，绝不触发 `UNSUPPORTED_REASONING_EFFORT`。

---

## 全模型 & 全协议适配矩阵

| 生态 / 模型系列 | DSH 原生插件 | 独立透明代理协议 | 参数映射与防 400 保护 |
| :--- | :---: | :--- | :--- |
| **OpenAI GPT-5 / o3 / o4-mini / Codex** | ✅ 自动包装 | `/v1/chat/completions` & `/v1/responses` | `none` 删字段绝不 400；`store:false` 自动保留 `reasoning.encrypted_content`；`max` 合法钳制 |
| **Anthropic Claude 3.7 / 4 / 4.5 / 4.6** | ✅ 自动包装 | `/v1/messages` | `none` 删 `thinking`；严格 `1024 <= budget_tokens < max_tokens`；自动清理冲突 `temperature`；白名单支持 `output_config.effort`；不动 `cache_control` |
| **Google Gemini 2.5 Flash / Pro / 3.x** | ✅ 自动包装 | `:generateContent` / `:streamGenerateContent` | 支持 `x-kv-auto: 1` / `?kvAuto=1` / `:auto` 路径消歧；2.5 Pro 最低 `128`；Gemini 3 自动用 `thinkingLevel` |
| **DeepSeek V4.1 Flash / Pro / WorkBuddy** | ✅ 自动包装 | `/v1/chat/completions` | 原生 `none/low/high/max`，0.4s 首字，89%–99% 缓存命中 |
| **Kimi K3.1 / MiniMax M3.1 / Step-5 / OpenRouter** | ✅ 自动包装 | `/v1/chat/completions` | 动态读取模型声明的 `efforts` 自动合法映射 + OpenRouter `reasoning.effort` 对象 |
| **Qwen3 / GLM-4.5 / GLM-5 / DeepSeek-V3.2** | ✅ 自动包装 | `/v1/chat/completions` | 自动切换 `enable_thinking: true/false` + `thinking_budget` |
| **DeepSeek 官方双模型（`chat` ↔ `reasoner`）** | ✅ 自动包装 | `/v1/chat/completions` | 默认关闭（防清缓存），`KV_ALLOW_MODEL_PAIR=1` 仅首轮冷启动切换，对话中途严格锁定 |

---

## 极速上手（任选一种）

### 方式 1：DSH 原生插件（推荐！GPT / Claude / Gemini / DeepSeek / 自定义 API 一装全通）

无需额外起代理、无需改 `cordis.patch.yml`：
* **DSH 桌面端**：打开 **插件 → 添加插件**，输入 `github:hollow-flow/kv-aware-effort-router`（或选择本机解压目录）安装并启用。
* **`dsh web` 命令行**：
  ```bash
  dsh plugin --profile web add github:hollow-flow/kv-aware-effort-router
  ```
* 启用后：
  * 每个具备多档思考能力的渠道都会多出一个 **`<渠道名> (Auto Effort)`** 分组；
  * 默认选中 **`Auto (KV-Aware)`** 自动智能调档；想手动控档直接在同一菜单点 `low`/`high`/`max`/`off`，**100% 原样透传、零冲突**；
  * 自动跳过 `modlens` 等其他包装插件，绝不套娃；完整保留 `replayState` 思考链；工具调用链按 `call_id` 去重，连错 2 次自动升 `high` 排错。

### 方式 2：四协议零依赖通用代理（适配任意客户端 / 中转站 / 独立 `baseURL`）

仅需 **Node.js ≥ 18**，零 `npm install`：
```bash
git clone https://github.com/hollow-flow/kv-aware-effort-router.git
cd kv-aware-effort-router

# 跑全量 165 条单测 + 635 组 effort 映射 Fuzz（零 API 费用）
npm test

# 单上游启动（开启 STRICT_AUTO_MODE=1 实现 `:auto` 后缀零冲突隔离）
STRICT_AUTO_MODE=1 UPSTREAM_BASE_URL=https://api.openai.com/v1 PORT=18778 node src/standalone-proxy.mjs

# 或单进程同时代理 OpenAI + Anthropic + Gemini 多上游
STRICT_AUTO_MODE=1 UPSTREAMS_JSON='{"/openai":"https://api.openai.com/v1","/anthropic":"https://api.anthropic.com","/gemini":"https://generativelanguage.googleapis.com"}' PORT=18778 node src/standalone-proxy.mjs
```
* **零冲突用法**：模型名写 `gpt-5:auto` / `claude-sonnet-4-6:auto`（Gemini 加 `x-kv-auto: 1` 或 `?kvAuto=1`）走自适应路由；不带 `:auto` 的普通模型名在 `STRICT_AUTO_MODE=1` 下**字节级原样透传**！
* 实时监控面板：`GET http://127.0.0.1:18778/v1/adaptive`

### 方式 3：2 秒实测你的 API 渠道跨档位清不清缓存（自动落地配置）

```bash
node bin/kv-probe.mjs \
  --base-url https://你的上游地址/v1 \
  --model 你的模型名 \
  --api-key "$API_KEY" \
  --write-config src/adaptive-effort.json
```
真机实测 DeepSeek V4.1 Flash（仅耗时 2.2 秒，连续两轮冷前缀复测一致）：
```text
RUN 1 (2190 ms): verdict=cache_isolated_by_effort cacheSafe=false same=91.15% (1792/1966) cross=0% (0/1965)
RUN 2 (2271 ms): verdict=cache_isolated_by_effort cacheSafe=false same=91.52% (1792/1958) cross=0% (0/1957)
```
> **重要提示**：加 `--write-config` 后探针结论会自动原子写入 `adaptive-effort.json` 并被路由热加载。在 `cache_isolated_by_effort`（按档位隔离缓存）的上游上，`Auto` 档的核心收益是 **“首轮定准档位 + 长会话零抖动保缓存 + 工具连错自动升档”**，而不是“中途切档省 token”（中途切档反而会清缓存）。

### 方式 4：直接交给你的 DSH / 编程 Agent 自动安装

把 [`docs/FOR_AGENT_INSTALL.md`](./docs/FOR_AGENT_INSTALL.md) 或 [`skills/kv-aware-effort-router/SKILL.md`](./skills/kv-aware-effort-router/SKILL.md) 交给你的 DSH 即可全自动检测、备份、部署并验收。

---

## 日常句内手动兜底标签（最高优先级）

在聊天内容里顺手敲标签即可只对**当前这一条**强行覆盖（正常聊天不敲标签不会触发）：

| 消息标签 | 强制档位 | 适用场景 |
| :--- | :---: | :--- |
| `#fast` / `#none` / `#极速` | `none` | 强制关闭思考，半秒直出 |
| `#low` | `low` | 轻度思考，常规改代码 |
| `#deep` / `#high` / `深度思考` | `high` | 强制深度架构/疑难排错 |
| `#max` / `极限推理` | `max` | 放行最大推理额度（自动合法钳制） |

*(HTTP 请求头 `x-adaptive-bypass: 1` 可完全绕过代理，字节级直通上游。)*

---

## 开源协议

[MIT](./LICENSE)
