# kv-aware-effort-router (v3.0.1)

> **KV-Cache 感知自适应思考路由 + 默认严格显式触发四协议透明代理 + DSH 原生 Cordis 插件——适配 GPT-5/o3、Claude、Gemini、DeepSeek、Kimi、Qwen、GLM、OpenRouter 及自定义 API，显式区分自动档与手动档。**

<p align="center">
  <img src="https://img.shields.io/badge/Version-3.0.1-blue" alt="v3.0.1" />
  <img src="https://img.shields.io/badge/Node.js-%E2%89%A518-339933?logo=node.js&logoColor=white" alt="Node.js >= 18" />
  <img src="https://img.shields.io/badge/%E7%AC%AC%E4%B8%89%E6%96%B9%E4%BE%9D%E8%B5%96-0-brightgreen" alt="零依赖" />
  <img src="https://img.shields.io/badge/%E5%85%A8%E9%87%8F%E5%8D%95%E6%B5%8B-207%2F207%20%2B%20635%20Fuzz-blue" alt="207/207 + 635 Fuzz" />
  <img src="https://img.shields.io/badge/DSH%20%E6%8F%92%E4%BB%B6-%E7%9C%9F%E6%9C%BA%E5%AE%9E%E6%B5%8B%E9%80%9A%E8%BF%87-purple" alt="DSH 真机验证" />
  <img src="https://img.shields.io/badge/License-MIT-lightgrey" alt="MIT" />
</p>

<p align="center">
  <a href="./README.md">English</a> | <b>简体中文</b> | <a href="./CHANGELOG.md">更新日志</a> | <a href="./docs/BENCHMARKS.md">完整压测报告</a> | <a href="./docs/FOR_AGENT_INSTALL.md">交给你的 DSH 自动安装</a> | <a href="./skills/kv-aware-effort-router/SKILL.md">Agent Skill</a>
</p>

---

## v3.0.1 解决了什么问题？

1. **简单问题过度思考**：静态发 `high`/`max` 时，简单问答也会白烧数千思考 token、等待 14~50 秒。
2. **乱切思考档位导致 KV Prefix Cache 归零**：`bin/kv-probe.mjs --repeats 3` 交替实测证实，**DeepSeek V4.1 Flash**（`low↔high` 同桶 **91.48%** → 跨桶 **0%**；`off↔on` 同桶 **92.42%** → 跨桶 **0%**）与 **Step-5 Preview**（同桶 **98.41%** → 跨桶 **0%**）均按思考档位严格隔离 KV 缓存。
3. **显式隔离自动档与手动档（不破坏普通模型与手动参数）**：
   - **DSH 原生插件（`dsh/index.js`，已真机安装实测）**：为具备多档思考能力的渠道自动挂载 `<渠道名> (Auto Effort)` 分组，置顶提供 **`Auto (KV-Aware)`**；手选 `Off`/`Low`/`High`/`Max` 时直接透传不进路由；`session-title`/`compaction` 等辅助请求（带 `options.purpose`）自动跳过路由；真实读取 `options.system`、`options.tools`、`options.toolHistory` 与 `options.sessionId`。
   - **四协议独立代理（`src/standalone-proxy.mjs`）**：**默认开启 `STRICT_AUTO_MODE=1`**，仅当请求显式带 `:auto` 后缀、`x-kv-auto: 1`、`?kvAuto=1` 或 `effort: 'auto'` 时介入；普通非推理模型（如 `gpt-4o`）、客户端已显式传入的手动档位/思考预算以及非 JSON 请求体一律字节级原样透传（`Buffer.compare === 0`）。
   - **真正的首轮锁档（`lockAfterFirstTurn: true`）**：第 1 轮选定档位后，同一会话后续轮次全程锁定（不再出现短对话 `high → none → high` 反复切档炸缓存），仅显式 `#tag`、连续 2 次不同 `call_id` 工具失败升档或已实测为 `cache_shared` 的显式配置例外。

---

## 适配矩阵与验证范围说明

| 生态 / 模型系列 | DSH 原生插件 | 独立代理协议 | 关键参数与安全约束 | 验证范围（如实标注） |
| :--- | :---: | :--- | :--- | :--- |
| **DeepSeek V4.1 Flash / Pro / WorkBuddy** | ✅ 自动包装 | `/v1/chat/completions` | 原生 `none/low/high/max`，按 DSH 声明的 `efforts` 合法钳制 | ✅ **已真机验证**（实机 DSH 下拉框 + Auto/手动两轮工具对话 + `repeats=3` 实测 `91.5%→0%`） |
| **Step-5 / MiniMax M3.1 / Kimi K3.1** | ✅ 自动包装 | `/v1/chat/completions` | 自动映射合法档位；未知模型（`gpt-4o`、`kimi-k2` 等）绝不注入 `reasoning_effort` | ✅ Step-5（`98.4%→0%`）与 MiniMax（`6.1%`，无显著缓存）已实测；Kimi 因订阅权限返回 403 |
| **OpenAI GPT-5 / o3 / o4-mini / Codex** | ✅ 自动包装 | `/v1/chat/completions` & `/v1/responses` | `none` 映射为 `none`（GPT-5.1+）/ `minimal`（GPT-5 基础版）/ `low`（o1/o3/o4-mini/codex），绝不删字段回退 `medium`；`store:false` 保留 `reasoning.encrypted_content`；支持 `previous_response_id` 续轮 | ⚠️ 已按官方文档核对 + 单元测试/环回测试覆盖（本机无官方付费 Key，未直连实测） |
| **Anthropic Claude 3.7 / 4 / 4.5 / 4.6** | ✅ 自动包装 | `/v1/messages` | `none` 删 `thinking`；至少预留 `1024` 输出空间（`max_tokens - 1024`，`<2048` 时不开思考）；无思考起步的工具链中途禁止开思考（延迟到下一轮 user turn 生效）；强制 `tool_choice`（`any`/`tool`）时不开思考；清理冲突 `top_k`/`top_p`/非 1 `temperature`；不动 `cache_control` | ⚠️ 已按官方文档核对 + 单元测试/环回测试覆盖（本机无官方付费 Key，未直连实测） |
| **Google Gemini 2.5 / 3.x** | ✅ 自动包装 | `:generateContent` / `:streamGenerateContent` | 路径消歧 `:auto` / `?kvAuto=1` / `x-kv-auto: 1`；2.5 Pro 最低 `128`；3 Pro 将 `none` 钳制为 `low`（不发非法 `minimal`）；3 Flash 用 `minimal`；1.5/2.0-flash 不注入 `thinkingConfig` | ⚠️ 已按官方文档核对 + 单元测试/环回测试覆盖（未直连实测） |
| **GLM-4.5+ / GLM-5 / DeepSeek-V3.2 / Qwen3** | ✅ 自动包装 | `/v1/chat/completions` | GLM 与 DeepSeek-V3.2 使用 `thinking: { type: 'enabled' \| 'disabled' }`；Qwen3/QwQ 使用 `enable_thinking` + `thinking_budget` | ⚠️ 已按官方文档核对 + 单元测试覆盖 |

---

## 快速上手

### 方式 1：DSH 原生插件（推荐，已真机实测）

* **`dsh web`**：
  ```bash
  dsh plugin --profile web add github:hollow-flow/kv-aware-effort-router
  ```
* **DSH 桌面端**：通过 **插件 → 添加插件** 安装 `github:hollow-flow/kv-aware-effort-router`（或本地目录）并重启/重载。
* 启用后即可在模型列表中选择 `<渠道名> (Auto Effort)`，思考档位下拉框置顶出现 **`Auto (KV-Aware)`**；随时切换同菜单里的 `Off`/`Low`/`High`/`Max` 即直接原样透传。运行日志默认写入 `~/.dsh/kv-router-dsh.log`（仅记录非敏感路由元数据）。

### 方式 2：四协议透明代理（默认严格模式 `STRICT_AUTO_MODE=1`）

仅需 **Node.js ≥ 18**，零第三方依赖：
```bash
git clone https://github.com/hollow-flow/kv-aware-effort-router.git
cd kv-aware-effort-router

# 跑全量 207 条离线单测 + 635 组 effort 映射 Fuzz（零 API 费用）
npm test

# 单上游启动（默认 STRICT_AUTO_MODE=1，不带 :auto 字节级透传）
UPSTREAM_BASE_URL=https://api.openai.com/v1 PORT=18778 node src/standalone-proxy.mjs

# 或多上游网关
UPSTREAMS_JSON='{"/openai":"https://api.openai.com/v1","/anthropic":"https://api.anthropic.com","/gemini":"https://generativelanguage.googleapis.com"}' PORT=18778 node src/standalone-proxy.mjs
```

### 方式 3：多轮交替实测任意上游 KV 缓存隔离（`kv-probe`）

```bash
node bin/kv-probe.mjs \
  --base-url https://你的上游地址/v1 \
  --model 你的模型名 \
  --api-key "$API_KEY" \
  --repeats 3 \
  --write-config src/adaptive-effort.json
```

> 在 `cache_isolated_by_effort`（按档位隔离缓存）的上游上，`Auto` 档的核心收益是 **“首轮选准档位 + 首轮锁档保缓存 + 工具连错自动升档”**，而非中途切档省 token。

---

## 已知限制与共存说明

1. **与 `@liustack/modlens` 共存（已实机验证）**：本插件不会反向包装 `modlens-*`，且会保留外层 `options.via` 防止用量重复计数。但 `@liustack/modlens` 自身仅跳过 `modlens-` 前缀，因此对声明为纯文本的模型（如 `DeepSeek 账号` 下的 `DeepSeek-V4-Pro`），同时安装两个插件时 `modlens` 还会生成一个 `DeepSeek Account (Auto Effort) (modlens vision)` 分组（声明了 `input: [text, image]` 的 `WorkBuddy` / `Kimi` 不会出现额外分组）。如需隐藏该多余分组，可给 `modlens` 配 `discover: ['deepseek-account']`，或给本插件配 `excludeProviders: ['deepseek-account']`。
2. **代理模式会话隔离**：代理模式建议通过请求头 `x-session-id`（或 `prompt_cache_key` / `previous_response_id`）传入会话 ID；未传时退化为 `(provider, model, system, firstUser)` 哈希加消息长度碰撞保护。DSH 原生插件直接使用 DSH 官方的 `options.sessionId`。
3. **未直连实测的商业 API**：OpenAI / Anthropic / Gemini / GLM / Qwen 规则已按官方文档实现并通过离线单测与环回测试，建议接入新上游时先用 `kv-probe` 实测确认缓存行为。

---

## 句内单轮兜底标签（优先级 #1）

- `#fast` / `#none` / `#极速` → 逻辑 `none`（OpenAI 自动合法映射为 `none`/`minimal`/`low`）
- `#low` → `low`；`#deep` / `#high` → `high`；`#max` → `max`（按模型上限合法钳制）
- 中文自然语言触发词（如 `深度思考` / `认真分析` / `关闭思考`）仅在短首尾行（≤120 字、非引号、非日志行、非代码块内）生效，粘贴日志不会误触发。

---

## 开源协议

[MIT](./LICENSE)
