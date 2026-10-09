# DeepSeek Harness 开发指南

> 面向 DSH 插件开发者的技术参考。覆盖架构、核心机制、调用链和定制方法,带 `文件:行号` 引用便于回源码确认细节。
>
> 所有代码引用均标注 `文件路径:行号`,便于按图索骥时定位。本文引用 DSH 仓库的路径时记作 `deepseek-harness/`(指 [DeepSeek Harness 仓库](https://github.com/deepseek-ai/deepseek-harness)根目录);本插件仓库的路径记作 `aishell-dsh-plugins/`。

**适用版本**:DSH `0.1.6-alpha.2`(Session format v3)。DSH 当前处于 developer preview,API 会 break——升级时以 DSH 仓库的 `.agents/notes/` 和 `CHANGELOG` 为准,本文不保证随上游同步更新。

---

## 目录

1. [这是什么](#1-这是什么)
2. [核心概念](#2-核心概念)
3. [仓库布局](#3-仓库布局)
4. [Cordis 插件框架](#4-cordis-插件框架)
5. [Profile 与 Bundle 组合系统](#5-profile-与-bundle-组合系统)
6. [Agent Loop:运行时心脏](#6-agent-loop运行时心脏)
7. [Session 日志:事件溯源](#7-session-日志事件溯源)
8. [LLM 能力层](#8-llm-能力层)
9. [工具执行管线](#9-工具执行管线)
10. [Capability Seam:三角色模式](#10-capability-seam三角色模式)
11. [Scope:per-agent 注册](#11-scopeper-agent-注册)
12. [审批与权限](#12-审批与权限)
13. [沙箱与执行世界](#13-沙箱与执行世界)
14. [Subagent 与 Workflow](#14-subagent-与-workflow)
15. [Compaction:上下文压缩](#15-compaction上下文压缩)
16. [Session Projection:增量状态折叠](#16-session-projection增量状态折叠)
17. [SDK 协议](#17-sdk-协议)
18. [Typert:跨进程类型投影](#18-typert跨进程类型投影)
19. [Client UI 架构](#19-client-ui-架构)
20. [Desktop 应用](#20-desktop-应用)
21. [Python SDK](#21-python-sdk)
22. [启动调用链全追踪](#22-启动调用链全追踪)
23. [一轮对话调用链全追踪](#23-一轮对话调用链全追踪)
24. [定制开发手册](#24-定制开发手册)
25. [工程规范与约定](#25-工程规范与约定)
26. [术语表](#26-术语表)

---

## 1. 这是什么

DeepSeek Harness(简称 **DSH**)是一个**全插件化的 AI agent 运行时**。产品里的每一部分——模型适配器、工具注册表、session 日志、agent loop 本身——都是一个可从配置替换的 Cordis 插件。

**关键特征**:

- **没有特权核心**。扩展方式不是改框架代码,而是在其他插件旁挂一个新插件。
- **事件溯源**。所有对话状态是一个 append-only 的 session event log,模型看到的消息历史是 log 的纯函数投影。
- **Capability seam**。每个能力(文件系统、shell、子进程、沙箱)是一个有三角色的可替换接口:Service Definition / Provider / Consumer。
- **可组合**。一个运行中的 DSH 实例是一棵插件树,由 profile + bundle 的 patch 层在启动时组合而成,支持热重载。

**规模**:~335,000 行 TypeScript,~50 个包,pnpm workspace 管理。所有 npm 包命名为 `@deepseek-ai/dsh-<name>`。

**应用形态**:

| 命令 | 说明 |
|---|---|
| `dsh web` | 浏览器应用(`--profile web`) |
| `dsh --profile headless` | 一次性命令行运行 |
| `dsh --profile sdk` | SDK JSON-RPC 服务器(stdio) |
| `dsh --profile sdk-minimal` | 精简独立 SDK |
| `dsh --profile acp` | Agent Client Protocol 服务器(自动化) |

---

## 2. 核心概念

读这份文档前,先建立这 5 个概念。它们贯穿全仓。

### 2.1 插件即 Service

一个插件是一个实现 `Service` 的对象(或带 `apply(ctx)` 的函数)。它通过 `ctx.plugin()` 或 Cordis Loader 挂进 context 的生命周期,声明一个稳定的 `ctx.<key>`(如 `ctx.tools`、`ctx.llm`、`ctx.sessions`)。其他插件按键查找,不 import 具体实现。

声明方式是 TypeScript 的 declaration merging:

```typescript
// packages/core/tools/src/index.ts:129
declare module '@deepseek-ai/cordis' {
  interface Context {
    tools: ToolRuntime
  }
}
```

### 2.2 inject 声明依赖

插件用 `static inject = ['subprocess', 'sandbox']` 声明所需 service。Cordis 等这些 service 存在后才激活插件——加载顺序用 service 依赖表达,不靠手动 boot 序列。

```typescript
// packages/shell/bash-sandbox/src/index.ts:46
export class SandboxBashExecutor extends LocalBashExecutor {
  static override inject = ['subprocess', 'sandbox', 'sandboxPolicy']
}
```

### 2.3 Typed Events

事件有 5 种 dispatch mode,语义不同:

| Mode | Await? | 顺序 | 返回值 | 用途 |
|---|---|---|---|---|
| `emit` | 否 | 注册序 | 无 | 观察 |
| `waterfall` | 否 | 注册序 | 有 | around-middleware,调 `next()` 委托 |
| `parallel` | 是 | 并行 | 无 | fan-out |
| `serial` | 是 | 注册序 | 有 | 顺序处理 |
| `bail` | 否 | 注册序直到一个 bail | 有 | 首个决定者 |

waterfall 是最常用的拦截点:listener 收到 `(...args, next)`,调 `next()` 把(可能改写的)结果传给下游,不调就短路。

### 2.4 注册是 reversible effect

所有贡献(prompt section、tool schema、adapter、listener)通过 `ctx.effect()` 或 `ctx.on()` 注册,返回 disposer。插件卸载/reload 时按注册逆序回滚。

### 2.5 Capability Seam

一个**可替换能力**有三个角色,缺一不可:

- **Service Definition**:声明接口的 Cordis `Service`(抽象类,占 `ctx.<key>`)。
- **Service Provider**:实现该接口的插件。
- **Consumer**:使用该服务的插件,通常是模型可见的工具。

> **为什么是抽象类而不是 TypeScript `interface`?** 因为抽象类能 `extends Service` 占 `ctx.<key>`,Cordis 的 duplicate-service 检测会在第二个 `ctx.shell` 注册时直接 throw。interface 没有这个运行时锚点。

---

## 3. 仓库布局

```
deepseek-harness/
├── packages/          @deepseek-ai/dsh-<pkg> 工作区包,按 group/pkg 组织
│   ├── core/            产品 API 脊柱:session, system-prompt, tools, agent, agent-loop, scope
│   ├── llm/             LLM 能力:Service Definition + DeepSeek providers
│   ├── shell/           bash 能力:Definition + local/sandbox providers + tool Consumer
│   ├── subprocess/      子进程能力 + local provider + Win32 库
│   ├── sandbox/         沙箱能力 + local provider + policy
│   ├── fs/              文件系统能力 + local/sandbox providers + tools
│   ├── session/         持久化 session 数据:persistence, projection, titles, telemetry
│   ├── subagent/        subagent 能力 + spawn/fork providers + tool Consumer
│   ├── workflow/        workflow 能力 + worker-thread provider + tool
│   ├── boot/            app-boot: profile/application 启动胶水
│   ├── bundle/          可安装的 dsh --profile patch 层 bundle
│   ├── sdk/             JSON-RPC 协议 + TS client/server
│   ├── typert/          类型图生成器/loader/runtime registry
│   ├── api/             Remote BFF assembly + Typert RPC gateway
│   ├── client/          web/desktop 客户端 UI(~97k 行)
│   ├── host/            host 侧服务(webserver, connection 等)
│   └── ...              (attachment, compaction, context, credentials, e2b, guard, hooks,
│                         identity, interaction, jobs, lsp, mcp, plan, preset, skill, spill,
│                         terminal, todo, web, webhook, workspace 等)
├── apps/              产品组装
│   ├── cli/             `dsh` CLI 入口
│   ├── web/             Vite 浏览器应用
│   ├── desktop/         Electron 桌面应用
│   └── desktop-host/    Electron host 进程加载器
├── vendor/            Cordis 框架及基础库的 vendored 源码(pinned,可审计,可 patch)
├── native/            @deepseek-ai/node-addon-system 原生 addon(Landlock 等)
├── python/            Python SDK + runtime wheel
├── docs/              架构文档、cookbook、postmortem、glossary
├── benchmarks/        性能门禁
├── scripts/           门禁和生成器脚本
└── .agents/           agent 工作流 + Agent Notes(设计决策记录)
```

### 各包按代码量排序(TOP 15)

| 包 | src 行数 | 职责 |
|---|---|---|
| client | 97,881 | web/desktop 客户端 UI |
| experimental | 36,368 | 预稳定原型(agent-team, inspector 等) |
| extensions | 18,928 | 工具扩展 |
| api | 16,179 | Remote BFF + Typert gateway |
| session | 15,851 | session 持久化/投影/遥测 |
| core | 14,178 | agent-loop/agent/session/tools/scope |
| llm | 13,395 | LLM Service Definition + DeepSeek adapter |
| subagent | 11,041 | subagent 能力 |
| typert | 9,077 | 类型图系统 |
| fs | 5,907 | 文件系统能力 |
| subprocess | 5,736 | 子进程能力 |

---

## 4. Cordis 插件框架

Cordis 是 DSH 之下的插件框架,vendor 在 `vendor/cordis/`(从 cordiverse/cordis fork,重 scope 到 `@deepseek-ai/`)。DSH 完全拥有这层框架——可审计、可 patch、pinned。

### 4.1 Context

Context 是 service 仓库。每个 service 在 context 上声明一个稳定 key。Context 可以 `extend()` 传递给子插件,子插件看到父的所有 service。

```typescript
// 创建 scoped context(给 agent 用)
const fiber = ctx.plugin(scope)                    // 空 fiber
const scopedCtx = fiber.ctx.extend({ [kScope]: key })  // 打 scope tag
```

### 4.2 Fiber 生命周期

每个插件挂在一个 **fiber** 上。fiber 有状态:`PENDING`(等依赖)→ `LOADING` → `ACTIVE` / `FAILED`。`fiber.dispose()` 卸载插件及其所有 effect。DSH 对 Cordis fiber 做了生命周期加固(见 `vendor/README.md` 第 6 条):effect 的 owner-list wrapper 在 setup body 运行前注册,async cleanup 保持 owner-visible 直到 quiescence,`UNLOADING` 状态拒绝新 effect 注册。

### 4.3 Loader

`@deepseek-ai/cordis-plugin-loader`(vendor 在 `vendor/loader/`)负责从配置文件构建插件树。它读一个 entry list(`cordis.yml`),每个 entry 指定 `name`(插件包名)和 `config`,按 service-availability 驱动激活(不是 row order)。

### 4.4 Include

`@deepseek-ai/cordis-plugin-include`(vendor 在 `vendor/include/`)提供 patch 机制:

- **`insert`**:插入新 entry row。
- **id-targeted patch**:按 `id` 替换某 row 的整个 `config`(不是 merge,是整体替换)。
- **`!!js` 表达式**:`config` 和 `disabled` 字段里的 `!!js` 在 entry 激活时求值,可引用 `process.env`、`dshHomePath()` 等。

```yaml
# cordis.patch.yml 示例
- insert:
    - id: bash-sandbox
      name: '@deepseek-ai/dsh-bash-sandbox'
      disabled: !!js process.platform === 'win32'   # 平台条件
      config:
        timeoutMs: 60000
- id: approval                                       # 按 id 替换已有 row 的 config
  config:
    policy: !!js "(process.env.DSH_PERMISSION_MODE ?? 'workspace-write') === 'danger-full-access' ? 'never' : 'ask'"
```

> **关键本地修改**(vendor/README.md 第 11 条):`applyEntryPatches` 在 insert 时就索引每个 entry,所以同一 patch list 里后面的 patch 能配置前面 insert 的 row。上游只建一次 id index,inserted row 不可 patch——这在 DSH 的多层 patch 组合里是必需的。

### 4.5 HMR

`@deepseek-ai/cordis-plugin-hmr`(vendor 在 `vendor/hmr/`)提供热重载。live profile(`patchReload: 'live'`)在 `cordis.patch.yml` 编辑后事务性重新应用 patch 层,不重启进程。DSH 加固了它的 exact-config-watching 和序列化(见 vendor/README.md 第 9、12 条)。

---

## 5. Profile 与 Bundle 组合系统

一个运行中的 DSH 是一棵插件树,在启动时从有序 patch 层组合而成。

### 5.1 概念

- **Profile**:命名组合,存在 Harness home(`$DSH_HOME/profiles/<name>/`)。列出它堆叠的 bundle,持有 out-of-tree 插件,保留用户的 `cordis.patch.yml`。`web`、`headless`、`sdk`、`sdk-minimal`、`acp` 是内置模板。
- **Bundle**:Cordis config row 的分发格式(`cordis.patch.yml`)。每个 bundle 在 `package.json` 的 `dsh.bundle` 字段指向其 patch 文件。
- **`dsh-base`**(`packages/bundle/base/cordis.patch.yml`):`web`/`headless`/`sdk`/`acp` 共享的第一层,~90 行 insert 了所有核心插件。

### 5.2 层叠顺序

patch 层按以下顺序应用到空 entry list `[]` 上(后写者胜):

```
1. bundle layers(profile 的 dsh.profile.bundles 顺序)
2. profile 的 cordis.patch.yml
3. home-level cordis.patch.yml($DSH_HOME/cordis.patch.yml,跨所有 profile)
4. --patch 命令行 overlays
5. telemetry 开关
```

每一层都是 `PatchOptions[]`,通过 Include 的 `applyEntryPatches` 一次性 flatten 应用。

### 5.3 boot() 实现

`packages/boot/app-boot/src/index.ts:787` 的 `boot()` 函数:

```typescript
export async function boot(binName, absoluteConfigPath, patches, prepare, bareModuleBaseUrl) {
  const ctx = new Context()
  ctx.baseUrl = pathToFileURL(dirname(absoluteConfigPath)).href + '/'
  ctx.provide('dshHomePath', dshHomePath)           // 给 !!js 表达式用
  await ctx.plugin(Loader)                            // 装 Cordis Loader service
  await prepare?.(ctx)                                // host setup(provide cmdline/env/ready)
  await mountRootInclude(ctx, absoluteConfigPath, patches, bareModuleBaseUrl)
    // 装 Include + Group 为 loader builtins
    // ctx.loader.create({ id:'include', name:'cordis:include',
    //                     config:{ path: configPath, patches } })
    // Include 读 cordis.yml(空 []),applyEntryPatches 一次性应用全部 patch 层
  await ctx.get('loader')?.await()                    // 等整棵树 settle
  await assertEntriesActivated(ctx, binName)          // 审计:每个 enabled entry 必须 ACTIVE
  return ctx
}
```

`assertEntriesActivated` 会:
- **PENDING** entry → 报 "waiting for services: X, Y"(inject 声明的 service 还没就绪)
- **FAILED** entry → await fiber 恢复 private rejection reason,rethrow 带 original stack

### 5.4 dump-config

```sh
dsh --profile web --dump-config
```

打印组合后的完整插件树(带每行来源注释),不实际 boot。实现用 `renderConfigDump()`(`app-boot/src/index.ts:409`),它用和 `boot()` 完全相同的 `applyEntryPatches` 调用,所以 dump 就是 boot 会 mount 的东西。

### 5.5 自定义 profile

```sh
# 从内置模板创建自定义 profile
dsh --from-default-profile web myprofile

# 编辑 myprofile 的 cordis.patch.yml
# $DSH_HOME/profiles/myprofile/cordis.patch.yml
```

自定义 profile 默认 live patch reload——编辑 `cordis.patch.yml` 即时生效,不重启。

---

## 6. Agent Loop:运行时心脏

`packages/core/agent-loop/src/agent.ts` 的 `ReactLoopAgent` 类是默认 agent 驱动器。

### 6.1 三层循环

```
kick()                           [agent.ts:225]
  while (await this.turn()) {}   ← 反复跑 turn 直到返回 false
    turn()                       [agent.ts:269]
      append('turn/start')
      while (true):
        preStep()                [agent.ts:240]   ← agent/pre-step waterfall
        append('step/start')
        step()                   [agent.ts:352]   ← 一个 model request + 工具
        append('step/end')
        if turnEnds && inbox.nextStep empty:
          dispatch.serial('agent/turn-stopping')  ← 只观察,无 next()
        if turnEnds && inbox.nextStep empty: break
      append('turn/end', { reason: TurnEndReason })
```

**Turn** = 一次 admitted input 的排空,以模型和工具停止或终端策略干预结束。
**Step** = 一个 model request + 它触发的工具执行。一个 turn 含零或多个 step。

### 6.2 step() 内部

```typescript
// agent.ts:352
async step(decision) {
  const { assembly } = decision
  while (true) {                              // 重试循环
    const { config, preparedCall } = await this.prepareRequest(turn, step, signal)
    // ↑ agent/request waterfall,ctx.llm.prepareCall() 绑定 adapter generation

    // 系统提示 + 用户消息 commit 到 log
    systemPrompt.project() → append('system/message')
    append('user/message')

    // 构建冻结请求(从 log 投影 model history)
    const request = this.buildRequest(config, preparedCall, assembly.tools, ...)
    // ↑ append('request/header' / 'request/context')
    //   session.deriveMessages() → deepFreeze(messages)

    // 流式
    const stream = preparedCall?.stream(request) ?? this.loopCtx.llm.stream(request)
    live.start()
    for await (const chunk of stream) { live.push(chunk) }

    // settle
    if (finish.kind === 'error' || finish.kind === 'aborted') {
      live.settle('assistant/attempt', append)    // 不加 model history
      agent/request-error waterfall → 可 retry
      if retry: continue
    } else {
      live.settle('assistant/message', append)    // 加 model history,embed compact stream
      if finish.kind === 'max-tokens': return { kind: 'max-tokens' }
      if no tool calls: return { kind: 'completed' }
      executeToolCalls(...)                        // 跑工具
      return concluded ? { kind: 'completed' } : null
    }
  }
}
```

### 6.3 事件拦截点

| 事件 | Mode | 作用 | 代码位置 |
|---|---|---|---|
| `agent/pre-step` | waterfall | rewrite/reject claimed messages;reject 关闭 turn 不产生 step | agent.ts:249 |
| `agent/request` | waterfall | 改写 seedConfig(provider/model/reasoningEffort) | agent.ts:530 |
| `llm/stream` | waterfall | 包裹 adapter stream,可注入 chunk 或短路 | llm/index.ts:1114 |
| `agent/request-error` | waterfall | 决定 retry/abort | agent.ts:448 |
| `agent/turn-stopping` | serial | 观察停止决策,无 `next()` | agent.ts:316 |
| `agent/assistant-stream` | emit | live 流帧(start/chunk/end) | agent.ts:386 |
| `agent/status` | emit | idle/running 状态转换 | agent.ts:124 |

### 6.4 Inbox 与输入路由

Agent 有两个有序消息列表:

- **`next-turn`**:下一个 turn 才处理的消息。
- **`next-step`**:当前 turn 的下一个 step 处理的消息(如工具结果 context)。

```typescript
send(message, target, wakeup)    // 底层 API
followup(input)                  // = send(input, 'next-turn', true)   人类追问
steer(input)                     // = send(input, 'next-step', true)   实时引导
inject(input)                    // = send(input, 'next-step', false)  注入上下文(不唤醒)
```

`agent.inject()` 是加 model-facing context 的正式方式——它 land 在下一个 admitted request 里。

### 6.5 Phase 状态机

```typescript
type Phase =
  | { kind: 'idle'; lastTurn: number }
  | { kind: 'maintenance'; abort; lastTurn; wakeRequested }   // 后台维护
  | { kind: 'running'; abort; turn; step; wakeRequested }     // 驱动中
```

`cancel()` 清 inbox + abort。`wakeDriver()` 在 idle 时开新 turn,在 running/maintenance 时 latch wake(等收敛后 replay)。后台进程(teardown、compaction)走 `runMaintenance()`。

### 6.6 AssistantStreamAttempt

`packages/core/agent-loop/src/assistant-stream.ts`。一个 model attempt 的 process-local 框架,三路输出:

```
chunk 进来
  → accumulator.push(timed)    → durable compact stream(给 assistant/message 的 stream 字段)
  → assembler.push(chunk)      → BlockAssembler 组装 ContentBlock[](给 message.content)
  → emit({type:'chunk'})       → live agent/assistant-stream frame(给 Web UI)
```

生命周期:`start()` → `push(chunk)` * N → `settle('assistant/message'|'assistant/attempt', append)`(在 durable event commit 后发 end frame)或 `abandon()`。

中断时 `interruptedBlocks()` 取已交付的 text/reasoning prefix,组装成 `interrupted: true` 的 `assistant/message`(有可见内容)或 `assistant/attempt`(无可见内容)。

---

## 7. Session 日志:事件溯源

`packages/core/session/src/index.ts` 的 `Session` 类。

### 7.1 append-only log

```typescript
class Session {
  private log: SessionEvent[]              // seq = log.length(连续性契约)
  private readonly surfaceManager = new SurfaceManager(this.log)

  append<T>(type: T, data: SessionEventMap[T], ...opts): SessionEvent<T> {
    // 1. snapshotJsonValue 验证 data 是 lossless JSON(拒绝 BigInt/symbol/undefined/circular/...)
    // 2. surfaceManager.validateNext 校验 surface 语义
    // 3. push + 通知 session/event listener(fire-and-forget,observer 失败不阻塞)
  }
}
```

### 7.2 SessionEventMap

完整的事件词汇表(merge-extensible,插件可扩展),`packages/core/session/src/types.ts:269`:

| 事件类型 | 数据 | 说明 |
|---|---|---|
| `turn/start` | `{ turn }` | 开 turn |
| `turn/end` | `{ turn, reason: TurnEndReason }` | 关 turn,带结束原因 |
| `step/start` | `{ turn, step }` | 开 step |
| `step/end` | `{ turn, step }` | 关 step |
| `user/message` | `UserMessage` | 用户消息(人类 prompt / inject context / goal continuation) |
| `system/message` | `{ turn, step, message: SystemMessage }` | 渲染后的系统提示 |
| `assistant/message` | `{ turn, step, message, stream, usage?, interrupted? }` | 成功的 assistant 消息,embed compact timed stream |
| `assistant/attempt` | `{ turn, step, stream }` | 失败/重试/取消的 attempt,不加 model history |
| `tool/call` | `{ turn, step, callId, name, arguments }` | 模型请求工具 |
| `tool/result` | `{ turn, step, message, error?, meta? }` | 工具结果 |
| `request/header` | `{ header: EpochHeader, reason, startsSeries? }` | 请求快照(config + tools) |
| `request/context` | `RequestContext` | 路由元数据 |
| `session/end-seed` | `{ inherited? }` | fork 种子边界 |

**关键属性**:

- `ignorable: true` 标记允许旧 reader 跳过未知事件。默认 required(忘了标记会 over-refuse,不是静默错误)。
- `SESSION_FORMAT_VERSION = 3`,只有结构性变更(header shape、envelope、core event 语义、surface 机制)才 bump。加普通 event type 不 bump。
- `SurfaceOp`:`'append'` 或 `{ op: 'replace', startSeq, endSeq }`(compaction 用)。只有 4 个 surface event type(`system/message`、`user/message`、`assistant/message`、`tool/result`)能带 SurfaceOp。

### 7.3 Surface 与 deriveMessages()

**Surface** 是 message-producing event 的有序 seq 视图。`deriveMessages()` 走 surface 的 seq,逐节点 project 成 `Message[]`:

```typescript
// session/index.ts:832
deriveMessages(): Message[] {
  const nodes = surface.nodes                    // 有序 surface seq
  for (const seq of nodes.slice(this.derivedNodes)) {
    const msg = this.deriveEventMessage(this.log[seq])
    if (msg) this.derived.push(msg)              // 空 assistant/message → null,不进 transcript
  }
  this.derivedNodes = nodes.length
  return [...this.derived]                        // 每次返回新数组,内容是共享冻结对象
}
```

**缓存**:每个 surface node 只 project 一次。surface rewrite(compaction `replace`)时重建缓存。

> **"model-visible ⟺ logged"**:模型看到的消息历史是 session log 的纯函数。`buildRequest()` 里 `deepFreeze` 每个 message。有 runtime invariant 断言:任何到达 model request 的东西必须能从 log 重建。这就是为什么"新的 model-visible 输入需要新的 session event"。

### 7.4 增量 fold

Session 维护两个增量 fold(每事件只 fold 一次):

- `requestHeader()`:最新 `EpochHeader`(config + adapterDefaults + tools),O(new events)。
- `requestContext()`:最新 `RequestContext`(provider/model/contextWindow/systemPromptUpdate)。

### 7.5 持久化

`packages/session/session-persistence/src/index.ts` 的 `SessionPersistence` 抽象 service:

```typescript
interface SessionPersistence {
  create(meta, options): Promise<SessionHandle>   // 创建
  open(id, options): Promise<SessionHandle>        // 打开(读或写)
  stat(id): Promise<SessionPersistenceSnapshot>    // 轻量观察(不读全 log)
  list(): Promise<SessionPersistenceSnapshot[]>    // 列表
  export(id): Promise<SessionInspection>           // 完整导出
}
```

**JSONL provider**(`packages/session/session-persistence-jsonl/`):

- v0 = `session.jsonl[.zstd]`,v1+ = `session.vN.jsonl[.zstd]`
- committed generation 路径**永不重命名/替换/删除**。
- 相邻迁移包(`session-format-v0-to-v1` 等)各管一步 `vN → vN+1`。
- read open 选最高 canonical generation,refuse future version,或 compose 静态迁移链。
- write open 先 encode/verify/exclusive publish 最终 version-named successor。

### 7.6 Fork

```typescript
// session/index.ts:1203
fork(source, boundary?, childSessionId?): Session
```

从 live source 的稳定前缀创建 child。boundary 是 inclusive source event seq。选中的 slice 不能结束在 open turn 里(否则抛 `OPEN_TURN`)。child 的 header 带 `parentSession`、`isSeeded: true`、`inheritedEventCount`。

### 7.7 SessionStore 生命周期事务

`create()` 内部是 `prepare() → enter() → announce()` 三步,折叠进一个 `ctx.effect`:

- `prepare()`:构造 Session,不进 store。
- `enter()`:装 publication hooks + 加进 store,返回 detach disposer。
- `announce()`:emit `session/created`(synchronous throw 可 veto + 回滚)。

分离是为了让 agent factory 能把 session 生命周期折叠进自己的 composite effect,保证 fiber unload 时 session + agent 按序 teardown(loop 的最终 event 在 store detach 前提交)。

---

## 8. LLM 能力层

`packages/llm/llm/src/index.ts` 的 `LlmRuntime` + `LlmAdapter` 抽象类。

### 8.1 LlmRuntime

```typescript
class LlmRuntime extends TypertRemoteService {
  // adapter 注册表
  registerAdapter(providers: string[], adapter: LlmAdapter): AdapterRegistrationHandle
  // 可配置 provider 目录(用户 settings 激活)
  registerConfigurableProviders(entries): DirectoryRegistrationHandle
  // model 发现( interrogation provider endpoint)
  registerModelDiscovery(settingsNs, discover): () => void

  // 核心 API
  prepareCall(config: LlmCallConfig, signal?): Promise<PreparedLlmCall>   // 绑定 adapter generation
  stream(options: GenerateOptions): AsyncIterable<StreamChunk>            // 流式(经 llm/stream waterfall)
}
```

`registerAdapter` 返回的 handle 带 `replace(providers)`——原子路由替换,无 gap(一个同步 section 完成,无 observer 看到中间态)。

### 8.2 LlmAdapter 抽象类

```typescript
abstract class LlmAdapter {
  abstract stream(options: GenerateOptions): AsyncIterable<StreamChunk>  // 唯一必须实现的方法
  providerInfo(provider): LlmProviderInfo
  providerRetryPolicy(provider): ResolvedRetryPolicy | undefined
  resolveModel(provider, model, signal?): Promise<LlmResolvedModelInfo>
  prepareCall(provider, model, signal?): Promise<PreparedAdapterCall>     // 动态 adapter 可 override
  listModels(provider): Promise<readonly LlmModelInfo[]>
  imageRequestPricing(provider, model): LlmImageRequestPricing | undefined
}
```

### 8.3 PreparedLlmCall:一次性绑定

```typescript
interface PreparedLlmCall {
  readonly config: LlmCallConfig                    // 冻结,带 adapter-owned default
  readonly retryPolicy: ResolvedRetryPolicy
  readonly context?: LlmModelContext                // contextWindow 等
  readonly systemPromptUpdate?: SystemPromptUpdate  // 'in-history' 等
  readonly adapterDefaults: LlmCallConfigAdapterDefaults
  stream(options: GenerateOptions): AsyncIterable<StreamChunk>  // 一次性!
}
```

> **为什么是一次性?** 防 HMR 在 prepare 和 dispatch 之间换 adapter,把一个 generation 的 capability 结果和另一个 generation 的 endpoint 组合。`stream()` 有 `dispatched` flag + `callConfigEquals` 校验:`stream()` 第二次调用或 config 变了就抛 `INVALID_PREPARED_CALL`。

### 8.4 流式管线

```
ctx.llm.stream(options)
  → streamWithRegistration()  [llm/index.ts:1110]
    → ctx.waterfall('llm/stream', options, () => this.adapterStream(options, prepared))
      ↑ listener 可注入 chunk 或短路
      → adapterStream()  [llm/index.ts:1011]
        选 adapter → resolveModel → 校验 config
        projectFilesToText()        // 文件永远投影成 handle text,不 native dispatch
        projectImagesForTextModel() // 图片按 model modality 投影
        dispatch(forAdapter(options, adapter))  // 移除其他 adapter 的 replayState
        逐 chunk yield
        adapter throw → terminal finish chunk(error/aborted)
```

### 8.5 DeepSeek adapter

`packages/llm/llm-deepseek/src/adapter.ts`:纯 `fetch` + SSE,打 OpenAI-compatible chat-completions endpoint。

**连接事实**通过 thunk 每次操作 resolve(`options: () => DeepSeekConnectionOptions`),bearer token per-request resolve(`resolveApiKey: (connection) => Promise<string>`)。配置变更下次请求即生效,无需重注册。

**`translate.ts`** 逐 delta 维护 per-index 的 text/reasoning/tool-call block:
- finish + usage 都 defer 到 `[DONE]` sentinel。
- `mapUsage()` 专门处理 DeepSeek 的 `prompt_tokens` **含** cache hit 的语义(减去 cacheRead 让 harness 用 disjoint 计数:`inputTokens = prompt_tokens - cacheRead`)。
- `stop` → `{kind:'stop'}`,`tool_calls` → `{kind:'tool-calls'}`,`length` → `{kind:'max-tokens'}`,其他(content_filter 等)→ `{kind:'error'}`。
- 空 `stop` finish 且无 block → `EMPTY_RESPONSE` error(不是成功空消息)。

### 8.6 LlmError 分类码

`LlmError extends HarnessError`,带稳定 code:`AUTH`、`RATE_LIMIT`、`NO_ADAPTER`、`INVALID_CREDENTIAL`、`CONTEXT_WINDOW_EXCEEDED`、`QUOTA_EXCEEDED`、`EMPTY_RESPONSE`、`UNSUPPORTED_REASONING_EFFORT` 等。failure 对象含 `status`、`providerRetryAfterMs`、`requestId`。

---

## 9. 工具执行管线

`packages/core/tools/src/index.ts` 的 `ToolRuntime` + `packages/core/agent-loop/src/tool-calls.ts` 的调度器。

### 9.1 管线阶段

```
tools/pre-execute  (waterfall, gate: allow/deny/ask)
  ↓
monotonic guard    (返回 reason 即 deny,无法 force-allow)
  ↓
tools/execute      (waterfall, around-dispatch, wrapper 可换 signal 但不能移除)
  ↓
tool body          (tool.execute(args, exec))
  ↓
createSuccessResult (validate output.schema, render content, project presentationMeta)
  ↓
tools/post-execute (waterfall: accept/replace/block)
  ↓
finalizeContent    (tool 自有的同步 content 变换)
  ↓
tools/result       (emit, 观察最终冻结结果)
```

### 9.2 ToolDefinition

```typescript
interface ToolDefinition extends ToolSchema {
  readonly output: ToolOutputDefinition    // 必须声明:{ schema, render, presentationMeta? }
  execute(args: unknown, exec: ToolRunContext): Promise<unknown>   // 返回 canonical JSON value
  finalizeContent?(exec, result): ContentBlock[] | undefined       // 同步 last-mile 变换
  timeoutMs?: number
  isConcurrencySafe?(args): boolean      // true 才进 parallel pool
  presentCall?(args): ToolCallView | undefined    // UI 呈现(pending)
  presentResult?(args, result): ToolResultView | undefined  // UI 呈现(completed)
}
```

> **关键**:tool body 返回的是 canonical lossless-JSON value,不是 ContentBlock。`output.render(args, value)` 把 value 投影成 model-facing content。这样 output schema 验证和 content 渲染分离。

### 9.3 并发调度

`executeToolCalls()` ([tool-calls.ts:60](../deepseek-harness/packages/core/agent-loop/src/tool-calls.ts#L60)):

- 按 `executionMode()` 分类:`parallel`(isConcurrencySafe=true)进 bounded rolling pool,`exclusive` 形成 barrier。
- pool 大小上限 `ctx.agentLoop.config.maxParallelToolCalls`。
- **结果按 model order 提交**:`commitReady()` 只在连续 slot 就绪时推进。
- **abort 处理**:已启动的 call drain 并提交,未启动的补 synthetic error result(保证 replay 有效)。
- scheduler failure:drain dispatches,不 fabricate recovery results。

### 9.4 PTC 模式(run_code)

`mode: 'ptc'` 时模型只看到 `run_code` 一个工具 + 生成的 SDK prompt。其他工具从 `run_code` 程序内调用。

```typescript
// tools/index.ts:1314
private collapses(name, scope, nested): boolean {
  return !nested && this.modeFor(scope) === 'ptc' && name !== RUN_CODE_NAME
}
```

- **model-direct call**(`nested=false`):非 `run_code` 名字被拒绝,返回 `UNKNOWN_TOOL` 带 "call from inside run_code" 提示。
- **nested sub-dispatch**(`parent` token set):可调任何可见工具。
- `mode: 'both'`:同时发 native schema + run_code。

### 9.5 审批集成

`ask` 决策经 `serviceAsk()` ([tools/index.ts:1679](../deepseek-harness/packages/core/tools/src/index.ts#L1679)) 路由到 `ctx.approval`:

```
allowed-once → allow
rejected     → deny("the user rejected tool X")
cancelled    → deny("approval for X was cancelled"), approvalCancelled=true
unavailable  → deny("no approval channel available")
```

无 approval service 时 degrade 到 deny(fail-closed)。

### 9.6 取消与 signal 融合

`fuseToolSignals(caller, wrapper)` ([tools/index.ts:1879](../deepseek-harness/packages/core/tools/src/index.ts#L1879)):caller signal 和 around-wrapper 替换的 signal 融合成一个 `AbortController`,任一 abort 都触发。dispatch-scoped,work settle 后 remove listener。

- body 未启动时 abort → `ABORTED_BEFORE_DISPATCH`
- body 已启动时 abort → `ABORTED`(但仍 drain 到 quiescence)

---

## 10. Capability Seam:三角色模式

这是 DSH 最核心的架构模式。一个 seam = Service Definition + Provider + Consumer,缺一不可。

### 10.1 完整示例:shell

| 角色 | 包 | 类/文件 | ctx key |
|---|---|---|---|
| **Definition** | `dsh-shell` | `ShellExecutor extends Service` ([shell/src/index.ts:64](../deepseek-harness/packages/shell/shell/src/index.ts#L64)) | `ctx.shell` |
| **Provider (local)** | `dsh-bash-local` | `LocalBashExecutor extends ShellExecutor` | 注册为 `ctx.shell` |
| **Provider (sandbox)** | `dsh-bash-sandbox` | `SandboxBashExecutor extends LocalBashExecutor` | 注册为 `ctx.shell`(替换 local) |
| **Consumer** | `dsh-tool-bash` | `defineTool()` + `inject=['tools','shell',...]` | 模型可见的 `bash` 工具 |

### 10.2 request→spec split

> **模板规则**:defaulting 是 owning implementation 的显式 `resolve(request): Spec` 步骤,绝不是 `run()` 里的隐藏 `?? default`。

```typescript
// shell/src/index.ts:84
abstract class ShellExecutor extends Service {
  abstract resolve(request: ShellExecRequest): ShellExecSpec   // 显式 defaulting 步骤
  abstract run(spec: ShellExecSpec): Promise<ShellRunResult>   // 只接受已 resolve 的 spec
  abstract start(spec: ShellExecSpec): ShellProcess            // 后台
}
```

`SandboxBashExecutor.resolve()` stamp per-call sandbox policy:

```typescript
// bash-sandbox/src/index.ts:85
override resolve(request: ShellExecRequest): ShellExecSpec {
  return { ...super.resolve(request), sandboxPolicy: request.sandboxPolicy ?? this.ctx.sandboxPolicy.resolve() }
}
```

### 10.3 one execution world

shell provider **不自己 spawn 进程**,而是 `inject=['subprocess']` 通过 `ctx.subprocess.spawn`:

```typescript
// bash-local/src/index.ts:103
export class LocalBashExecutor extends ShellExecutor {
  static inject = ['subprocess']
  // run() 内部调 ctx.subprocess.spawn(spec)
}
```

换 subprocess provider 到 E2B 远程沙箱,Bash/PTY/LSP 全跟着走,**零 provider fork**。后台进程生命周期绑 `ctx.subprocess` disposal——executor-only reload 不杀进程。

### 10.4 所有 seam 一览

| Seam | Definition | Providers | Consumer |
|---|---|---|---|
| **llm** | `LlmRuntime` | `dsh-llm-deepseek`, `dsh-llm-pi-ai` | agent-loop |
| **shell** | `ShellExecutor` | `dsh-bash-local`, `dsh-bash-sandbox`, `dsh-pwsh-*` | `dsh-tool-bash`, `dsh-tool-pwsh` |
| **subprocess** | `SubprocessRuntime` | `dsh-subprocess-local`, `dsh-subprocess-e2b` | shell providers |
| **sandbox** | `SandboxProvider` | `dsh-sandbox-local` | `dsh-bash-sandbox`, `dsh-fs-sandbox` |
| **fs** | `FileSystem` | `dsh-fs-local`, `dsh-fs-sandbox`, `dsh-fs-e2b` | `dsh-tool-fs`, `dsh-tool-fs-search` |
| **tools** | `ToolRuntime` | (各 tool 包 register) | agent-loop |
| **sessions** | `SessionStore` | (core) | agent-loop, projection |
| **subagents** | `SubagentRuntime` | `dsh-subagent-spawn-in-process`, `-fork`, `-acp`, `-claude-code`, `-codex` | `dsh-tool-subagent` |
| **web** | `WebRuntime` | `dsh-web-search-deepseek`, `dsh-web-fetch-http` | `dsh-tool-web` |
| **approval** | `ApprovalService` | `dsh-user-approval` | ToolRuntime (serviceAsk) |
| **sessionProjections** | `SessionProjectionRegistry` | (各 domain 包 register) | host readers, client carriers |

---

## 11. Scope:per-agent 注册

`packages/core/scope/src/`。一个 contribution(tool、prompt section、restriction、listener)是 global(所有 agent 可见)或 scoped(只对一个 agent 可见)。

### 11.1 机制

- **`ScopeKey = object`**:opaque,靠对象身份比较。一个 live agent 就是它自己 scope 的 key。
- **`createScope(ctx, key)`** ([scope/index.ts:137](../deepseek-harness/packages/core/scope/src/index.ts#L137)):`ctx.plugin(scope)` 造 fiber,`fiber.ctx.extend({ [kScope]: key })` 打 tag。通过这个 scoped ctx 的注册自动带 scope 身份。
- **`scopeParents` WeakMap**:存父子关系。`bindScopeParent(key, parent)` 建 link,有 cycle 检测。

### 11.2 两个方向

| 方向 | 机制 | 效果 |
|---|---|---|
| **注册可见性** | `ScopedLayers.chainLayers(scope)` 沿父链向上返回所有祖先 layer | child 看到祖先的注册(继承) |
| **事件路由** | `scopeTarget(base, key)` 的 filter:tagged listener 只在 tag 是 dispatch key **或其祖先**时通过 | 父 scope 的 listener 收到所有后代的事件(观察) |

> **关键设计**:注册可见性是 child 向上查祖先层,事件路由是 listener 向上匹配祖先。两个方向不对称但自洽。**scoped 注册不向下继承到 subagent**——subtree 行为用 lineage 数据(`parentSession`、`delegationDepth`)表达,不用 scope 层级。

### 11.3 shadowing

`ScopedLayers.merge()`:global layer + 沿链祖先层,最近 scope 的同名 entry 赢。

```typescript
// tools/index.ts:1142 — ToolRuntime.view()
private view(scope?: ScopeKey): ToolView {
  const layers = this.layers.chainLayers(scope)     // 祖先链
  const inherited = new Map(this.layers.global.tools.entries())
  for (const layer of layers) {
    if (layer === own) continue
    for (const [name, def] of layer.tools.entries()) inherited.set(name, def)  // 覆盖
  }
  // 自己的注册最后加,shadowing inherited
  if (own !== undefined) for (const [name, def] of own.tools.entries()) visible.set(name, def)
}
```

### 11.4 restriction

`tools.restrict({ allow, deny })` ([tools/index.ts:1061](../deepseek-harness/packages/core/tools/src/index.ts#L1061)):per-scope 过滤 **global** tool set(intersection)。只过滤继承的,不过滤自己 layer 注册的。restricted-away tool 在 prompt 和执行中都 absent,和 nonexistent 的无法区分。

---

## 12. 审批与权限

### 12.1 ApprovalService

`packages/interaction/user-approval/src/index.ts`。`ctx.approval`:

```typescript
class ApprovalService extends Service {
  // policy: 'ask'(默认,委托 answerers,无 answerer 时 fail-closed) | 'never'(自动 reject)
  async request(req: ApprovalRequest): Promise<ApprovalOutcome>
  // outcome: 'allowed-once' | 'rejected' | 'cancelled' | 'unavailable'
}
```

- 审计对(`approval/asked` + `approval/decided`)必须 turn-enclosed(bare event 在 turn 间是 crash-tail garbage)。
- `never` policy 在 dispatch 前决定,不受 listener 注册顺序影响。
- `setPolicy()` 切换策略 + `agent.inject()` 通知模型。

### 12.2 Permission presets

`dsh-permission-presets` 提供 sandbox + approval 的预设组合:

| 模式 | sandbox | approval |
|---|---|---|
| `read-only` | read-only | ask |
| `workspace-write`(默认) | workspace-write | ask |
| `danger-full-access` | danger-full-access | never |

环境变量 `DSH_PERMISSION_MODE` 覆盖。

### 12.3 Sandbox 升级

`dsh-tool-bash` 实现了 sandbox 升级流程:命令被 deny 后,可在同一 turn 用 `sandbox_permissions`(最窄的更宽模式)+ `justification` 重试一次。`approveEscalation()` 路由到 approval service。rejected 后该命令最终,不能 workaround。

---

## 13. 沙箱与执行世界

### 13.1 SandboxProvider

`packages/sandbox/sandbox/src/index.ts:158`:

```typescript
abstract class SandboxProvider extends Service {
  abstract confine(argv: readonly string[], policy: SandboxPolicy): ConfinedArgv
}
```

- **不 spawn**:只返回包装后的 argv + enforcement 事实。
- **policy per-call**:不固定在 provider 上。两个 consumer 可同时不同 policy。
- **fail-closed**:要么返回 enforcing argv,要么抛 `SandboxUnavailableError`。

### 13.2 本地后端 argv 包装

`packages/sandbox/sandbox-local/src/profiles.ts`:

| 平台 | runner | profile 构造 |
|---|---|---|
| **Linux (bwrap)** | `bwrap` | `--ro-bind / / --dev /dev --unshare-pid --proc /proc --die-with-parent` + workspace-write 时 `--tmpfs /tmp --bind root root` |
| **Linux (Landlock)** | 原生 addon `landlock-run` | `landlockGrantArgs({ readOnly: ['/'], readWrite: ['/dev/null','/tmp',root] })` |
| **macOS (Seatbelt)** | `sandbox-exec -p` | SBPL: `(version 1)(allow default)(deny file-write*)(allow file-write* (literal "/dev/null"))` + writable roots `(subpath "...")` |
| **Windows (ACL)** | restricted-token runner | per-workspace write SID(跨 session 复用)+ per-session 随机 private temp dir + SID(dispose 撤销) |

provider 选 chain(Linux: bwrap 优先 → Landlock fallback;macOS: Seatbelt;Windows: ACL),每个 rung functional probe 一次(`spawnSync` 跑 `true`),缓存结果。

### 13.3 denial vs runner failure

`ConfinedArgv` 带 `denialSignatures`(该后端的拒绝方言:EROFS for bwrap、EACCES for Landlock、EPERM for Seatbelt)和 `runnerFailureRules`(runner 自己挂了的 stderr 签名)。consumer 先检查 runner failure(命令没跑),再检查 denial(confinement 工作了但拒绝了写)。

### 13.4 E2B 远程沙箱

`packages/e2b/`。E2B 是 "one execution world" 的终极证明:

- `E2BRuntime extends Service` 占 `ctx.e2b`,共享一个 E2B SDK `Sandbox` handle。
- `E2BSubprocessRuntime extends SubprocessRuntime` 注册为 `ctx.subprocess`。
- `dsh-fs-e2b` 注册为 `ctx.fs`。

换 E2B 作为 subprocess + fs provider,**整个执行世界全移到远程 Linux sandbox**,零 provider fork。E2B SDK 的 `/bin/bash -l -c` 层用 `quoteE2BShellArg` 转义,`HOME` 随机化隔离 login shell。

---

## 14. Subagent 与 Workflow

### 14.1 Subagent 能力

`packages/subagent/subagent/src/index.ts`:`ctx.subagents`,named-provider 注册表。

```typescript
interface SubagentProvider {
  readonly capabilities: SubagentCapabilities   // agentOptions, outputSchema, depthLimit, toolFilter, persona
  readonly inheritsParentContext: boolean
  start(request: ResolvedSubagentStartRequest): SubagentRun          // one-shot
  prepareContinuable(): Promise<ContinuableCreateSpec>               // continuable
}
```

### 14.2 Provider 对比

| Provider | 继承父上下文 | model 选择 | 用途 |
|---|---|---|---|
| **spawn-in-process** | 否(`inheritsParentContext = false`) | 可选 | 全新 child agent,最廉价 |
| **fork-in-process** | 是(继承 event prefix seed) | 不选(保持相同,复用 KV cache) | fork child |
| **subagent-claude-code** | — | — | 委托到 Claude Code 产品 |
| **subagent-codex** | — | — | 委托到 Codex 产品 |
| **subagent-acp** | — | — | ACP 跨进程 |
| **subagent-dsh-sdk** | — | — | DSH SDK 跨进程 |

### 14.3 spawn 的 child 组成

spawn 的 child 在 **setup window**(创建后、session 发布前)应用:

- `agentOptions`:合并到父 route(provider/model/reasoningEffort)。
- `outputSchema`:scoped structured runtime(child 只输出符合 schema 的结构化结果)。
- `depthLimit`:递归深度上限(durable `delegationDepth`)。
- `toolFilter`:`agent.ctx.tools.restrict()` 限制 child 可用工具。
- `persona`:scoped shadowing persona section。

### 14.4 continuable children

不走 `SubagentRun`。`SubagentContinuationManager` 持有 `AgentHandle`,通过 child 自己的 inbox 排序 turn。`sendMessage` 在相邻 Agent 间 steer。

### 14.5 Ralph loop

`dsh-tool-ralph`:fresh-agent workflow,不可变 objective。每 round 是一个全新 child session(无父/前 child 对话 seed),共享 workspace + bounded Ralph handoff(结构化报告:status/summary/evidence/next steps/blocker)。`maxRounds` 上限(默认 64)。

### 14.6 Workflow

`dsh-workflow-worker-thread`:workflow 脚本在 worker thread 里跑,可 fan-out 多个 subagent。`dsh-tool-workflow` 是模型可见的工具。

---

## 15. Compaction:上下文压缩

`packages/compaction/compaction-basic/src/index.ts` 的 `BasicCompactionEngine`。

### 15.1 触发

`inject = ['llm', 'tokenMeter', 'sessions']`。用 `ctx.tokenMeter` 测 token 压力,超过 `thresholdRatio × contextWindow` 触发自动 compaction。

### 15.2 机制

- `summarize()` 是唯一子类化 hook,默认 `summarizeWithLlm` 调独立 summarization provider/model。
- compact 操作通过 `compactSurfaceRegion` 做 surface **`replace`**:替换一段 surface nodes 为单个 summary node,保留 cited source events(seq 记在 `sourceEventSeqs`)。
- **per-model policy override**:按 provider/model 给不同 threshold/retain。
- **overflow retry**:compact 后仍超窗口,重试有限次(`maxOverflowRetries`)。

### 15.3 手动 compaction

`/compact` 命令(`dsh-command-compact`):做一次低于自动阈值的压缩。

### 15.4 Tool result pruner

`dsh-compaction-tool-result-pruner`:在 conversation compactor 跑之前,先压缩超大的单个 tool result(`thresholdChars: 8192`,`headChars: 4096`,`tailChars: 1024`)。

---

## 16. Session Projection:增量状态折叠

`packages/session/session-projection/src/index.ts` 的 `SessionProjectionRegistry`(`ctx.sessionProjections`)。

### 16.1 设计

每个 domain 注册一个 **pure synchronous fold**:

```typescript
interface ProjectionDefinition<K, S> {
  key: K
  stateSchema: ZodType<S>
  init(header, inheritedEventCount): S                    // 空 log 初始状态
  apply(state: S, event: SessionEvent): S                 // 纯 transition(不变返回同引用)
  wire?: { viewSchema, view(state) }                      // client view(omit = host-only)
  stateVersion: number                                    // 持久化 cache invalidation
}
```

### 16.2 eager drive

registry 订阅 `session/event` 一次。每个 committed event eager drive 过**所有**注册 unit 的 `apply`。用 `Object.is` 引用比较判断变化(无变化零开销)。watermark 缓存 per-session per-unit cell。

### 16.3 读取

| 方法 | 用途 |
|---|---|
| `stateOf(session, key)` | 读 host typed state |
| `snapshot(session, keys?)` | 读 cropped client view(带 viewSchema 校验) |
| `cachedSnapshot(session, keys?)` | 只读已 materialized 的 cell(可能 trail live) |
| `checkpoint(session)` | 持久化 cache 写侧:`{key → {ver, seq, val}}` |

### 16.4 冷读 restore

`restore(checkpoint, events, baseSeq, header, inheritedEventCount)`:从持久化 checkpoint + tail 重放。`stateVersion` 不匹配的 row 丢弃;row 声称的 seq 超过 log end 的拒绝(检测 crash-repair truncation)。

---

## 17. SDK 协议

`packages/sdk/protocol/src/types.ts`。newline-delimited JSON-RPC over stdio。

### 17.1 请求面(3 个)

| Method | Params | Result | 说明 |
|---|---|---|---|
| `initialize` | `{ cwd, provider, model, reasoningEffort?, maxTokens? }` | `{ serverInfo: { name, version } }` | 进程级握手 |
| `session/prompt` | `{ sessionId, contentBlocks }` | `{ messageId }` | 一次用户 turn(未知 sessionId 懒创建) |
| `shutdown` | `undefined` | `{}` | 关闭 |

### 17.2 通知面(4 个)

| Notification | Payload | 说明 |
|---|---|---|
| `session.event` | `{ sessionId, event: SessionEvent }` | 流式 session-log event(全量) |
| `session.status` | `{ sessionId, status: 'idle'\|'running' }` | agent 状态转换 |
| `subagent.started` | `{ parentSessionId, childSessionId }` | 子 session 创建 |
| `subagent.finished` | `{ provider, agentId, parentSessionId, childSessionId, status, stopReason, lastAssistantMessage? }` | 子 agent 结束 |

### 17.3 TypeScript SDK

`packages/sdk/client/` + `packages/sdk/server/`。server 是 `dsh-sdk-app` bundle 挂载的 `HarnessSdkJsonRpcServer` 插件。

---

## 18. Typert:跨进程类型投影

`packages/typert/`。类型级 Host↔Wire 对象 lookup 系统,把同进程 Cordis service 方法跨 framed byte pipe 暴露。

### 18.1 机制

```typescript
// typert/protocol/src/types.ts
interface TypertLookup<Host, Wire> { ... }   // Host 对象 ↔ wire identity

// 业务包声明
declare module '@deepseek-ai/dsh-typert-protocol' {
  interface TypertLookupMap {
    session: TypertLookup<Session, SessionId>
    agent: TypertLookup<Agent, SessionId>
  }
}
```

`@Remote` 装饰器在 `TypertRemoteService` 子类上生成 Remote 方法:

```typescript
class LlmRuntime extends TypertRemoteService {
  @Remote listProviders(): LlmProviderInfo[] { ... }
  @Remote('discoverModels') async remoteDiscoverModels(...): Promise<...> { ... }
}
```

### 18.2 RemoteResult

```typescript
type RemoteResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: RemoteFailure }
```

carrier 失败折叠进 error 分支,consumer 不需要 try/catch。只有 assembly fault(arity、unmounted method、missing Context adapter)才 reject。

### 18.3 组成

| 包 | 职责 |
|---|---|
| `typert/protocol` | 共享类型协议 |
| `typert/generator` | 类型图生成器(从 declaration 生成 Remote 客户端代码) |
| `typert/loader` | 运行时加载器 |
| `typert/registry` | runtime registry(client/host adapter) |
| `api` | Host Gateway(BFF + RPC gateway) |

---

## 19. Client UI 架构

`packages/client/`,~97k 行,web/desktop 共用。完整架构参考 `docs/subsystems/web-client.md`。

### 19.1 双半架构

每个 DSH 包可以同时拥有 **Host 半**(Node.js,消费 `ctx.*` 业务服务)和 **Client 半**(浏览器,`dsh.client.platform: "web"`),也可以只有其一:

- `llm-deepseek` 只有 Host 半(provider 实现)。
- `ui-settings-models` 只有 Client 半(React 组件 + Remote 消费)。
- `api/session-controller` 两半都有:Host 侧 `SessionController` 管权威状态,Client 侧 `ClientSessions` 维护 React-free mirror。

两半之间**只走 typert remote**,不存在直接 import。依赖方向链:

```
Host state → Remote transport → Client model → UI adapter → Slots → React
```

| Layer | Owner | 职责 |
|---|---|---|
| Host application | `packages/api/*-controller` Host entries | 权威状态、持久化、mutation ordering、access policy、stream 生产 |
| Transport | `client/connection`, `api/gateway`, `api/remotes` | 建立 Client generation,暴露 `ctx.remote` 方法与 streams |
| Client models | `api/*-controller/client` | React-free mirror,resolve stream/unary race,持有 object identity |
| UI adapters | `client/ui-session`, `client/ui-workspace` | 把 model observables 转成 root/session-scoped standard slot sources |
| Composition | `client/ui-slots`, `client/ui-renderer` | 声明扩展位置,派生 props,绑 observable → React hooks,挂载 root tree |

用户动作反向回流:component callback → inject face 或 slot owner → `ctx.sessions` / `ctx.workspaces` / generated Remote → Host Controller → authoritative update → stream/event 投影回 Client。**presentation component 永远不收 `ctx`、transport 对象、或另一 feature plugin 的实现。**

### 19.2 Slots 系统

Slots 是 Web Client 的 typed React 组合系统。`dsh-client-ui-slots` 定义 React-free registry + type algebra;`dsh-client-ui-renderer` 绑 observable 到 hooks、渲染 tree、内部持有 React contexts。Feature plugin 通过 `ctx.slots.register()` 贡献 UI,**不 import 另一 feature plugin 的 component**。

#### 注册 API

```typescript
ctx.slots.register(
  {
    name: 'settings.section',   // slot key(必须在 SlotMap 中声明)
    id: 'models',                // list/keyed cell 的地址
    order: 10,                   // 排序(低值先渲染)
    label: () => t('nav'),       // 可选,locale-following thunk
    locale: 'settings.models',   // 可选,声明 locale namespace → 注入 t()
    inject: injected,            // 可选,inject factory(见下)
    children: {                  // 可选,声明 child slots(只有 owner 能声明)
      'settings.models.provider-card': { kind: 'keyed', scope: 'root' },
      'settings.models.footer': { kind: 'list', scope: 'root' },
    },
  },
  Component,
)
```

`ctx.slots.inject(key, callback)` 解决激活顺序问题:callback 在每次 slot 声明 lifetime 时运行,owner collapse 时移除其 effects,owner 重新 mount 时再运行。**当一个 feature 注入另一 package 拥有的 slot 时必须用 `inject()`,因为两者激活顺序未约束。**

```typescript
ctx.slots.inject('settings.section', () =>
  ctx.slots.register({ name: 'settings.section', id: 'models', order: 10 }, ModelsSection))
```

#### cardinality 与 scope

| Axis | Value | 含义 |
|---|---|---|
| cardinality | `single` | 一个 cell,priority winner 渲染 |
| cardinality | `list` | 按 `id` 寻址,`order` 排序 |
| cardinality | `keyed` | owner dispatch `entryKey`,匹配 cell 渲染 |
| cardinality | `chain` | 每个 entry 提供 `select(owner)`,priority 序首个非 null 结果渲染 |
| scope | `root` | 一个 root-scoped component + store instance |
| scope | `session-maybe` | 跟随当前 selection,但无 Session 仍可渲染 |
| scope | `session` | 需要已 resolved 的 Session binding |

#### Props 四股

组件收到的 props 由 binding site 组装,组件**永远不收 `ctx`**:

| Input | 声明者 | 类型 |
|---|---|---|
| owner values + standard scope values | `SlotMap` row + scope adapters | `PropsRuntime<K>` |
| authorized child renderers | registration 的 `children` keys | `PropsRenderSlots<S>` |
| selector hook + mutation callbacks | registration 的 `store` | `PropsStore<H>` |
| private data, callbacks, observable hooks | registration 的 `inject` factory | `InjectFace<I>` |

`inject` factory 在 plugin 的 `apply` 世界运行,可 close over 注入的 Cordis services,只返回组件需要的数据和 callbacks。其返回值中的保留 `hooks` compartment 接受 bare `getSnapshot`/`subscribe` source:

```typescript
const injected = (): ModelsSectionInjected => ({
  controller,
  operations,
  schema,
  t,
  hooks: { snapshot: controller.store },  // renderer 绑成 useSnapshot() hook
})
```

renderer 把 `hooks: { snapshot }` 转成 `useSnapshot(selector)` component prop,按 source identity 缓存 binding。组件**不收 source 本身**,也不直接调 `useSyncExternalStore`。

slot owner 可在 child declaration 里放 `inject` face(给所有 occupant 统一能力),其中 `hooks` 里的 function-valued member 是 hook factory,收 slot standard props + 可选 per-render `hookContext`,返回 constrained hook。`conversation.chat.node` 用此机制提供 `useTurnData(key)`。

### 19.3 Slot 层级

`root` 是唯一 built-in declaration,`ui-renderer` 调 `ctx.slots.renderSlot('root', {})`;所有 descendant 通过 owner entry 的 `renderSlot` / `renderSlotChain` prop 渲染。完整 shipped tree(见 `docs/subsystems/slots.md`):

```text
root
├─ sidebar
│  ├─ sidebar.brand.mark
│  ├─ sidebar.brand.name
│  ├─ sidebar.panellist
│  ├─ sidebar.footer.action
│  ├─ sidebar.workspaces
│  │  └─ sidebar.workspaces.directoryFlow
│  └─ sidebar.settings
│     ├─ settings.trigger
│     ├─ settings.header
│     ├─ settings.action
│     ├─ settings.close
│     ├─ settings.onboarding
│     └─ settings.section          ← list + root,可注入自定义 Settings 分区
│        ├─ settings.general.item
│        ├─ settings.models.provider-card
│        ├─ settings.models.footer
│        └─ settings.plugins.tab
│           └─ settings.plugin.item
├─ main
│  └─ main.conversation
│     ├─ conversation.session
│     │  └─ conversation.view
│     │     ├─ conversation.chat.node
│     │     │  ├─ conversation.chat.assistant-actions
│     │     │  ├─ conversation.chat.commandview
│     │     │  ├─ conversation.chat.turnTail
│     │     │  └─ tool.call.toolview
│     │     │     ├─ tool.call.images
│     │     │     └─ tool.view.cordis
│     │     ├─ conversation.message.images
│     │     └─ conversation.trajectory.images
│     ├─ conversation.session.header
│     │  ├─ conversation.session.header.lineage
│     │  ├─ conversation.session.header.actions
│     │  ├─ conversation.session.header.utilities
│     │  └─ conversation.session.header.corner
│     ├─ conversation.composer
│     │  └─ conversation.approval.detail
│     ├─ conversation.composer.bar
│     │  ├─ conversation.input.attachments
│     │  ├─ conversation.input.plan
│     │  └─ conversation.input.model
│     ├─ conversation.input.overlay
│     ├─ conversation.input.dock
│     ├─ conversation.composer.dock
│     ├─ conversation.input.left
│     ├─ conversation.input.right
│     ├─ conversation.hero.brand.mark
│     ├─ conversation.hero.workspace
│     │  └─ conversation.hero.workspace.directoryFlow
│     └─ conversation.hero.agentPreset
├─ rightbar
│  └─ rightbar.session
│     ├─ sidebar.right.pane.tab
│     │  └─ sidebar.right.tab.guide
│     ├─ sidebar.right.pane.tab.title
│     └─ sidebar.right.tab.menu.item
└─ shell.overlay
```

`settings.section` 是 `list` + `root` scope,feature 包通过 `ctx.slots.inject('settings.section', ...)` 注入自定义 Settings 分区。运行时可用 `cordis_inspect what:"client"` 查询 live tree;source catalog 由 `pnpm run gen-client-catalog` 从 `SlotMap` 声明 + `slots.register()` 调用点生成。

### 19.4 Host↔Client 通信

#### @Remote 装饰器

Host 业务 service 继承 `TypertRemoteService`(extends `Service`),构造时注册 service key + namespace:

```typescript
// packages/api/settings-controller/src/credentials.ts
export class CredentialsController extends TypertRemoteService {
  constructor(ctx: Context) {
    super(ctx, 'credentialsController', { namespace: 'credentials' })
  }

  @Remote
  async describe(refs: string[]): Promise<Record<string, CredentialInfo>> { ... }

  @Remote
  async set(ref: string, value: string): Promise<void> { ... }

  @Remote
  async unset(ref: string): Promise<void> { ... }
}
```

`super(ctx, serviceKey, { namespace })` 注册到 Cordis + 绑定 Typert Gateway。`@Remote` 装饰器在 prototype 上记录 versioned descriptor,`@Remote('exportName')` 可指定 wire method 名,`@Remote({ mode: 'stream' })` 声明 logical stream。

#### typert codegen

`typertPlugin`(tsdown 插件)在构建时生成两份产物:

- `./typert`(host 侧):`lib/typert.host.js` + `.d.ts`——strict descriptors、runtime codecs、declaration merges。
- `./remote`(client 侧):`lib/typert.remote-client.js` + `.d.ts`——typed client namespace contribution。

Client 侧 `api-remotes` assembly 选 generated contribution,通过 `ctx.remote.$mount(contribution)` 挂载 namespace,暴露 `ctx.remote.<namespace>` + session-scoped `agentCtx.remote.<namespace>`。

#### SRC fallback

不跑 codegen 时,Host 侧 Gateway 通过运行时反射读 `remoteMethods(service)` 发现 `@Remote` 标记的方法并 dispatch。**但 client 侧没有 typed namespace**——`ctx.remote.<namespace>` 不存在,只能走无类型的 generic dispatch。生产构建必须跑 codegen。

#### 调用链示例

```
Client: ctx.remote.credentials.set(ref, value)
  → Connection (request correlation, /api carrier, trust check)
  → API Gateway (dispatch, cancellation)
  → Host: CredentialsController.set(ref, value)
  → this.ctx.get('credentials') → CredentialProvider.set(branded, value)
  → RemoteResult 回传
```

Feature 包依赖 generated service face(`@deepseek-ai/dsh-api-remotes/client` 的 `import type`),不依赖 Gateway 实现或 Host package 的 runtime entry。

### 19.5 Client 插件 package.json

```json
{
  "name": "@deepseek-ai/dsh-client-ui-settings-models",
  "dsh": {
    "client": {
      "platform": "web",
      "inject": ["@deepseek-ai/dsh-client-ui-settings"],
      "external": ["@deepseek-ai/dsh-client-ui-settings"]
    }
  },
  "exports": {
    "./client": "./lib/client.js"
  },
  "peerDependencies": {
    "@deepseek-ai/cordis": "*"
  }
}
```

| `dsh.client` 字段 | 含义 |
|---|---|
| `platform` | 固定 `"web"` |
| `inject` | 依赖包名数组(factory arrival + plugin composition edges) |
| `external` | 可选,额外 module-table 请求(超出 baseline 的 specifiers) |

#### bundle 格式

Client bundle 是 **CJS closure-factory**。`tsdown.client.ts` 的 `outputOptions`:

```javascript
banner: `window.__ModuleLoader__.load({ id: ${JSON.stringify(id)}, factory: (require) => {`,
footer: 'return module.exports; } });',
intro: 'var module = { exports: {} }; var exports = module.exports;',
```

加载时 `window.__ModuleLoader__.load({ id, factory })` 注册 factory;materialize 时跑 factory,通过同步 `require` 解析 platform modules + 声明的 dynamic 依赖。

#### externals (PLATFORM_MODULES)

以下 specifier 是 module-table row,永远 external:

```typescript
// packages/client/web/src/platform.ts
export const PLATFORM_MODULES = [
  'react', 'react/jsx-runtime', 'react-dom', 'react-dom/client',
  '@deepseek-ai/cordis',
  '@deepseek-ai/dsh-client-store',
  '@deepseek-ai/dsh-client-ui-slots',
  '@deepseek-ai/dsh-client-ui-primitives',
  '@deepseek-ai/dsh-client-ui-dockkit',
] as const
```

非 externals 的 `@deepseek-ai/*` 包要么 **inline-safe**(wire/type 层,无 shared runtime identity),要么被 **purity gate 拒绝**(build-time error)。`INLINE_SAFE` regex 匹配 `dsh-typert-protocol`、`dsh-session`、`dsh-llm`、`dsh-file-reference` 等;generated `/remote` contribution 也 inline。其他 `@deepseek-ai/*` value import 是 cross-plugin 泄漏——必须通过 cordis service 协作。

`peerDependencies` 只需 `@deepseek-ai/cordis`(其余 framework 依赖由 shell 提供)。Node 半的 `dependencies` / `peerDependencies` / `optionalDependencies` 在 Node build 里作为 production externals。

### 19.6 现有 settings.section 例子

#### ui-settings-general — GeneralSection

简单场景:只有 `locale` + `children`,无 inject factory:

```typescript
// packages/client/ui-settings-general/src/client/index.ts
ctx.slots.inject('settings.section', () => ctx.slots.register({
  name: 'settings.section',
  id: 'general',
  order: 0,
  label: () => t('general.nav'),
  locale: 'settings',
  children: { 'settings.general.item': { kind: 'list', scope: 'root' } },
}, GeneralSection))
```

该包同时注册 `sidebar.settings` owner(`SettingsRoot`),声明 `settings.section` 等 child slots。`inject: ['slots', 'locale', 'connection', 'remote', 'remote.settings', 'settingsScope']`。

#### ui-settings-models — ModelsSection

完整场景:inject factory + hooks + Remote 订阅:

```typescript
// packages/client/ui-settings-models/src/client/index.ts
export const inject = [
  'slots', 'locale', 'remote', 'remote.credentials', 'remote.llm', 'remote.settings',
  'settingsScope', 'settingsSchema',
]

export function apply(ctx: ClientContext): void {
  const schema = createSettingsSchemaOperations(ctx.settingsSchema)
  const operations = createModelsOperations(ctx)
  const controller = new ModelsSettingsStore(ctx, schema, ctx.settingsScope.describe())
  const t = ctx.locale.bind(NS) as ModelsSectionInjected['t']

  const injected = (): ModelsSectionInjected => ({
    controller,
    operations,
    schema,
    t,
    hooks: { snapshot: controller.store },  // → useSnapshot() prop
  })

  // Pushed invalidations:订阅 settings/credentials/llm 事件刷新 mirror
  ctx.effect(() => {
    const refreshModels = (): void => { refreshIfLoaded(controller) }
    const disposers = [
      ctx.remote.$on('settings/document-updated', refreshModels),
      ctx.remote.$on('credentials/reference-updated', refreshModels),
      ctx.remote.$on('llm/adapters-updated', refreshModels),
      ctx.on('connection/reset', refreshModels),
    ]
    return () => { for (const dispose of disposers) dispose() }
  }, 'ui-settings-models: pushed invalidations')

  ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section',
    id: 'models',
    order: 10,
    label: () => t('nav'),
    inject: injected,
    children: {
      'settings.models.provider-card': { kind: 'keyed', scope: 'root' },
      'settings.models.footer': { kind: 'list', scope: 'root' },
    },
  }, ModelsSection))
}
```

两个包都遵循同一模式:`ctx.slots.inject('settings.section', () => ctx.slots.register({...}, Component))`。`inject()` 确保 registration 在 `settings.section` slot 声明上 ledger 之后才执行,不依赖 `ui-settings` 与 `ui-settings-models` 的激活顺序。`ui-settings` 通过 `settingsScope` 注入先于 `ui-settings-models` 激活,但这是 store 依赖,不是 slot 声明依赖。

### 19.7 品牌 slot 例子

三个 `single` + `root` scope 的品牌 slot 可被替换以实现品牌换肤:

- `sidebar.brand.mark` — owner props `{ size: number }`,展开侧栏 + 收起轨道都渲染
- `sidebar.brand.name` — owner props `{ children?: never }`,展开时在 mark 旁边
- `conversation.hero.brand.mark` — owner props `{ size: number, className?: string }`,空会话首屏

官方 `ui-brand-official` 包就是模板(仅在 `DSH_CLIENT_BUILD_PROFILE === 'official'` 时注入):

```typescript
// packages/client/ui-brand-official/src/client/index.ts
export function apply(ctx: ClientContext): void {
  if (process.env.DSH_CLIENT_BUILD_PROFILE !== 'official') return
  ctx.slots.inject('sidebar.brand.mark', () =>
    ctx.slots.inject('sidebar.brand.name', function* () {
      yield ctx.slots.register({ name: 'sidebar.brand.mark' }, OfficialBrandMark)
      yield ctx.slots.register({ name: 'sidebar.brand.name' }, OfficialBrandName)
    }))
}
```

社区插件(如 aishell-brand)去掉 build profile 门控,始终注入即可替换默认品牌。`single` slot 后注册者覆盖先注册者,非 official 构建无 `ui-brand-official`,品牌 slot 为空(shell 用 fish fallback),插件直接占据。

---

## 20. 聚合 profile 机制

DSH 的 `cordis.patch.yml` 支持一个 profile 聚合多个插件包。dsh-web 的 `scripts/aggregate.mjs` 是完整实现(shell 容错、client children 镜像、subpath exports);aishell-dsh-plugins 的简化版只做核心三件事。

### 20.1 aggregate.yml 清单

聚合包(如 `aishell-base`)手写 `aggregate.yml`:

```yaml
patchFrom:          # 子包目录,其 cordis.patch.yml insert 行被汇总
  - ../aishell-tokenhub
  - ../aishell-credentials
  - ../aishell-brand
deps:               # 子包目录,写进 package.json dependencies 为 workspace:*
  - ../credentials-store
  - ../aishell-tokenhub
  - ../aishell-credentials
  - ../aishell-brand
```

### 20.2 生成产物

`node scripts/aggregate.mjs` 生成两个文件:

- `cordis.patch.yml` — 汇总所有子包的 insert 行,row id 加 `aishell-` 前缀(命名空间化,避免与独立安装冲突)
- `package.json` — `dependencies` 字段填入 `workspace:*` 引用

```yaml
# AUTO-GENERATED — do not edit
# from ../aishell-tokenhub
- insert:
    - id: aishell-tokenhub
      name: '@huaweidevtools/aishell-dsh-tokenhub'
# from ../aishell-credentials
- insert:
    - id: aishell-client-credentials
      name: '@huaweidevtools/aishell-dsh-client-credentials'
```

### 20.3 独立安装 vs bundle

每个功能包有自己的 `cordis.patch.yml`(单行 insert),可被 `dsh plugin add` 单独安装:

```sh
dsh plugin --profile <name> add link:<repo>/packages/aishell-tokenhub
```

聚合包 `aishell-base` 一键全套:

```sh
dsh plugin --profile <name> add @huaweidevtools/aishell-dsh-base
```

聚合 bundle 的 row id 命名空间化(`aishell-*`),所以**聚合 bundle 和独立安装同一包可以共存**,不触发 loader 的 duplicate-entry-id 检查。

---

## 20. Desktop 应用

`apps/desktop/`(Electron)+ `apps/desktop-host/`。

### 20.1 架构

- Electron 在 signed application resources 里携带**精确的 dsh production runtime**。
- desktop-host 在 bundled Node.js 进程里加载 backend + client graph。
- renderer 通过 secure `dsh-app://` protocol 访问——**不开 web server、不开 loopback port**。
- Unary RPC / Remote streams / version-matched client assets 跨 versioned framed byte pipes。
- Node IPC 只用于生命周期控制。
- `$DSH_HOME/profiles/desktop` 存 external plugins + host-owned package links。

### 20.2 构建

`electron-builder` 打包,支持 mac arm64/x64、win x64。CI 通过 `.gitlab-ci.yml` 签名 + 上传。

---

## 21. Python SDK

`python/sdk/`。

### 21.1 HarnessClient

`python/sdk/src/deepseek_harness/client.py`:`subprocess.Popen` 启动 `dsh --profile sdk`,通过 stdio JSON-RPC 通信。

```python
@dataclass
class HarnessConfig:
    dsh_bin: str | None = None
    profile: str = "sdk"                    # 默认 profile
    patches: tuple[str, ...] = ()
    dsh_home: str | None = None
    cwd: str | None = None
    env: dict[str, str] | None = None
    initialize_timeout_seconds: float = 30.0
    request_timeout_seconds: float | None = None
```

### 21.2 Runtime wheel

`python/sdk-runtime/`:打包正常 `dsh` CLI 为 `deepseek-harness-sdk-runtime-<platform>-<arch>`,client 默认启动 `dsh --profile sdk` + 显式 Harness home。minimal example 选 `sdk-minimal` profile。

---

## 22. 启动调用链全追踪

`dsh --profile web "task"` 的完整启动链:

```
apps/cli/src/bin.ts:runCli()
  → parseDshArgs(process.argv)
  → runProfile({
      environment: loadLayeredEnv('dsh'),     # .env: inherited > project > home,bootstrap 名校验
      profile: 'web',
      patchFiles: [],
      args: ['task'],
    })

apps/cli/src/profile-boot.ts:runProfile()  [profile-boot.ts:282]
  → installProxyFromEnvironment(env)          # Node fetch 不自动读 proxy env,必须先装
  → composeProfile('web', [])
    → prepareProfile('web')                    # loadProfile + 重写空 root cordis.yml
    → healProfilesModuleFallback(...)
    → loadOptionalPatches(homePatchPath)       # $DSH_HOME/cordis.patch.yml
    → loadOverlayPatches(--patch files)
    → profile.layers.flatMap(layer => layer.patches)   # bundle layers
    → composeEntries([bundlePatches, profile.patches, homePatches, overlays])
    → resolveTelemetryPatch(DSH_TELEMETRY_DISABLED, hasRow)
  → boot('dsh', rootConfig, allPatches(composed), prepare=(hostCtx) => {
      hostCtx.provide(DSH_LAUNCH_ENVIRONMENT_KEY, environment)
      provideCmdline(hostCtx, { args, exit, ready })
    })

packages/boot/app-boot/src/index.ts:boot()  [index.ts:787]
  → ctx = new Context()
  → ctx.baseUrl = configDir
  → ctx.provide('dshHomePath', dshHomePath)
  → await ctx.plugin(Loader)
  → prepare(ctx)                               # host setup(provide env/cmdline/ready)
  → mountRootInclude(ctx, configPath, patches)
    → ctx.loader.builtins.include = Include
    → ctx.loader.builtins.group = Group
    → ctx.loader.create({ id:'include', name:'cordis:include', config:{ path, patches } })
      → Include 读 cordis.yml(空 [])
      → applyEntryPatches(base, flattenedPatches)   # 一次性应用全部 patch 层
      → 每个 entry 按 name 解析插件包,ctx.plugin(插件)
      → service-availability 驱动激活(inject 声明的 service 就绪后才激活)
  → await ctx.get('loader')?.await()           # 等整棵树 settle
  → assertEntriesActivated(ctx, 'dsh')          # 每个 enabled entry 必须 ACTIVE
  → return ctx

# 回到 runProfile:
  → if patchReload === 'live':
    → watchUserPatches(ctx, { filename: profile.patchPath, compose: composeLive })
    → watchUserPatches(ctx, { filename: homePatchPath, compose: composeLive })
  → appReady.commit()
  → return { ctx, shutdown }

# 插件树激活后,各 bundle/profile 的 row 依次 mount:
#   dsh-base: timer, hmr, llm, session, typert, agent, tools, shell, sandbox, fs,
#             subagent, workflow, skill, web, approval, permission, ...
#   web-app: webserver, websocket, client graph, ...
# web profile 是 live: cordis.patch.yml 编辑即时生效
```

---

## 23. 一轮对话调用链全追踪

用户发 "task" prompt 到模型回复 + 工具执行的完整链:

```
SDK session/prompt 请求(JSON-RPC stdio)
  → HarnessSdkJsonRpcServer 收到 { sessionId, contentBlocks }
  → ctx.agents.get(sessionId) 或懒创建 agent+session
  → agent.send(userMessage, 'next-turn', wakeup=true)

ReactLoopAgent.send()  [agent.ts:128]
  → inbox.splice('next-turn', ..., [message])
  → wakeDriver()

wakeDriver()  [agent.ts:187]
  → setPhase({ kind:'running', turn:lastTurn, step:0 })
  → loopCtx.agents.withInitiator(this, () => this.kick())

kick()  [agent.ts:225]
  → while (await this.turn()) {}

turn()  [agent.ts:269]
  → session.append('turn/start', { turn })
  → while (true):
    → preStep(target, { turn, step })  [agent.ts:240]
      → inbox.claim(target, turn)                    # 取消息
      → ctx.systemPrompt.assemble(context)           # 组装 prompt sections + tool schemas
      → runtimeContext.project()
      → dispatch.waterfall('agent/pre-step', { messages, ...position, signal },
            () => ({ kind:'enter', messages: context ?? claimed }))
        ↑ listener 可 rewrite/reject;reject → turnEnds={kind:'blocked'},return false

    → session.append('step/start', { turn, step })
    → step(decision)  [agent.ts:352]
      → prepareRequest(turn, step, signal)  [agent.ts:501]
        → session.requestHeader()                    # 增量 fold
        → dispatch.waterfall('agent/request', { turn, step, signal },
              () => seedConfig)
          ↑ listener 可改 config
        → ctx.llm.prepareCall(proposedConfig, signal)
          → registration = adapters.get(provider)
          → adapter.prepareCall(provider, model, signal)
            → resolveModel → normalizeModelInfo → resolveCallWithInfo
          → return PreparedLlmCall { config, retryPolicy, adapterDefaults, stream, ... }

      → systemPrompt.project(renderedPrompt, { inHistory, startsSeries })
        → session.append('system/message', { turn, step, message }, intent)
      → session.append('user/message', message, { surfaceOp:'append' })

      → buildRequest(config, preparedCall, tools, startsRequestSeries, signal)  [agent.ts:553]
        → session.append('request/header', { header, reason })
        → session.append('request/context', requestContext)
        → boundaryMessages = session.deriveMessages()      # ← 从 surface 投影 model history
        → deepFreeze(boundaryMessages) + Object.freeze
        → return markAgentLoopRequest(Object.freeze({ ...header.config, messages, tools, sessionId, signal }))

      → live = new AssistantStreamAttempt(sessionId, ++counter, ..., turn, step, emit)
      → stream = preparedCall.stream(request) ?? ctx.llm.stream(request)
        → ctx.waterfall('llm/stream', options, () => adapterStream(options, prepared))
          → adapter.prepareCall / resolveModel
          → projectFilesToText / projectImagesForTextModel
          → DeepSeek adapter: fetch + SSE → translate() 逐 delta → StreamChunk
      → live.start()
      → for await (chunk of stream): live.push(chunk)
        → accumulator.push(timed)   → durable stream
        → assembler.push(chunk)     → ContentBlock[]
        → emit({type:'chunk'})      → agent/assistant-stream frame
      → live.finish()

      → if finish.kind === 'error' | 'aborted':
        → live.settle('assistant/attempt', () => session.append('assistant/attempt', { turn, step, stream }))
        → dispatch.waterfall('agent/request-error', { ...failure, retryPolicy, signal },
              () => undefined)
        → if action?.kind === 'retry': continue    # 重试,不重复 assembly/pre-step
        → else: throw LlmError

      → else (success):
        → message = createAssistantMessage({ content: live.blocks(), source: { provider, model } })
        → live.settle('assistant/message', () => session.append('assistant/message',
            { turn, step, message, usage, stream }, { surfaceOp:'append' }))
        → if finish.kind === 'max-tokens': return { kind:'max-tokens' }
        → toolCalls = message.content.filter(b => b.type === 'tool-call')
        → if toolCalls.length === 0: return { kind:'completed' }
        → executeToolCalls(ctx, turn, step, toolCalls, signal, acceptContext)

executeToolCalls()  [tool-calls.ts:60]
  → 按 executionMode() 分组(parallel pool / exclusive barrier)
  → 每个 call:
    → ctx.tools[TOOL_RUNTIME_SCHEDULER].prepare(exec)  [tools/index.ts:1449]
      → createExecution(exec)
        → snapshotJsonValue(exec.arguments) + deepFreeze
        → if collapses(name, scope, nested): return final-result(UNKNOWN_TOOL 带 route 提示)
      → if callerCancelled: return final-result(ABORTED_BEFORE_DISPATCH)
      → ctx.waterfall('tools/pre-execute', exec, () => ({ kind:'allow' }))
        ↑ gate: allow / deny(reason) / ask(reason)
      → if ask: serviceAsk(exec, gate)
        → ctx.approval.request({ agent, toolName, callId, reason, signal })
        → allowed-once → allow; 其余 → deny
      → guardReason(exec)                           # monotonic,无法 force-allow
      → if denialReason: return post-result(denial)
      → return { kind:'dispatch', exec }

    → ctx.tools[TOOL_RUNTIME_SCHEDULER].dispatch(exec)  [tools/index.ts:1559]
      → ctx.waterfall('tools/execute', mutableExec, () => dispatchToolBody(exec))
        ↑ around-dispatch wrapper(可换 signal)
      → dispatchToolBody(exec):
        → fuseToolSignals(callerSignal, wrapperSignal)
        → tool = resolveExecution(name, scope, nested)
        → tool.execute(args, exec)                  # 真正跑工具
        → createSuccessResult(exec, tool, returned):
          → validate output.schema
          → tool.output.render(args, value) → content
          → tool.output.presentationMeta(args, value) → meta
      → normalizeDispatchResult(exec, result)
      → return { kind:'post-result', result }

    → ctx.tools[TOOL_RUNTIME_SCHEDULER].finalize(exec, result)  [tools/index.ts:1599]
      → ctx.waterfall('tools/post-execute', exec, result, () => ({ kind:'accept' }))
        ↑ accept(可选 replace content/value) / block(feedback → isError)
      → applyFinalContent(exec, result)             # tool 的 finalizeContent
      → materializeFinalResult(result)               # snapshot + deepFreeze
      → notifyResult(exec, result): ctx.emit('tools/result', exec, result)

    → appendToolResult(session, turn, step, block, result, callSeq)
      → session.append('tool/result', { turn, step, message, error?, meta? },
          { surfaceOp:'append', sourceEventSeqs:[callSeq] })

  → 结果按 model order 提交(commitReady)
  → return { concluded }  # result.concludesTurn === true 时 concluded

# 回到 step():
  → return concluded ? { kind:'completed' } : null

# 回到 turn():
  → session.append('step/end', { turn, step })
  → if turnEnds && inbox.nextStep.length === 0:
    → dispatch.serial('agent/turn-stopping', { turn, signal })
  → if turnEnds && inbox.nextStep.length === 0: break
  → target = 'next-step'   # 下一个 step 用 next-step target

  → session.append('turn/end', { turn, reason: turnEnds })
  → if inbox.hasPending: return true   # 还有 pending,继续下一个 turn
  → return false                        # 没了,kick() 退出
```

---

## 24. 定制开发手册

### 24.1 加一个模型可见的工具

**最简模板**:

```typescript
// my-tool/src/index.ts
import { defineTool } from '@deepseek-ai/dsh-tools'
import { z } from '@deepseek-ai/schemastery'

export const name = 'my-tool'
export const inject = ['tools']

export function apply(ctx) {
  return ctx.tools.register(defineTool({
    name: 'my_tool',
    description: '做某件事',
    parameters: {
      type: 'object',
      properties: {
        input: { type: 'string', description: '输入' }
      },
      required: ['input'],
    },
    output: {
      schema: { type: 'object', properties: { result: { type: 'string' } }, required: ['result'] },
      render: (args, value) => [{ type: 'text', text: value.result }],
    },
    async execute(args, exec) {
      const { input } = args as { input: string }
      // exec.signal 是 AbortSignal,异步工作要观察它
      // exec.deferContext(userMessage) 可延迟 context 到 result 后
      // exec.concludeTurn() 可标记 turn 完成
      return { result: `处理了: ${input}` }
    },
  }))
}
```

**挂载**(在 profile 的 `cordis.patch.yml`):

```yaml
- insert:
    - id: my-tool
      name: './my-tool'   # 相对路径,或包名 @deepseek-ai/dsh-my-tool
```

**UI 呈现**(可选):

```typescript
presentCall(args) { return { type: 'card', card: { kind: 'generic', title: 'My Tool', ... } } }
presentResult(args, result) { return { type: 'card', card: { kind: 'generic', ... } } }
```

### 24.2 加一个 LLM provider

实现 `LlmAdapter` 抽象类:

```typescript
import { LlmAdapter, LlmError } from '@deepseek-ai/dsh-llm'

class MyAdapter extends LlmAdapter {
  async *stream(options) {
    // options.messages: Message[]（含 content blocks）
    // options.tools: ToolSchema[]
    // options.signal: AbortSignal
    // options.provider, options.model, options.maxTokens, options.reasoningEffort

    // yield StreamChunk:
    //   { type: 'block-start', index, kind: 'text'|'reasoning'|'tool-call' }
    //   { type: 'block-delta', index, delta: { type: 'text', text } }
    //   { type: 'block-end', index }
    //   { type: 'finish', reason: { kind: 'stop'|'tool-calls'|'max-tokens' } | { kind:'error', failure } | { kind:'aborted', failure } }
    //   { type: 'usage', usage: { inputTokens, outputTokens, totalTokens?, cacheReadTokens?, reasoningTokens? } }

    // adapter throw → 自动变 finish chunk
  }

  async resolveModel(provider, model) {
    return { provider, id: model, name: model, context: { contextWindow: 128000 } }
  }
}

export const inject = ['llm']
export function apply(ctx) {
  ctx.llm.registerAdapter(['my-provider'], new MyAdapter())
}
```

### 24.3 加一个新 capability seam

设计三角色(以 `my-cap` 为例):

```typescript
// my-cap/src/index.ts — Service Definition
import { Context, Service } from '@deepseek-ai/cordis'

declare module '@deepseek-ai/cordis' {
  interface Context {
    myCap: MyCapability
  }
}

export abstract class MyCapability extends Service {
  constructor(ctx: Context) { super(ctx, 'myCap') }
  abstract doThing(input: string): Promise<string>
}

// my-cap-local/src/index.ts — Provider
export const inject = ['myCap']  // 不需要,Provider 注册 service,不消费它
export function apply(ctx) {
  // 注册为 ctx.myCap
  ctx.plugin(class extends MyCapability {
    async doThing(input) { return `done: ${input}` }
  })
}
// 注意:实际用 ctx.plugin() 或 schemastery Config class

// my-tool/src/index.ts — Consumer
export const inject = ['tools', 'myCap']
export function apply(ctx) {
  ctx.tools.register(defineTool({
    name: 'my_thing',
    ...
    async execute(args, exec) {
      return { result: await ctx.myCap.doThing(args.input) }
    },
  }))
}
```

### 24.4 加一个 capability 的 provider

不需要新建 seam,只换/加 provider。例如加一个远程 shell backend:

```typescript
import { ShellExecutor } from '@deepseek-ai/dsh-shell'

class RemoteShellExecutor extends ShellExecutor {
  static inject = ['myRemoteConn']   // 你的远程连接 service

  resolve(request) {
    // 显式 defaulting:request → spec
    return { command: request.command, timeoutMs: request.timeoutMs ?? 30000, ... }
  }

  async run(spec) {
    // 通过你的远程协议跑命令
    return { exitCode, stdout: { text, truncated: false }, stderr: { text, truncated: false } }
  }

  start(spec) {
    // 后台进程 handle
  }
}
```

在 profile patch 里替换 `bash-sandbox` row 的 `name` 指向你的包。

### 24.5 拦截请求/工具/turn

注册 event listener:

```typescript
export const inject = ['agentLoop']  // 或具体 service
export function apply(ctx) {
  // 拦截每个 step 前的输入
  ctx.on('agent/pre-step', (agent, payload, next) => {
    // payload: { messages, turn, step, signal }
    // 可 rewrite messages,或 reject(关闭 turn)
    // 必须调 next() 委托(除非短路)
    return next()
  })

  // 拦截 model request config
  ctx.on('agent/request', (agent, { turn, step, signal }, next) => {
    return next().then(config => ({ ...config, reasoningEffort: 'high' }))
  })

  // 观察工具结果(emit,不阻塞)
  ctx.on('tools/result', (exec, result) => {
    console.log(`tool ${exec.name} → isError=${result.isError}`)
  })

  // 停止 turn(serial,无 next)
  ctx.on('agent/turn-stopping', (agent, { turn, signal }) => {
    // 只观察,不能委托
  })
}
```

### 24.6 给某 agent 不同工具集

通过 agent preset 的 setup window:

```typescript
// 在 agent 创建的 setup 回调里
ctx.agents.create({
  sessionId,
  setup: (agent) => {
    // 通过 agent.ctx 注册 scoped 工具/restriction/persona
    agent.ctx.tools.restrict({ allow: ['bash', 'read', 'write'] })  // 只允许这三个
    agent.ctx.tools.register(myScopedTool)                           // 该 agent 专属
    agent.ctx.systemPrompt.section({ name: 'persona', text: '你是...', ... })
  },
})
```

### 24.7 加 durable session 状态

扩展 `SessionEventMap`:

```typescript
declare module '@deepseek-ai/dsh-session/types' {
  interface SessionEventMap {
    'my-domain/state': {
      field1: string
      field2: number
    }
  }
}

// 追加事件
session.append('my-domain/state', { field1: 'x', field2: 42 })
// 注意:非 surface event 不带 SurfaceOp;surface event(system/user/assistant/tool)才需要

// 注册 projection 让 host/client 读
ctx.sessionProjections.register({
  key: 'my-domain',   // 需在 SessionProjectionStateMap 声明
  stateSchema: z.object({ field1: z.string(), field2: z.number() }),
  init: () => ({ field1: '', field2: 0 }),
  apply: (state, event) => event.type === 'my-domain/state' ? event.data : state,
  wire: { viewSchema: ..., view: (s) => s },
  stateVersion: 1,
})
```

### 24.8 自定义 profile

```sh
# 创建
dsh --from-default-profile web myprofile

# 编辑 $DSH_HOME/profiles/myprofile/cordis.patch.yml
```

```yaml
# 替换默认 model
- id: agent-default-model
  config:
    provider: deepseek-official
    model: deepseek-reasoner

# 禁用某工具
- id: tool-web
  disabled: true

# 加自己的插件
- insert:
    - id: my-plugin
      name: './my-plugin'
      config:
        myOption: 42

# 条件挂载
- insert:
    - id: my-linux-only-plugin
      name: './my-plugin'
      disabled: !!js process.platform !== 'linux'
```

### 24.9 加 session 存储后端

实现 `SessionPersistence`:

```typescript
import { SessionPersistence } from '@deepseek-ai/dsh-session-persistence'

class MyPersistence extends SessionPersistence {
  async create(meta, options) { /* 存 header + seed events,返回 handle */ }
  async open(id, options) { /* 读或写打开,返回 handle */ }
  async stat(id) { /* 轻量观察(不读全 log) */ }
  async list() { /* 列表 */ }
  async export(id) { /* 完整导出 */ }
}
```

在 profile patch 里替换 `session-persistence-jsonl` row。

### 24.10 常用命令

```sh
pnpm install                 # 安装（node ^22.19 || >=24）
pnpm run test                # 单元测试
pnpm run test:coverage       # CI coverage gate（per-file 100% on packages/*/*/src）
pnpm run test:e2e            # real-API 测试（无 DEEPSEEK_API_KEY 自跳过）
pnpm run test:snapshot       # keyless recorded-session replay
pnpm run typecheck
pnpm run lint                # oxlint
pnpm run build               # tsc + tsdown
pnpm dsh --profile web       # 从源码跑 web
dsh --profile web --dump-config   # 打印组合树
```

---

## 25. 工程规范与约定

### 25.1 核心约束

| 约束 | 含义 |
|---|---|
| **model-visible ⟺ logged** | 任何到达 model request 的东西必须能从 session log 重建,有 invariant 断言 |
| **plugins, not loop changes** | 新行为挂在 extension point 上,改 `agent-loop` 要更新 architecture.md |
| **opaque ids 用 Branded** | `SessionId`、`SessionSeq`、`ToolCallId` 等,用 `Branded<B>`,不是 bare `string` |
| **registrations are effects** | 所有注册走 `ctx.effect()`/`ctx.on()`,返回 disposer |
| **waterfall listeners MUST call next()** | 不调就短路 |
| **switch on discriminant tags** | closed union 用 `assertNever`,merge-extensible 走 documented default |
| **explicit > implicit at boundaries** | defaulting 是显式 `resolve()` 步骤,不是隐藏 `?? default` |
| **misconfiguration fails loud** | load 时自包含的配置错误立即 throw,不静默跳过 |

### 25.2 边界校验

**trust TypeScript at typed same-process boundaries**:不为静态接口要求的值加 runtime validation/fallback/hostile-input 测试。只在这些边界校验:

- parser/config
- queued
- model/tool JSON
- durable/file
- worker
- process
- wire

### 25.3 文档

- 每个非平凡改动配 **Agent Note**(`.agents/notes/`),只有机械/局部编辑豁免。
- 每个 `.md` 有 `.zh.md` + `.i18n.yaml`。
- client UI copy 走 typed dictionary + `t()`。
- `verify-export-jsdoc` 强制每个 export 有 JSDoc。

### 25.4 测试

- `test:coverage`(不是 `test`)是 CI coverage gate,per-file 100%。
- 每个 non-trivial model/product-visible 改动更新 keyless recorded-session snapshot。
- capability seam 要覆盖 lifecycle 路径 + transcript 输出。
- fixture 在 macOS/Linux replay;fix fixtures,not normalizers。

### 25.5 TODO 语义

`FIXME`(紧急)/ `TODO`(待办)/ `XXX`(隐患),按 urgency。

### 25.6 文件规范

- ESM everywhere(`"type": "module"`)。
- 跨包用包名,本地相对 import 用 `.ts`。
- 文件末尾恰好一个 trailing newline。
- 每个 npm 包是 `@deepseek-ai/dsh-<name>`,vendored 包重 scope 到 `@deepseek-ai/` 且 `private: true`。

---

## 26. 术语表

| 术语 | 定义 |
|---|---|
| **Cordis** | DSH 之下的插件框架(vendored),插件贡献 service/event/effect 到共享 context |
| **profile** | 命名组合,列 bundle + 持 patch.yml + out-of-tree 插件 |
| **bundle** | Cordis config row 的分发格式(cordis.patch.yml) |
| **turn** | 一次 admitted input 的排空,以模型/工具停止或终端策略结束 |
| **step** | 一个 model request + 它触发的工具执行;turn 含零或多个 step |
| **round** | 外层策略迭代(如 goal round、Ralph round),不是每个 turn |
| **seam** | 可替换能力,三角色:Definition / Provider / Consumer |
| **scope** | per-agent 注册单元;global 或 scoped(一个 agent) |
| **scope key** | opaque 身份,对象身份比较;live agent 是自己 scope 的 key |
| **shadowing** | scoped tool/section 替换同名 global,只对该 scope |
| **restriction** | per-scope 过滤 global tool set(intersection) |
| **surface** | message-producing event 的有序 seq 视图,deriveMessages 的源 |
| **SurfaceOp** | `'append'` 或 `{op:'replace', startSeq, endSeq}`(compaction) |
| **SessionEventMap** | merge-extensible 的事件词汇表 |
| **SESSION_FORMAT_VERSION** | 当前 3,只有结构性变更才 bump |
| **PreparedLlmCall** | 一次性 model generation 绑定(防 HMR 跨 generation) |
| **PTC mode** | `run_code` 折叠:模型只看 run_code,其他工具从程序内调 |
| **Ralph loop** | fresh-agent workflow,不可变 objective,每 round 全新 child |
| **projection** | pure fold over session events,watermark 缓存,增量 drive |
| **Typert** | 类型级 Host↔Wire lookup,`@Remote` 生成跨进程方法 |
| **RemoteResult** | `{ok:true, value} \| {ok:false, error}`,carrier 失败折叠进 error |
| **Agent Note** | 设计决策记录,每个非平凡改动必须配 |
| **dsh-base** | web/headless/sdk/acp 共享的第一层 bundle |
| **one execution world** | shell/subprocess/fs 共享执行世界,换 provider 全跟着走 |
| **request→spec split** | 显式 `resolve(request): Spec` 步骤,`run()` 只接 spec |
| **fail-closed** | 无 approval/无 sandbox 时拒绝,不静默 passthrough |

---

> **结语**:这份文档覆盖了 DSH 从启动到对话、从架构到定制、从概念到代码行的全部内容。遇到具体问题,用目录定位章节,用 `文件:行号` 引用去 DSH 源码确认细节。定制开发时,先想"这是哪个 seam 的哪个角色"或"这是哪个 extension point",然后照第 24 章的模板动手。

---

**版本与维护**:

- 本文基于 DSH `0.1.6-alpha.2` 撰写。DSH 升级后,API 可能 break——以 DSH 仓库的 `.agents/notes/`、`CHANGELOG` 和 `pnpm run typecheck` 为准。
- 代码引用的 `文件路径:行号` 会随 DSH 演进而偏移,定位时以文件名 + 函数/类名为锚点,行号作辅助。
- 发现本文内容过时或有误,在本仓库提 issue 或直接提 PR。
