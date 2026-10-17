# aishell-credentials 凭据状态识别修复方案

> 目标读者：aishell-dsh-plugins 仓库维护者。
> 背景：环境部署中遇到「设置界面不识别已存在的 keyring 凭据」问题，环境侧已用单点热修
> （`/root/workspace/aishell-credentials-fix/`）验证通过。本方案把修正落回**包源码**，随
> 版本发布替换热修。
>
> 本文是对环境侧 `upstream-remediation-plan.md` 的**校正版**：经对照仓库源码与框架包
> （`@deepseek-ai/dsh-settings@0.2.0-rc.1`、`dsh-config-editor`、`cordis-plugin-loader`，
> 与环境版本一致）及本仓 `docs/memory.md` §2/§3/§7 逐项验证后，对环境方案的若干归因与
> 文件位置做了修正。凡与原方案不同处，均标注「校正」并给出依据。

---

## 1. 问题与根因

### 1.1 现象

模型可用（aishell-llm 网关适配器每次请求实时从 keyring 读 AK/SK），但设置界面不识别
已存在的 keyring 凭据：

- 模型页 AI Shell 行黄色状态点：`未就绪 — 凭据未配置（在 设置 → AI Shell 中保存 AK/SK）`
- composer 下方账号 chip / New Session hero chip：`未配置华为云 IAM 凭据`（warn 色）
- 实时路由 `GET /api/aishell/credentials` 却返回 `{"configured":true,"accountName":""}` ——
  库里有、界面没有，且 `accountName` 恒空。

### 1.2 三条数据通路

| 通路 | 读什么 | 时机 | 结果 |
|---|---|---|---|
| A. 模型调用 | keyring（service `aishell-dsh`，AK/SK/STS） | 每请求实时读 | 可用 ✓ |
| B. 设置界面状态 | settings 文档命名空间 `aishell-client-credentials`（volatile 字段） | **仅插件启动时对账一次** | 停在旧状态 ✗ |
| C. hwcloud 栈 | `hwcloud:` keyring 域（base64） | 与本包无关 | 正常 |

浏览器端订阅链（不变）：settings 文档 → `configForms` 服务 → 客户端 `createSnapshotStore`
→ 三处 UI（模型页圆点 / 两个账号 chip / 设置栏目字段状态点）。

### 1.3 四个缺陷（核对后）

| # | 缺陷 | 真实位置 | 状态 |
|---|---|---|---|
| D1 | **一次性对账，无重查**：`apply()` 只在启动时读一次 keyring；无定时器/监听/GET 钩子 | `src/index.ts` apply() 尾部 | ✅ 确认，主因 |
| D2 | **else-if 链吞掉账号名回填**：启动对账把「补齐 stored」与「补齐 hint」建成互斥分支，第三支（IAM 校验回填账号名）启动时不可达 | `src/index.ts` apply() 尾部 | ✅ 结构确认，**前提表述需校正**（见 1.4） |
| D3 | **UI 判据错位**：两个账号 chip 以 `accessKeyIdHint` 非空为「已配置」判据；模型页圆点却以 `credentialsStored` 为准 | `src/client/AishellAccountHint.tsx`、`AishellHeroChip.tsx` | ✅ 确认，**文件位置需校正**（环境方案点名的 section 不存在该判据，且漏了 HeroChip） |
| D4 | **读回基准不可靠**：环境方案称 `configure({auto:false})` 切断了「记录值回流 config」 | `src/index.ts` | ⚠️ **症状真、机制假**（见 1.5） |

### 1.4 D2 前提校正

环境方案断言：`stored`（`credentialsStored`）每次启动从 volatile 默认值 `false` 出发、
记录值不持久化，因此「重启也不收敛」。

**框架实际行为**（依据）：
- `settings.mutate` → `configEditor.edit` 把值**写进 profile patch 文件**（`dsh-config-editor/lib/index.js:99-110`，
  仓库 `docs/memory.md` §3.2 展示了持久化后的 patch 形状 `credentialsStored: true`）。
- loader 的 `_commitVolatile` **同步更新运行中插件的 volatile 引用**（`cordis-plugin-loader/lib/index.js:393-425`）。
- volatile 字段重启后从 profile patch 读回（`dsh-settings` 的 `describe()` 走
  `plainConfig(entry.fiber.config)` 投影当前值）。

因此真实后果比环境方案描述的轻一档：**第一次重启**补上 `credentialsStored`（圆点绿、chip 仍黄），
**第二次重启**才能走进 else-if 第三支补账号名。环境里「重启也不收敛」的现象，本质是环境
首次写入晚于启动（D1）叠加 D2 的分支不可达——重启对账时 hint 分支仍因 stored 刚被置真而
不可达。**独立分支的修复方向依然正确**，只是理由要改写：不是「stored 恒 false」，而是
「互斥结构使 hint 分支在 stored 刚补齐的那次启动不可达，需多次重启才收敛」。

### 1.5 D4 机制校正

环境方案称 `ctx.settings.configure({ auto: false }, ctx.fiber)`「退出了自动应用，记录值
不回流 config」，是 `GET` 路由 `accountName` 恒空的根因。

**框架实际行为**：
- `configure(presentation, owner)` 注册的是**设置页自动生成策略**，只影响 `autoGenerate`
  字段（`dsh-settings/lib/index.js:364-381`，`describe()` 在 `:426` 读
  `this.presentations.get(entry.fiber)?.auto ?? true`），**与配置回流无关**。
- 真实回流链路见 1.4：`mutate` → `configEditor.edit` 写 patch → `_commitVolatile` 更新
  运行中插件的 volatile 引用。`configure({auto:false})` 的真实用途是**抑制框架自动生成的
  设置页**（因为本包浏览器端自己渲染 section，见 `src/index.ts:469` 注释）。

**环境里 `accountName` 恒空的真因**：hint 从未被记录。D1 让启动对账错过 keyring 首写时机，
D2 让 hint 分支在启动路径不可达——hint 一直是 schema 默认空串，`config.accessKeyIdHint.get()`
读回自然是空。

**对修复的影响**：内存镜像（`recordedStored`/`recordedHint`）这个补救**仍值得保留**，但
理由要改：
- 让 `GET` 的 `accountName` 在 `mutate` 落盘前立即可读（`recordStatus` 同步更新镜像，
  而 `config.accessKeyIdHint.get()` 要等 `_commitVolatile` 回流，有微秒级窗口）；
- 在 `ns === undefined`（无 Loader 行挂载、无 profile 文档可写）时，`recordStatus` 是
  no-op，镜像仍是 GET 路由的唯一读回来源。
- **绝不能**把「`auto:false` 切断回流」写进源码注释——那是错误机制，会误导后续维护者。

### 1.6 因果链

```
外部写入（sync-hw-creds 每分钟同步 / 用户 hwcloud keyring set）
   │
   ├─ D1：应用已启动，一次性对账早已跑完（当时 keyring 为空）
   │      → 启动后的写入对界面不可见                    → 圆点黄、chip 黄
   │
   ├─ （用户重启应用：）
   │      D2：重启后对账仍是一次性 else-if 链
   │      → credentialsStored 被补齐（圆点变绿 ✓）
   │      → 但 hint 分支不可达，hint 永远为空
   │      └─ D3：两个 chip 把 hint 缺失误报为「未配置」   → 圆点绿、chip 黄的割裂
   │
   └─ D4（症状，非独立根因）：GET 路由 configured 实时读库（true）
          而 accountName 读未被记录的 hint（""）          → 「矛盾」的 API 信号
```

### 1.7 时间线（环境实测）

| 时间 | 事件 |
|---|---|
| 11:42:59 | DSH 应用启动，启动对账运行——keyring 为空 → 状态定格 false/"" |
| 11:43:40 | `hdspace-envsync` 注册每分钟 cron `sync-hw-creds` |
| 11:44:00 | 首次同步，`@aishell-dsh` 域三 key 落地——**晚于启动对账 62 秒** |
| 11:53 | 用户观察：圆点黄、chip 未配置；keyring 里凭据已存在 |
| 14:10:44 | 应用环境侧热修并重启 → `{"configured":true,"accountName":"hw026763134"}` |

---

## 2. 整改目标与非目标

**目标**

- **G1 状态可重推导**：启动后对 keyring 的任何写入，≤30s 内反映到界面，无需重启。
- **G2 启动对账语义正确**：有凭据 → 必回填账号名（IAM 校验）；无凭据 → 必复位。
- **G3 UI 判据统一**：凭据「已配置」以 `credentialsStored` 为准；账号名仅作展示，
  校验未完成不算「未配置」。
- **G4 读回即时**：GET 路由 `accountName` 读内存镜像，不依赖 config 回流时序。
- **G5 行为可测试**：reconcile 决策表有 spec 覆盖，用 `MemoryBackend` + 假 verify，
  不碰真实 keyring/IAM（遵循 `docs/memory.md` §15）。

**非目标**

- 不改凭据存储后端（keyring / fingerprint / memory）与 `FailoverStore` 语义。
- 不改浏览器端订阅通道（settings 文档 → configForms → 快照 store）。
- 不合并 `hwcloud:` 域与 `aishell-dsh` 域（另案，见 §7）。
- 不动 aishell-llm 的请求路径（每请求实时读 keyring，本来就正确）。

---

## 3. 源码改动清单

源码布局：

```
packages/aishell-credentials/
├── src/
│   ├── index.ts                    ← 服务端：D1/D2/D4 的全部改动
│   ├── verify.ts                   ← （可选抽出，见 3.1.6）
│   └── client/
│       ├── credential-status.ts    ← 快照形状：加 credentialsStored（供 Settings 状态点）
│       ├── AishellAccountHint.tsx  ← 维持二态判据（D3，刷新由服务端 reconcile 保证）
│       ├── AishellCredentialsSection.tsx ← 无判据改动（校正）
│       ├── AishellHeroChip.tsx     ← 维持二态判据（D3，环境方案遗漏此文件）
│       └── locales.ts              ← 无新文案（二态复用既有 unconfigured）
└── tests/
    ├── routes.spec.ts              ← 既有，无需改
    ├── reconcile.spec.ts           ← 新增（D1/D2/D4）
    └── credential-status.spec.ts   ← 新增（D3，可选）
```

### 3.1 `src/index.ts`（服务端，核心改动）

#### 3.1.1 改动 ①（D4 校正版）：状态镜像

在 `apply()` 内、`recordStatus` 定义之前加内存镜像，并在 `recordStatus` 里同步镜像。
注释写**真实理由**（即时读回 + 无 Loader 行场景），不写环境方案的错误机制：

```ts
  // Memory mirror of the status this plugin last recorded.
  //
  // `recordStatus` writes through `ctx.settings.mutate`, which persists into
  // the profile patch and flows back into this plugin's volatile config via
  // the loader's `_commitVolatile` (see docs/memory.md §3.2). The mirror is
  // kept anyway for two reasons the config path does not cover:
  //   1. `mutate` is async; `config.accessKeyIdHint.get()` only reflects a
  //      write after `_commitVolatile` runs. The GET route reads the mirror so
  //      `accountName` is correct the instant `recordStatus` returned.
  //   2. When this entry is mounted without a Loader row (`ns === undefined`),
  //      `recordStatus` is a no-op — the mirror is then the only readback the
  //      GET route has.
  let recordedStored = config.credentialsStored.get() === true
  let recordedHint = config.accessKeyIdHint.get() || null
```

`recordStatus` 增加镜像同步（对所有写路径 save/clear/reconcile 生效）：

```ts
  const recordStatus = (ops: Parameters<typeof ctx.settings.mutate>[1]): void => {
    for (const op of ops) {
      if (op.path[0] === 'credentialsStored') {
        recordedStored = op.op === 'set' ? op.value === true : false
      } else if (op.path[0] === 'accessKeyIdHint') {
        recordedHint = op.op === 'set' && typeof op.value === 'string' && op.value.length > 0
          ? op.value : null
      }
    }
    if (ns === undefined) return
    void ctx.settings.mutate(ns, ops).catch((error: unknown) => {
      ctx.logger.warn(error)
    })
  }
```

GET 路由的 `hint` 依赖改为读镜像：

```ts
  const routes = createCredentialRoutes({
    store,
    verify: verifyCredentials,
    recordStatus,
    hint: () => recordedHint ?? '',
    notifyChanged: () => { ctx.emit('aishell/credentials-updated') },
  })
```

> 注：原 `hint: () => config.accessKeyIdHint.get()` 在 `ns !== undefined` 时也能工作
> （_commitVolatile 会回流），但读镜像消除时序窗口且覆盖无 Loader 行场景，是更稳健的选择。

#### 3.1.2 改动 ②（D1+D2）：reconcileFromStore 取代一次性启动对账

删除 `apply()` 尾部的 else-if 链（现 `src/index.ts:444-466`），替换为幂等 reconcile。
**关键修正**：修复环境方案代码的两个竞态缺陷（见 3.1.3、3.1.4）。

```ts
  // Fingerprint of the credential material last handed to verification.
  // A credential that fails verification (expired STS, IAM outage) must not
  // be retried on every tick — the retry keys on the material changing, not
  // on time alone. See 3.1.4 for why the guard also fires when a hint is
  // already recorded but the material rotated.
  let lastVerifyFingerprint = ''

  /**
   * Idempotent reconcile from the store; replaces the old one-shot boot check.
   *
   * That check was an else-if chain: the "set credentialsStored=true" branch
   * and the "verify and record the account name" branch were mutually
   * exclusive, so on the boot where `credentialsStored` flipped to true the
   * hint branch was unreachable — the chip kept showing "unconfigured" until a
   * second restart. Independent branches fix that. Nothing ever re-read the
   * store after boot either, so credentials written after boot (the env's
   * `sync-hw-creds` writes them every minute) stayed invisible to the UI —
   * the timer and the GET-route hook fix that.
   */
  const reconcileFromStore = (): void => {
    const ak = store.get(AK_ACCOUNT)
    const sk = store.get(SK_ACCOUNT)
    const haveKeys = Boolean(ak && sk)

    // Stored flag + hint are two independent facts. Reset both when the keys
    // are gone (covers clear, and the race where a verify was in flight when
    // the user cleared — see 3.1.3).
    if (!haveKeys && (recordedStored || recordedHint !== null)) {
      recordStatus([
        { op: 'set', path: ['credentialsStored'], value: false },
        { op: 'unset', path: ['accessKeyIdHint'] },
      ])
      // A verify in flight against the now-cleared material must not land.
      lastVerifyFingerprint = ''
    } else if (haveKeys && !recordedStored) {
      recordStatus([{ op: 'set', path: ['credentialsStored'], value: true }])
    }

    // Verify when there is no hint yet, OR when the material changed since
    // the hint was recorded (a rotation should refresh the account name, not
    // stay frozen on the old one — see 3.1.4).
    if (!haveKeys) return
    const token = store.get(TOKEN_ACCOUNT)
    const fingerprint = `${ak}\n${sk}\n${token ?? ''}`
    const hintMissing = recordedHint === null
    const materialChanged = fingerprint !== lastVerifyFingerprint
    if (!hintMissing && !materialChanged) return

    lastVerifyFingerprint = fingerprint
    void verifyCredentials(ak, sk, token)
      .then((accountName) => {
        // Re-check the material is still in the store before recording: a
        // clear or rotation between the verify call and its resolution must
        // not write a hint for credentials that are no longer there (3.1.3).
        if (store.get(AK_ACCOUNT) !== ak || store.get(SK_ACCOUNT) !== sk) return
        recordStatus([{ op: 'set', path: ['accessKeyIdHint'], value: accountName }])
      })
      .catch(() => {
        // Throttled by the fingerprint guard: the same material is retried
        // only when it changes. P2 may record lastError here (see 3.1.5).
      })
  }
  reconcileFromStore()
```

> 校正：环境方案的 reconcile 用 sha256 取指纹。本方案改用**原始拼接字符串**比较——
> AK/SK/STS 本就是短定长串（AK 20 字节、SK 40 字节、STS ≤ 2KB），拼接直接相等比较
> 足够且省一次 crypto import。若团队偏好哈希，保留 sha256 亦可，行为等价。

#### 3.1.3 修复竞态 ①：clear 与在飞 verify

环境方案的 `.then` 守卫是 `if (recordedHint === null)`：clear 把 `recordedHint` 复位为
null 后，晚到的 verify `.then` 里该守卫**通过**，给已清空的库记上账号名——留下孤儿 hint。
而 reset 分支只在 `recordedStored` 为真时触发，清不掉这条孤儿（stored 已被 clear 置假）。

本方案两处修正：
1. reset 分支放宽为 `!haveKeys && (recordedStored || recordedHint !== null)`，clear 后
   无论 stored 是否为真都清两个字段；
2. `.then` 里**复核所验材料仍在库中**（`store.get(AK_ACCOUNT) !== ak` 等），材料已变则
   丢弃结果。同时 clear 时把 `lastVerifyFingerprint` 清空，让在飞 verify 的结果即使
   通过了材料复核也会被下一次 reconcile 视为新材料重验（语义正确）。

#### 3.1.4 修复竞态 ②：hint 已记录后凭据轮换不刷新

环境方案的指纹守卫只在 `recordedHint === null` 时计算指纹——hint 一旦记录就不再重验，
账号轮换后 chip 永远显示旧账号名。本方案改为：`haveKeys` 时**无条件**算指纹，
`hintMissing || materialChanged` 任一为真即发起校验。`.then` 里更新 hint（hint 非空时
是更新而非仅回填）。环境方案 §6 风险表「值变化 → 重验一次」的承诺由此才真正成立。

#### 3.1.5 改动 ③（D1）：定时重跑 + 生命周期清理

```ts
  // Re-run the reconcile periodically so post-boot keyring writes surface in
  // the UI without a restart. Steady state costs two keyring reads (kernel
  // syscalls, microsecond-scale); writes happen only on a transition.
  const reconcileTimer = setInterval(reconcileFromStore, 30_000)
  reconcileTimer.unref?.()
  ctx.effect(() => () => clearInterval(reconcileTimer),
    'aishell-credentials: status reconcile timer')
```

间隔 `30_000`：`sync-hw-creds` 每分钟写一次，30s 保证下一跳内跟上；更短无收益
（keyring 变化频率上限就是每分钟），更长会把外部写入的可见性拖过 1 分钟。

#### 3.1.6 改动 ④（D1）：GET 路由钩子

```ts
  ctx.effect(() => ctx.connection.fetch.register({
    path: CREDENTIALS_PATH,
    methods: ['GET', 'POST'],
    requestBody: 'buffered',
    fetch: (request: Request): Promise<Response> => (
      request.method === 'GET' ? (reconcileFromStore(), routes.get()) : routes.save(request)
    ),
  }), 'aishell-credentials: credentials route')
```

浏览器或运维显式检查状态时顺手对账；GET 的 `accountName` 已改为读镜像。

#### 3.1.7 结构建议：抽出 reconcile 工厂（可选但推荐）

环境方案的 reconcile 逻辑内联在 `apply()` 里，无法单测——只能像 smoke-test 那样用真
keyring + 真 IAM 驱动 `apply()`，违反 `docs/memory.md` §15。本仓现有测试都是注入式
协作（`createCredentialRoutes(deps)`，见 `src/index.ts:217-243` 与 `tests/routes.spec.ts`
的 `setup()`）。建议把 reconcile 也抽成工厂：

```ts
// src/reconcile.ts（新建）
export interface CredentialReconcilerDeps {
  readonly store: Pick<CredentialsStore, 'get'>
  readonly verify: (ak: string, sk: string, token?: string) => Promise<string>
  readonly recordStatus: (ops: SettingsPathOp[]) => void
  /** 当前已记录的 stored / hint，reconcile 读写这份镜像。 */
  recordedStored: () => boolean
  recordedHint: () => string | null
}

export interface CredentialReconciler {
  /** 幂等对账；定时器与 GET 钩子都调它。 */
  readonly reconcile: () => void
  /** 清空指纹基线（clear 路由调用，让在飞 verify 结果作废）。 */
  readonly resetVerifyBaseline: () => void
}

export function createCredentialReconciler(deps: CredentialReconcilerDeps): CredentialReconciler
```

`apply()` 里组装 `createCredentialReconciler(...)`，定时器与 GET 钩子调 `reconciler.reconcile()`，
clear 路由（`createCredentialRoutes` 的 `clear`）调 `reconciler.resetVerifyBaseline()`。
这样 reconcile 的全部决策可在 spec 里用 `MemoryBackend` + 假 verify 驱动，零真实环境依赖。

> 若团队倾向最小改动，也可把 reconcile 留在 `apply()` 内但把决策函数暴露给测试——
> 但抽工厂与本仓既有风格更一致，推荐采用。

#### 3.1.8 保持不变

- `ctx.effect(() => ctx.settings.configure({ auto: false }, ctx.fiber))`——保留。注释
  维持原意（抑制自动生成设置页，本包浏览器端自己渲染 section），不写环境方案的错误机制。
- Config schema、三条路由的注册路径、`verifyCredentials` 本体、存储后端。

### 3.2 `src/client/credential-status.ts`（D3：快照形状）

`CredentialStatus` 增加 `credentialsStored` 字段（现派生只产出 has*/hint/lastError，
「是否已存」这个事实在客户端被降维成了三个 has* 布尔）：

```ts
export interface CredentialStatus {
  readonly hasAccessKey: boolean
  readonly hasSecretKey: boolean
  readonly hasSecurityToken: boolean
  readonly credentialsStored: boolean   // ← 新增：命名空间里的原始事实
  readonly accessKeyIdHint: string
  readonly lastError: string
}
```

### 3.3 `src/client/index.ts`（D3：derive 透传）

`createSnapshotStore` 初始形状与 `derive` 透传 `credentialsStored`：

```ts
  const status = createSnapshotStore<CredentialStatus>({
    hasAccessKey: false,
    hasSecretKey: false,
    hasSecurityToken: false,
    credentialsStored: false,
    accessKeyIdHint: '',
    lastError: '',
  })
  const derive = (): void => {
    const value = form.getSnapshot().value
    const stored = value?.credentialsStored === true
    status.set({
      hasAccessKey: stored,
      hasSecretKey: stored,
      hasSecurityToken: stored,
      credentialsStored: stored,
      accessKeyIdHint: value?.accessKeyIdHint ?? '',
      lastError: value?.lastError ?? '',
    })
  }
```

### 3.4 `src/client/AishellAccountHint.tsx` 与 `AishellHeroChip.tsx`（D3：维持二态）

**校正**：环境方案点名 `AishellCredentialsSection.tsx` 要改判据——该文件**没有** hint 判据
（它的状态点用 `status.has*`，已是 stored 派生，正确）。真正以 hint 为「已配置」判据的是
**两个 chip**，且环境方案**遗漏了 `AishellHeroChip.tsx`**（它的权限模式切换按钮在第 269 行
也以 `configured` 为门，hint 空时整个按钮消失）。

两个 chip **维持既有的二态判据**，不引入「已配置(未校验)」中间态：

| 状态 | 判据 | 展示 | 色 |
|---|---|---|---|
| 已配置（账号已知） | `Boolean(hint)` 为真 | 账号名 | tertiary / 品牌 |
| 未配置 | `Boolean(hint)` 为假 | `t('account.unconfigured')` | warn |

```ts
  const configured = Boolean(status.accessKeyIdHint)
  const label = configured ? status.accessKeyIdHint : t('account.unconfigured')
```

**为什么二态能解决刷新问题**：账号轮换后 chip 显示旧名（环境缺陷），根因在**服务端**——
原指纹守卫只在 `recordedHint === null` 时计算，hint 一旦记录就不再重验。本方案在 reconcile
（§3.1.4）改为 `haveKeys` 时无条件算指纹、`materialChanged` 即重验，`.then` 写回 `accessKeyIdHint`。
chip 通过 snapshot store 订阅 hint，新 hint 落库即原地刷新 `label`，无需 remount。二态下
`configured` 恒真、`label` 直接是 hint 值，刷新路径最短；三态的中间态反而在 verify 失败时
卡住 hint 为空、显示「未校验」而非账号名，让刷新看起来没发生。

两个 chip 的具体落点（仅校正文件归属与门控语义，判据形态不变）：

- **AishellAccountHint.tsx**（`src/client/AishellAccountHint.tsx:67-68, 123-156`）：
  `configured = Boolean(hint)` 不变；颜色/mark/权限切换按钮门（`{configured && (...)}`）
  跟 `configured`——已校验即能切权限模式。
- **AishellHeroChip.tsx**（`src/client/AishellHeroChip.tsx:81, 237-268, 269`）：同上；
  第 269 行的权限按钮门同样跟 `configured`。

### 3.5 `src/client/locales.ts`（D3：无新文案）

二态复用既有的 `account.unconfigured`，不新增 `account.storedUnverified`。

### 3.6 （P2 可选）verify 失败可见化

现状 verify 失败静默。指纹节流已保证「同一份材料至多验一次」，失败时记 `lastError`
不会形成风暴：

```ts
      .catch((error) => {
        recordStatus([{ op: 'set', path: ['lastError'], value: String(error) }])
      })
```

成功路径已有 `unset lastError`（save 路由）；reconcile 的成功分支补一个 unset。
收益：STS 过期等场景用户能看到「存了但校验失败」，而不是无尽「校验未完成」。
代价：IAM 短暂故障时 chip 出现一条可重试的错误提示——可接受，列 P2。

### 3.7 aishell-llm 模型页圆点（无需改）

`aishell-llm/src/client/index.ts:54` 读 `credentialsStored === true`——D2 修复后启动
即可达，语义正确，保持。

---

## 4. 测试计划

本仓 spec 基建：`MemoryBackend` + 注入式 `setup()`（见 `tests/routes.spec.ts`）。
**禁止**用真 keyring / 真 IAM（`docs/memory.md` §15）。新增：

### 4.1 `tests/reconcile.spec.ts`（服务端，若抽工厂则驱动 `createCredentialReconciler`）

1. 启动时有凭据 → 记录 `credentialsStored=true` 且 verify 恰好一次、账号名回填。
   （回归 D2：旧实现此场景 verify 在启动路径不可达。）
2. 启动时无凭据 → 不记录任何状态。
3. 启动后凭据出现 + 定时器 tick → 记录 `credentialsStored=true`，verify 恰好一次。
   （回归 D1。）
4. 凭据消失 + tick → 复位 false + unset hint（即使 hint 此前已记录）。
5. verify 失败 → 无 hint；同材料再 tick 不再 verify（指纹防重）；材料变化 → 恰好再验一次。
6. **clear 与在飞 verify 竞态**（3.1.3）：发起 verify → clear → verify 的 `.then` 落地 →
   不应记录 hint，且 `lastVerifyFingerprint` 已清空。
7. **hint 已记录后材料轮换**（3.1.4）：hint 已存 → 轮换 AK/SK → tick → verify 一次且
   hint 更新为新账号名。
8. save 路由成功 → 镜像同步（后续 tick 不重复写/验）；clear 路由 → 复位 + resetVerifyBaseline。
9. GET 路由触发 reconcile（启动后写入的凭据，GET 一次即可见）且 `accountName` 读镜像
   （mutate 未完成时也非空）。
10. dispose → 定时器被清理（无悬挂 interval）。

### 4.2 `tests/credential-status.spec.ts`（客户端，可选）

11. 快照含 `credentialsStored` 且随文档派生。
12. 二态判据：`hint` 非空 → 账号名（tertiary/品牌色）；`hint` 空 → unconfigured（warn）。
    轮换后 hint 经服务端 reconcile 更新，chip 订阅到新值即刷新 label。

### 4.3 集成（手工/CI 可选）

13. `sync-hw-creds` 场景：应用启动晚于首次 keyring 写入 → 30s 内界面跟上（环境侧热修
    已端到端验证：重启后 `{"configured":true,"accountName":"hw026763134"}`）。

---

## 5. 发布与回滚

### 5.1 版本

- **校正**：环境方案写「0.0.3 → 0.0.4」，对照的是环境旧版本。仓库当前已在 **0.0.4**
  （commit 3c90cd4），本次应 bump 到 **0.0.5**。
- 走 `scripts/bump-version.mjs 0.0.5`（自动重建 bundle 烘焙版本号 + 跑
  `check-packages.mjs`）。

### 5.2 发布步骤

1. 按 §3 改源码 + §4 specs。
2. `node scripts/bump-version.mjs 0.0.5` → 产出
   `huaweicloud-aishell-dsh-client-credentials-0.0.5.tgz`，进 `aishell-payload` 清单；
   `aishell-dsh-base` 的 aggregate.yml 无需变（插件集合不变，仅版本）。
3. 桌面侧 / CLI 侧 preinstall stamp 机制自动跟上（payload 集合变化会更新 stamp）。
4. changelog 记一行：「credential status is now re-derived from the store on a timer
   and on every GET; the account chips no longer report unconfigured when the
   account name is unverified; a credential rotation now refreshes the account name.」

### 5.3 验证清单（发布后）

- `GET /api/aishell/credentials` → `configured:true, accountName` 非空（有凭据环境）；
- 应用运行中改 keyring → ≤30s 界面跟上；
- 模型页圆点绿色「已就绪」；两个 chip 显示账号名或「已配置（校验未完成）」而非「未配置」；
- clear 后 chip 立即回到「未配置」，无孤儿 hint。

### 5.4 回滚

- 代码回滚：还原 commit；状态字段 volatile，无持久化迁移，回滚零成本。
- 行为回滚即回到 D1–D3 缺陷状态，无数据损失。

---

## 6. 风险与缓解

| 风险 | 等级 | 缓解 |
|---|---|---|
| 定时器在长生命周期进程中的累积 | 低 | `unref` + dispose 清理；稳态仅 2 次内核读取 |
| 启动 verify 打 IAM 失败（网络/过期） | 中（常态） | 指纹节流：同材料至多一次；P1 静默、P2 记 lastError |
| 外部写入方每分钟重写 | 低 | 重写值不变 → 无跃迁 → 不写文档；值变化 → 指纹变化 → 重验一次 |
| GET 钩子增加路由延迟 | 低 | 2 次 keyring 读取，微秒级 |
| 二态 UI 与既有 snapshot 消费方兼容 | 低 | chip 维持二态判据不变；snapshot 加 `credentialsStored` 仅供 Settings 状态点 |
| clear 与在飞 verify 竞态留下脏 hint | 中 | reset 分支放宽 + `.then` 复核材料 + clear 清指纹基线（3.1.3） |
| 账号轮换后 hint 不刷新 | 中 | 指纹守卫无条件生效，材料变化即重验（3.1.4） |
| 双实例导致重复定时器 | 低 | bundle 聚合保证单实例；cordis id 去重 |

---

## 7. 遗留问题（另案）

1. **`hwcloud:` 域与 `aishell-dsh` 域并存**：同一组凭据两份副本、两种编码、两个 keyring
   库格式，互不相通。收敛方向二选一：hwcloud CLI 加 `--service`/`--format` 参数可写
   keyring-rs 域；或环境侧 `sync-hw-creds` 双写两域。
2. **settings 服务的「插件自身 ns 读回」面**：让对账不依赖内存镜像（演进项，收益同镜像，
   成本高一个量级）。
3. **模型页圆点与 chip 判据的进一步统一**（P2 之后视 UI 反馈决定是否合并为一个状态源）。

---

## 8. 与环境方案的差异汇总

| 项 | 环境方案 | 本方案 | 依据 |
|---|---|---|---|
| D2 前提 | stored 每次启动恒 false（不持久化） | stored 持久化进 profile patch，重启读得回；后果是「多次重启才收敛」 | `dsh-config-editor` + `cordis-plugin-loader` + `docs/memory.md` §3.2 |
| D4 机制 | `configure({auto:false})` 切断回流 | `configure` 只管设置页生成，与回流无关；真因是 hint 从未被记录 | `dsh-settings/lib/index.js:364-381` |
| D3 文件 | 改 `AishellCredentialsSection.tsx`（且加三态） | 校正为 `AishellAccountHint.tsx` + `AishellHeroChip.tsx`；维持二态，刷新由服务端 reconcile 保证 | 源码 grep + §3.1.4 |
| 竞态 ① | 未识别 | clear 与在飞 verify 留脏 hint，已修 | reconcile `.then` 守卫分析 |
| 竞态 ② | 未识别 | hint 已存后轮换不刷新，已修 | 指纹守卫仅在 hint 空时生效 |
| 指纹实现 | sha256 | 原始拼接比较（等价、省 import） | AK/SK/STS 短定长 |
| 测试驱动 | smoke-test 真 keyring+真 IAM | `MemoryBackend` + 假 verify（抽 reconcile 工厂） | `docs/memory.md` §15 |
| 版本 | 0.0.3 → 0.0.4 | 0.0.4 → 0.0.5 | 仓库已在 0.0.4 |

---

## 9. 工作量估算

| 任务 | 内容 | 估时 |
|---|---|---|
| T1 | §3.1 服务端（镜像 + reconcile + 竞态修复 + 定时器 + GET 钩子，含抽工厂） | 0.5d |
| T2 | §3.2–3.5 客户端快照字段 + 二态判据校正（两 chip + status，无新文案） | 0.25d |
| T3 | §3.6 P2（lastError 可见化） | 0.25d |
| T4 | §4 specs（12 个用例） | 0.5d |
| T5 | 版本/payload 重建 + 发布验证 | 0.5d |
| 合计 | | **~2.0 人日**（P1 范围 ~1.5 人日） |

**优先级**：T1 + T4（服务端 + specs）为 P0——单独发布即可消除全部用户可见症状
（浏览器端维持二态，刷新由服务端 reconcile 保证；T2 仅校正文件归属，可与 P0 一并进 0.0.5）。
