# dsh-auto-thinking (v3.2.0)

> **KV-Cache 感知自适应思考路由 + 默认严格显式触发四协议透明代理 + DSH 原生原位插件——直接给现有模型下拉框增加纯净 `Auto`（零重复分组、跨模型防崩、实时 KV 命中率自学习、输入栏快捷胶囊按钮/原生快捷键与零依赖可视化驾驶舱）。**

<p align="center">
  <img src="https://img.shields.io/badge/Version-3.2.0-blue" alt="v3.2.0" />
  <img src="https://img.shields.io/badge/Node.js-%E2%89%A518-339933?logo=node.js&logoColor=white" alt="Node.js >= 18" />
  <img src="https://img.shields.io/badge/%E7%AC%AC%E4%B8%89%E6%96%B9%E4%BE%9D%E8%B5%96-0-brightgreen" alt="零依赖" />
  <img src="https://img.shields.io/badge/%E5%85%A8%E9%87%8F%E5%8D%95%E6%B5%8B-235%2F235%20%2B%20635%20Fuzz-blue" alt="235/235 + 635 Fuzz" />
  <img src="https://img.shields.io/badge/DSH%20%E6%8F%92%E4%BB%B6-%E4%B8%89%E9%98%B6%E6%AE%B5%E7%9C%9F%E6%9C%BA%E5%AE%9E%E6%B5%8B%E9%80%9A%E8%BF%87-purple" alt="DSH 三阶段真机实测通过" />
  <img src="https://img.shields.io/badge/License-MIT-lightgrey" alt="MIT" />
</p>

<p align="center">
  <a href="./README.md">English</a> | <b>简体中文</b> | <a href="./CHANGELOG.md">更新日志</a> | <a href="./docs/BENCHMARKS.md">完整压测报告</a> | <a href="./docs/FOR_AGENT_INSTALL.md">交给你的 DSH 自动安装</a> | <a href="./skills/dsh-auto-thinking/SKILL.md">Agent Skill</a>
</p>

<p align="center">
  <img src="https://raw.githubusercontent.com/hollow-flow/dsh-auto-thinking/main/docs/evidence/v320_conversation_auto_preview.png" alt="dsh-auto-thinking v3.2.0 纯净 Auto 下拉框与输入栏快捷胶囊" width="100%" />
</p>
<table>
  <tr>
    <td width="50%" align="center">
      <img src="https://raw.githubusercontent.com/hollow-flow/dsh-auto-thinking/main/docs/evidence/v320_plugin_cockpit.png" alt="dsh-auto-thinking v3.2.0 插件详情页驾驶舱" width="100%" />
      <br /><sub>插件详情页驾驶舱（实时 KV 遥测与预设控制）</sub>
    </td>
    <td width="50%" align="center">
      <img src="https://raw.githubusercontent.com/hollow-flow/dsh-auto-thinking/main/docs/evidence/v320_shortcuts_settings.png" alt="dsh-auto-thinking v3.2.0 设置页自定义快捷键" width="100%" />
      <br /><sub>设置页自定义快捷键（图示为 Web 端默认键位）</sub>
    </td>
  </tr>
</table>

---

## v3.2.0 解决了什么问题？

1. **简单问题过度思考**：静态发 `high`/`max` 时，简单问答也会白烧数千思考 token、等待 14~50 秒。
2. **乱切思考档位导致 KV Prefix Cache 归零**：`bin/kv-probe.mjs --repeats 3` 交替实测证实，**DeepSeek V4.1 Flash**（`low↔high` 同桶 **91.48%** → 跨桶 **0%**；`off↔on` 同桶 **92.42%** → 跨桶 **0%**）与 **Step-5 Preview**（同桶 **98.41%** → 跨桶 **0%**）均按思考档位严格隔离 KV 缓存。
3. **DSH 原位极简 `Auto` + 在线智能路由升级（`v3.2.0` 默认）**：
   - **极简 `Auto` 下拉项 + 跨模型防崩护栏**：默认去除 `(KV-Aware)` 括号，恢复原生纯净 **`Auto`**（可通过 `config.autoLabel` 自定义覆盖）；同会话从 `Auto` 切到单档/无档模型时，自动清洗残留 `'auto'`（回退为该模型非 `'auto'` 的 `defaultEffort` 或删去字段），非 `'auto'` 请求 100% 原对象零克隆透传，彻底杜绝 `UNSUPPORTED_REASONING_EFFORT`。
   - **三大路由进化（`src/adaptive-effort.mjs`）**：
     - 三档预设 `preset: 'balanced' | 'fast' | 'deep'`（用户显式同名字段优先）；
     - 大上下文首轮深度破壁 `kv_long_init_deep`（首轮复杂任务 `score >= 3` 直上 `deepEffort` 并锁档，简单任务仍保底 `low` 不退化为 `off`）；
     - 人类纠错自愈升档 `user_retry_escalate`（短消息含 `不对/还是报错/still broken/didn't work/wrong answer` 等且排除代码块/引用/日志行时，在非大上下文隔离缓存会话内自动升档一次至 `deepEffort` 并锁档）。
   - **零拷贝流式 Usage 旁路遥测 + 在线 KV 命中率自学习**：`inplace` 与 `sibling` 模式均原引用直通 `yield chunk` 零阻塞，精确兼容 DSH `TokenUsage`（`inputTokens` 仅含未命中新增输入，自动累加 `cacheReadTokens`/`cacheWriteTokens`）及 OpenAI / DeepSeek / Anthropic / Gemini 字段；在 `snapshot().telemetry` 汇总 `observedCacheHitRate` 与 `estimatedSavedReasoningTokens`（明确标注为相对静态 `high` 的估算值），跨档样本 `>= 2` 且 `inputTokens >= 2048` 平均命中率 `>= 0.6` 时标记 `empiricallyShared: true`。
   - **输入栏快捷胶囊按钮 + 浮层面板 + 原生可自定义快捷键 + 驾驶舱（`dsh/client.js` + `assets/icon.svg`）**：不再占用 `/` 斜杠菜单，同步挂载至两个真实官方槽位——`conversation.input.right`（模型选择器左侧紧凑胶囊按钮 + 一键浮层，打开期间支持单键 `1`/`2`/`3` 切预设、`R` 清锁档、`Esc`/外部点击关闭，并支持一键开启/切回当前会话 `Auto` 档位）与 `plugins.bundle.config`（插件详情页完整四宫格遥测与配置驾驶舱）。注册两条原生快捷键（可在 **设置 → 快捷键** 自由改键）：`auto-thinking.cycle-preset`（Desktop: `Ctrl+Shift+E` / `⌘⇧E`；Web Win/macOS: `Ctrl+Alt+E` / `⌘⌥E`）与 `auto-thinking.toggle-panel`（Desktop Win/macOS: `Ctrl+Shift+Y` / `⌘⇧Y`；Web Win/macOS: `Ctrl+Alt+Y` / `⌘⌥Y`；Linux 默认留空以符合 DSH 保留键/Web 白名单校验）。后端 `/dsh-auto-thinking/api` 强制校验 DSH `connection.requestRejection`（401/403）、真实回环套接字 `req.socket.remoteAddress`、`Host`/`Origin`/`sec-fetch-site` 与 16KB 体积上限；客户端遇 401/403/404 或网络失败静默隐身。
   - **实现边界如实披露**：绝不修改磁盘上的外部桥接脚本（`WorkBuddyBridge/server.mjs`、token、余额/TPD 逻辑）且**不改写 `llm.registerAdapter`**；但在 DSH 进程内存中，原位模式会读取 DSH 内部私有字段 `llm.adapters`（`Map`）并在运行时包装已有 provider adapter 实例的 `resolveModel` / `prepareCall` / `stream` 方法。若未来 DSH 升级隐藏了 `llm.adapters`，插件会打 `warn` 日志并**保持不生效**（不会静默冒出重复分组），除非用户显式配置 `mode: 'sibling'`。
   - **严格保留原默认与手动档**：默认 `defaultToAuto: false`；审计日志**默认关闭**（开启需 `auditLog: true` 或 `KV_ROUTER_AUDIT_LOG=1`，单文件超 5 MB 自动轮转）。v3.1.1 三阶段启用→禁用→重启用真机实测证据归档于 [`docs/evidence/`](./docs/evidence/)。
   - **四协议独立代理（`src/standalone-proxy.mjs`）**：**默认开启 `STRICT_AUTO_MODE=1`**，`gpt-5-pro` 强制仅发合法的 `high`。

---

## 适配矩阵与验证范围说明

| 生态 / 模型系列 | DSH 原生插件 | 独立代理协议 | 关键参数与安全约束 | 验证范围（如实标注） |
| :--- | :---: | :--- | :--- | :--- |
| **DeepSeek V4.1 Flash / Pro / WorkBuddy** | ✅ 自动包装 | `/v1/chat/completions` | 原生 `none/low/high/max`，按 DSH 声明的 `efforts` 合法钳制 | ✅ **已真机验证**（实机 DSH 下拉框 + Auto/手动两轮工具对话 + `repeats=3` 实测 `91.5%→0%`） |
| **Step-5 / MiniMax M3.1 / Kimi K3.1** | ✅ 自动包装 | `/v1/chat/completions` | 自动映射合法档位；未知模型（`gpt-4o`、`kimi-k2` 等）绝不注入 `reasoning_effort` | ✅ Step-5（`98.4%→0%`）与 MiniMax（`6.1%`，无显著缓存）已实测；Kimi 因订阅权限返回 403 |
| **OpenAI GPT-5 / o3 / o4-mini / Codex** | ✅ 自动包装 | `/v1/chat/completions` & `/v1/responses` | `none` 映射为 `none`（GPT-5.1+）/ `minimal`（GPT-5 基础版）/ `low`（o1/o3/o4-mini/codex），绝不删字段回退 `medium`；`gpt-5-pro` 强制仅发 `high`；`store:false` 保留 `reasoning.encrypted_content`；支持 `previous_response_id` 续轮 | ⚠️ 已按官方文档核对 + 单元测试/环回测试覆盖（本机无官方付费 Key，未直连实测） |
| **Anthropic Claude 3.7 / 4 / 4.5 / 4.6** | ✅ 自动包装 | `/v1/messages` | `none` 删 `thinking`；至少预留 `1024` 输出空间（`max_tokens - 1024`，`<2048` 时不开思考）；无思考起步的工具链中途禁止开思考（延迟到下一轮 user turn 生效）；强制 `tool_choice`（`any`/`tool`）时不开思考；清理冲突 `top_k`/`top_p`/非 1 `temperature`；不动 `cache_control` | ⚠️ 已按官方文档核对 + 单元测试/环回测试覆盖（本机无官方付费 Key，未直连实测） |
| **Google Gemini 2.5 / 3.x** | ✅ 自动包装 | `:generateContent` / `:streamGenerateContent` | 路径消歧 `:auto` / `?kvAuto=1` / `x-kv-auto: 1`；2.5 Pro 最低 `128`；3 Pro 将 `none` 钳制为 `low`（不发非法 `minimal`）；3 Flash 用 `minimal`；1.5/2.0-flash 不注入 `thinkingConfig` | ⚠️ 已按官方文档核对 + 单元测试/环回测试覆盖（未直连实测） |
| **GLM-4.5+ / GLM-5 / DeepSeek-V3.2 / Qwen3** | ✅ 自动包装 | `/v1/chat/completions` | GLM 与 DeepSeek-V3.2 使用 `thinking: { type: 'enabled' \| 'disabled' }`；Qwen3/QwQ 使用 `enable_thinking` + `thinking_budget` | ⚠️ 已按官方文档核对 + 单元测试覆盖 |

---

## 快速上手

### 方式 1：DSH 原生插件（推荐，已真机实测）

* **`dsh web`**：
  ```bash
  dsh plugin --profile web add github:hollow-flow/dsh-auto-thinking
  ```
* **DSH 桌面端**：通过 **插件 → 添加插件** 安装 `github:hollow-flow/dsh-auto-thinking`（或本地目录）并重启/重载。
* 启用后**不会产生任何重复分组**——直接留在你原来的模型（如 `WorkBuddy → DeepSeek V4.1 Flash (WorkBuddy)`）上，点开推理等级下拉框即可看到原有的 `Default`/`Off`/`Low`/`High`/`Max` 全部保留，同时新增纯净 **`Auto`**！选回 `Default` 或手动档即 100% 原对象透传，不改磁盘上的 `WorkBuddyBridge` 或任何外部桥接脚本。审计日志**默认关闭**（需排障时设置 `auditLog: true` 或环境变量 `KV_ROUTER_AUDIT_LOG=1`，写入 `~/.dsh/kv-router-dsh.log` 并在满 5 MB 时自动轮转）。
* 点击模型选择器左侧的快捷胶囊按钮（或使用可在 **设置 → 快捷键** 自定义的默认键位：桌面端默认 `Ctrl+Shift+Y` 弹出浮层 / `Ctrl+Shift+E` 循环切预设，macOS `⌘⇧Y` / `⌘⇧E`；Web 端默认 `Ctrl+Alt+Y` / `Ctrl+Alt+E`，macOS `⌘⌥Y` / `⌘⌥E`；Linux 默认留空以符合 DSH 校验规则），浮层内支持单键 `1`/`2`/`3` 切预设、`R` 清空会话锁档、一键开启/切回本会话 `Auto`；也可在 **插件详情页** 打开完整驾驶舱进行配置。
* **禁用/卸载前后的干净清理**：
  1. 运行 `node bin/kv-router-reset.mjs --dry-run`（确认后 `--apply`）可自动备份并清理 `~/.dsh/profiles/*/cordis.patch.yml` 中残留的 `reasoningEffort: auto`；
  2. 曾在旧会话中选过 `Auto` 的对话，禁用/卸载插件后 DSH 不会自动回退（真机实测见 [`docs/evidence/v311_phase2_disabled_same_session.png`](./docs/evidence/v311_phase2_disabled_same_session.png)，会报 `UNSUPPORTED_REASONING_EFFORT`），在该会话右下角手动切回 `Default` 或具体档位即可继续正常对话；新建会话与原有渠道不受影响。
* *（可选插件配置：`autoLabel` 自定义 `Auto` 文案；`defaultToAuto: true` 可将默认档设为 Auto；`auditLog: true` 开启 5 MB 轮转审计日志；`mode: 'sibling'` 可显式切换为独立分组模式；支持 `excludeProviders` / `includeProviders` 精细过滤。）*

### 方式 2：四协议透明代理（默认严格模式 `STRICT_AUTO_MODE=1`）

仅需 **Node.js ≥ 18**，零第三方依赖：
```bash
git clone https://github.com/hollow-flow/dsh-auto-thinking.git
cd dsh-auto-thinking

# 跑全量 235 条离线单测 + 635 组 effort 映射 Fuzz（零 API 费用）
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

1. **运行时包装边界与 DSH 升级**：原位模式会在 DSH 进程内存中包装已有 provider adapter 实例的 `resolveModel`/`prepareCall`/`stream` 并读取私有字段 `llm.adapters`（不改写 `llm.registerAdapter`，也不修改磁盘上的外部桥接文件）。若未来 DSH 升级隐藏了 `llm.adapters`，插件会打印警告并保持不生效，不会静默生成重复分组；如需独立分组需显式设置 `mode: 'sibling'`。
2. **与 `@liustack/modlens` 及 `WorkBuddyBridge` 共存（基线已三阶段真机验证）**：`v3.1.1` 已完成启用 → 禁用 → 重启用全链路真机实测（日志与截图永久归档于 [`docs/evidence/`](./docs/evidence/)），同时挂载 `@liustack/modlens` 仅保留原有 4 组，且原版 `WorkBuddyBridge/server.mjs` 未做任何修改。`v3.2.0` 保持相同零入侵架构并新增跨模型防崩与零拷贝遥测。
3. **禁用/卸载后旧 `Auto` 会话残留**：实机确认禁用插件后原有渠道与新建会话 100% 完好，但曾持久化了 `reasoningEffort: "auto"` 的旧会话续聊会触发 `UNSUPPORTED_REASONING_EFFORT`，切回 `Default`/具体档位并运行 `node bin/kv-router-reset.mjs --apply` 即可干净恢复。
4. **代理模式会话隔离**：代理模式建议通过请求头 `x-session-id`（或 `prompt_cache_key` / `previous_response_id`）传入会话 ID；未传时退化为 `(provider, model, system, firstUser)` 哈希加消息长度碰撞保护。DSH 原生插件直接使用 DSH 官方的 `options.sessionId`。
5. **未直连实测的商业 API**：OpenAI / Anthropic / Gemini / GLM / Qwen 规则已按官方文档实现并通过离线单测与环回测试，建议接入新上游时先用 `kv-probe` 实测确认缓存行为。

---

## 句内单轮兜底标签（优先级 #1）

- `#fast` / `#none` / `#极速` → 逻辑 `none`（OpenAI 自动合法映射为 `none`/`minimal`/`low`）
- `#low` → `low`；`#deep` / `#high` → `high`；`#max` → `max`（按模型上限合法钳制）
- 中文自然语言触发词（如 `深度思考` / `认真分析` / `关闭思考`）仅在短首尾行（≤120 字、非引号、非日志行、非代码块内）生效，粘贴日志不会误触发。

---

## 开源协议

[MIT](./LICENSE)
