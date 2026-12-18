# kv-aware-effort-router

> **别再为一句「Redis 默认端口是多少」干等 18 秒、白烧 5,000 思考 token——同时死保 40 万上下文的 KV Prefix Cache 不清零。**

<p align="center">
  <img src="https://img.shields.io/badge/Node.js-%E2%89%A518-339933?logo=node.js&logoColor=white" alt="Node.js >= 18" />
  <img src="https://img.shields.io/badge/%E7%AC%AC%E4%B8%89%E6%96%B9%E4%BE%9D%E8%B5%96-0-brightgreen" alt="零依赖" />
  <img src="https://img.shields.io/badge/%E5%AF%B9%E6%8A%97%E5%9B%9E%E5%BD%92%E5%8D%95%E6%B5%8B-28%2F28%20%E9%80%9A%E8%BF%87-blue" alt="28/28 通过" />
  <img src="https://img.shields.io/badge/KV%20Cache%20%E5%91%BD%E4%B8%AD%E7%8E%87-89%25--99%25-orange" alt="KV 缓存 89%-99%" />
  <img src="https://img.shields.io/badge/License-MIT-lightgrey" alt="MIT" />
</p>

<p align="center">
  <a href="./README.md">English</a> | <b>简体中文</b> | <a href="./docs/BENCHMARKS.md">完整压测报告</a> | <a href="./docs/FOR_AGENT_INSTALL.md">交给你的 DSH 自动施工</a>
</p>

---

## 为什么做这个项目？

用过 **DeepSeek V4.1 Flash**（以及 DSH / WorkBuddy 等编程 Agent）的同学大概率都踩过同一个痛点：

1. **简单问题疯狂过度思考**：客户端默认每轮盲发 `reasoning_effort: "high"` 或 `"max"`，问一句命令或路径都要干等 **14~50 秒**、吐出 **2,000~10,900** 个隐藏思考 token，还顺带写一篇 1,400 字小作文。
2. **普通的“动态路由”反而越改越慢**：经实测，上游推理引擎对 **KV Prefix Cache 按 `reasoning_effort` 严格分桶**（`none`/`low`/`high`/`max` 互不共享缓存）。如果在 40 万 token 的长会话里贸然把一句简单追问切成 `none`，前缀缓存瞬间掉到 **0%**，整段重算反而多等十几秒、多烧十几倍额度！
3. **Agent 框架自触发陷阱**：DSH 等 Agent 会把 `<system-reminder>` 和 `AGENTS.md` 自动注入到 `user` 消息里——普通关键词路由器看到规则文本里的“架构/重构”字样，连一句“在吗”都会误判成 `high`！

**`kv-aware-effort-router`** 用 **~450 行零依赖纯 Node.js ESM** 一次根治上述全部问题：**0 毫秒本地决策、JSON 配置改完热生效、既能独立当透明代理也能无缝嵌入 `WorkBuddyBridge` / 自建网关**。

---

## 核心特性

* ⚡ **日常问答 0.4 秒首字直出**：简单查询/概念对比/翻译从 **14~18s 降到 0.7~2.4s**，隐藏思考归零（`0 tok`），首句直给 1~3 行。
* 🛡️ **KV-Cache 分桶感知（实测 89%–99% 缓存命中）**：
  * **大上下文长会话（`≥ 24k` 估算 token）**：首次接管把盲发的 `max` 封顶为 `low`，此后**整会话单桶粘性锁死**，死保 ≥90% 前缀缓存命中率。
  * **工具链中间步锁桶**：多步 `role: "tool"` 调用期间强制同桶防抖，仅在连续 2 次工具报错时自动升 `high` 排错。
* 🎯 **守卫快通道 + 弱打分分类器（28/28 对抗测试 100% 通过）**：
  * **零误触**：问「一句话解释什么是死锁」「翻译代码注释：`// Prevent deadlock during distributed refactor`」或贴 320 字纯翻译，绝不误升 `high`。
  * **零漏判**：不依赖死词表，哪怕换词描述复杂需求（如「规划多端离线同步机制，处理冲突合并、增量拉取、弱网重试与持久化」），照样综合计分精准升 `high`。
* 🧹 **原生适配 Agent 注入块**：自动剥离 `<system-reminder>`、`<available_skills>`、`<compacted-summary>`、`<turn_context>` 后再做意图分类与 `sessionKey v2` 哈希。
* 🎛️ **消息内随时手动覆写**：在任意一句话里加上 `#fast` / `#low` / `#deep` / `#max` 即可最高优先级控档。
* 🤖 **“喂给 AI 自己施工”的自动化安装手册**：附带 [`docs/FOR_AGENT_INSTALL.md`](./docs/FOR_AGENT_INSTALL.md)，直接发给你的 DSH，自动备份原文件、按渠道施工并跑完自测向你汇报。

---

## 实测前后对比（DeepSeek V4.1 Flash）

> 完整测试方法、28 条抗扰动用例与缓存分桶实测详见 [`docs/BENCHMARKS.md`](./docs/BENCHMARKS.md)。

### 1. 日常简单问题 & 误触陷阱实测

| 实测场景 | 优化前（默认 `max`/`high`） | 优化后（本路由 v2.1 + `AGENTS.md`） | 实测提升 |
| :--- | :--- | :--- | :--- |
| **一句话解释什么是死锁**（含 `死锁` 误触词） | `high` · 1.16s | `none` · **0.73s**（首字 **421ms** · 0 思考 · 1 行） | **零误触秒回** |
| **并发和并行有什么区别？**（含 `并发` 误触词） | `high` · 2.17s · 4 行 | `none` · **1.28s**（首字 **432ms** · 0 思考 · 2 行） | **快 1.7× · 0 思考** |
| **nginx 默认配置文件在 Linux 哪个路径？** | `low` · 1.47s · 7 行 | `none` · **1.39s**（0 思考 · **1 行首句直出**） | **7 行压到 1 行** |
| **翻译代码注释（含 `deadlock`/`refactor`）** | `high`（常规正则必踩坑） | `none` · **0.65s**（首字 **407ms** · 0 思考） | **0.4s 首字直出** |
| **Windows 开机卡顿排查建议** | 14.33s（首字 11.35s · 2,075 思考） | `none` · **1.77s**（首字 **0.38s** · 0 思考） | **总耗时快 8.1× · 首字快 30×** |
| **C 转 DP 与 HDMI 2.1 区别** | 17.59s（首字 14.28s · 2,843 思考） | `none` · **2.42s**（首字 **0.60s** · 0 思考） | **总耗时快 7.3× · 首字快 24×** |

### 2. 真复杂工程题 & 多轮 KV Cache 实测

| 实测场景 | 路由结果 | KV Cache 命中率 | 思考 Token | 质量与速度 |
| :--- | :--- | :---: | :---: | :--- |
| **WebSocket 本地桥接协议架构**（重连 + 幂等 + 背压限流） | `high` (`score=8`) | — | 686 | 完整四层正交协议方案，零降智 |
| **换词版多端离线同步机制**（零旧关键词抗扰动） | `high` (`score=8`) | — | 1,377 | 字段级 HLC + CRDT LWW + 单调 `seq` 同步 |
| **37k 长会话续问 & 工具续步** | `low`（单桶粘性） | **99%** (`37,248/37,698`) | 32–83 | 缓存满血命中，单轮仅 ~1.5s |
| **6 轮连续增量写代码**（`throttle` → `leading` → `cancel` → 单测） | `low`（同桶连续） | **89%–90%**（R2–R4） | 18–375 | R3 完整改代码仅 **952ms**，前缀 0 字节漂移 |

---

## 极速上手（3 种方式任选）

### 方式 1：直接交给你的 DSH 自己改（最省心，1 分钟搞定）

1. 将本仓库下载/解压到任意目录（例如 `D:\kv-aware-effort-router`）。
2. 把下面这句话复制发给你的 **DSH**（路径换成实际目录）：

```text
请完整阅读 "D:\kv-aware-effort-router\docs\FOR_AGENT_INSTALL.md"，严格按照里面的步骤自动检测我的本机 DSH 环境并完成全部改造（全程先备份原文件），改造完成后运行包里的自测脚本并向我汇报验收结果。
```

### 方式 2：零依赖通用透明代理（适配任意 OpenAI 兼容渠道）

仅需 **Node.js ≥ 18**，无需 `npm install`：

```bash
git clone https://github.com/hollow-flow/kv-aware-effort-router.git
cd kv-aware-effort-router

# 复制配置模板（支持修改后热加载）
cp src/adaptive-effort.example.json src/adaptive-effort.json

# 跑 28 条零费用离线对抗测试（约 20ms）
npm test

# 启动透明代理（Authorization 请求头原样透传上游，本地不落盘任何密钥）
UPSTREAM_BASE_URL=https://你的上游地址/v1 PORT=18778 node src/standalone-proxy.mjs
```

然后把客户端的 `baseURL` 指向 `http://127.0.0.1:18778/v1`；随时访问 `GET http://127.0.0.1:18778/v1/adaptive` 查看实时路由统计与命中情况。

### 方式 3：作为零依赖模块嵌入现有 Node.js 代理（如 `WorkBuddyBridge`）

```js
import { createAdaptiveRouter } from './src/adaptive-effort.mjs'

const adaptive = createAdaptiveRouter('./src')
const decision = adaptive.route(body)
if (decision.effort && decision.effort !== 'auto') {
  upstreamBody.reasoning_effort = decision.effort
}
```

---

## 日常手动控档标签（最高优先级）

随时在任意消息里加上对应标签即可临时覆写：

| 消息标签 | 强制档位 | 适用场景 |
| :--- | :---: | :--- |
| `#fast` / `#none` / `#极速` | `none` | 强制关闭思考，半秒直出 |
| `#low` | `low` | 轻度思考，常规改代码 |
| `#deep` / `#high` / `深度思考` | `high` | 强制深度推理/复杂排错 |
| `#max` / `极限推理` | `max` | 放行极致推理额度 |

*(请求头加 `x-adaptive-bypass: 1` 可临时绕过路由，用于原始对照测试。)*

---

## 开源协议

[MIT](./LICENSE)
