# 给 DSH / 编程 Agent 的自动化改造施工手册（v2.1 · 请严格按步骤执行）

你好！用户希望你按本仓库（记为 `$REPO_DIR`），**彻底解决本机推理模型响应慢、简单问题过度思考、把小问题复杂化**的问题，同时死保**长会话 KV Prefix Cache 命中率（≥90%）与复杂工程/架构任务零降智**。

> **施工铁律**：
> 1. **任何已有文件修改前必须先创建带时间戳的 `.bak-YYYYMMDD-HHMMSS` 备份**，禁止覆盖丢失用户原有配置/Token/模型列表。
> 2. **保留用户原有规则**：如果 `~/.dsh/AGENTS.md` 已存在，将本仓库规则**合并追加**，不要清空用户原有自定义规范。

---

## Step 1：探测本机 DSH 环境与模型渠道

请先检查以下位置（Windows 用 `%USERPROFILE%` / `%LOCALAPPDATA%`，macOS/Linux 用 `~`）：
1. DSH 全局目录：`~/.dsh/`，以及配置 `~/.dsh/profiles/desktop/cordis.patch.yml`（或其他 profile 下的 `cordis.patch.yml`）。
2. 是否存在 **WorkBuddyBridge**：
   - Windows 常见路径：`%LOCALAPPDATA%\WorkBuddyBridge\server.mjs`（或检查 `cordis.patch.yml` 里 `baseURL` 指向 `127.0.0.1:18777` 的本地进程目录）。
3. 读取 `cordis.patch.yml`，确认用户当前默认 `provider`、`model`（如 `deepseek-v4.1-flash`）与 `baseURL`。

---

## Step 2：部署全局反过度思考公约 `~/.dsh/AGENTS.md`（所有渠道必做）

1. 检查 `~/.dsh/AGENTS.md`：
   - 若不存在：直接将 `$REPO_DIR/rules/AGENTS.md` 复制到 `~/.dsh/AGENTS.md`。
   - 若已存在：先备份为 `AGENTS.md.bak-<timestamp>`，再将 `$REPO_DIR/rules/AGENTS.md` 合并进去（避免重复段落）。
2. 该文件会被 `@deepseek-ai/dsh-agent-instructions` 全局自动加载，立即约束首句直给、简单题 ≤3 行、禁用客套前后缀。

---

## Step 3：调整 DSH 默认思考档位与补齐关闭思考选项（所有渠道必做）

1. 先备份 `~/.dsh/profiles/desktop/cordis.patch.yml`（如果存在）。
2. 仅做最小精准修改（**切勿动用户的 API Key、其他模型或插件配置**）：
   - 在 `id: agent-default-model` 下，将 `reasoningEffort` 设为 `low`（避免新会话默认盲发 `max`）。
   - 在用户当前主力模型（如 `deepseek-v4.1-flash`）的 `reasoningEfforts` 映射中补充 `off: none`（若上游支持关闭思考）：
     ```yaml
     reasoningEfforts:
       off: none
       low: low
       high: high
       max: max
     ```

---

## Step 4：部署 KV-Cache 感知 + 弱打分自适应思考路由（核心提速层）

按 Step 1 探测到的渠道二选一执行：

### 分支 A：本机使用了 `WorkBuddyBridge`（存在 `server.mjs`）—— 推荐直接无缝集成

1. 将 `$REPO_DIR/src/adaptive-effort.mjs` 和 `$REPO_DIR/src/adaptive-effort.example.json` 复制到 WorkBuddyBridge 目录（后者命名为 `adaptive-effort.json`，与 `server.mjs` 同级）。
   - 若用户主力模型不是 `deepseek-v4.1-flash`，请在 `adaptive-effort.json` 的 `models` 数组里加上对应模型 ID（或设为 `[]` 适配全部模型）。
2. 备份 `server.mjs` 为 `server.mjs.bak-<timestamp>`。
3. 若 `server.mjs` 尚未接入 `createAdaptiveRouter`，按以下 **5 处精确改动** 接入：
   - **改动 1（顶部 import 与初始化）**：
     ```js
     import { createAdaptiveRouter } from './adaptive-effort.mjs'
     // 在 const HERE = ... 之后：
     const ADAPTIVE = createAdaptiveRouter(HERE)
     ```
   - **改动 2（`buildUpstreamBody` 参数与 effort 赋值）**：
     将 `function buildUpstreamBody(body)` 改为 `function buildUpstreamBody(body, resolvedEffort)`，设置 effort 改为：
     ```js
     const effort = resolvedEffort !== undefined ? resolvedEffort : (body.reasoning_effort || body.reasoning?.effort)
     if (effort && effort !== 'auto') out.reasoning_effort = effort
     ```
   - **改动 3（`recordUsage` 记录实际档位与原因，推荐）**：
     将 `function recordUsage(acct, model, u)` 改为 `function recordUsage(acct, model, u, meta = null)`，在 `row` 追加：
     ```js
     ...(meta?.effort ? { effort: meta.effort } : {}),
     ...(meta?.reason ? { route: meta.reason } : {}),
     ```
   - **改动 4（观测端点 `GET /v1/adaptive`）**：
     在 `/v1/models` 路由之前加入：
     ```js
     if (rest === '/v1/adaptive' && req.method === 'GET') {
       return json(res, 200, ADAPTIVE.snapshot())
     }
     ```
   - **改动 5（`/v1/chat/completions` 入口接入路由）**：
     ```js
     const bypassAdaptive = req.headers['x-adaptive-bypass'] === '1'
     const rawEffort = body.reasoning_effort || body.reasoning?.effort || null
     const routeDecision = bypassAdaptive
       ? { effort: rawEffort, requested: rawEffort, changed: false, reason: 'bypass', estTokens: 0, cacheWarn: false }
       : ADAPTIVE.route(body)
     const effectiveEffort = routeDecision.effort
     const usageMeta = { effort: effectiveEffort || 'none', reason: routeDecision.reason }
     const payload = JSON.stringify(buildUpstreamBody(body, effectiveEffort))
     ```
     并在后续 `recordUsage(...)` 调用处传入第 4 参数 `usageMeta`。
4. 语法检查：`node --check server.mjs && node --check adaptive-effort.mjs`。
5. 重启 WorkBuddyBridge（若由守护脚本运行，仅需结束旧 `node server.mjs` 让其自动拉起），并核验 `GET http://127.0.0.1:18777/v1/adaptive` 返回 `"ok": true, "version": "v2"`。

### 分支 B：本机没有使用 `WorkBuddyBridge`（直连其他 OpenAI 兼容 API）

1. 询问用户是否启用零依赖本地透明自适应代理（默认推荐）。
2. 若同意：
   - 将 `$REPO_DIR/src/adaptive-effort.mjs`、`$REPO_DIR/src/standalone-proxy.mjs` 与 `$REPO_DIR/src/adaptive-effort.example.json`（改名为 `adaptive-effort.json`）复制到 `~/.dsh/adaptive-proxy/`。
   - 按用户主力模型名调整 `adaptive-effort.json` 中的 `models`（或设为 `[]`）。
   - 用 `UPSTREAM_BASE_URL=<原渠道baseURL>` 启动 `node standalone-proxy.mjs`（默认监听 `http://127.0.0.1:18778/v1`，原样透传 `Authorization` 请求头，不存密钥）。
   - 将 `cordis.patch.yml` 中该 provider 的 `baseURL` 指向 `http://127.0.0.1:18778/v1`。

---

## Step 5：必跑验收测试（跑完再向用户汇报）

1. **零费用 28 条对抗回归单测**：
   ```bash
   node "$REPO_DIR/tests/router.test.mjs" "<已部署的 adaptive-effort.mjs 所在目录>"
   ```
   必须输出 `ALL PASSED (28/28, fail=0)`。
2. **端到端真机验收**（按实际端口与模型替换参数）：
   ```bash
   node "$REPO_DIR/tests/verify-live.mjs" --base http://127.0.0.1:18777 --model deepseek-v4.1-flash
   ```
   验收标准：简单概念/路径/翻译题路由 `none`（0 思考、1–3 行首句直给）；复杂架构题路由 `high`（覆盖重连/幂等/背压）；连续编码第 2 轮 KV Cache 命中率显著提升。

---

## Step 6：向用户汇报

用简洁表格汇报：改动文件与备份路径、28/28 单测结果、真机测速数据，并提醒用户日常可随时用 `#fast` / `#low` / `#deep` / `#max` 手动控档，改 `adaptive-effort.json` 即热生效。
