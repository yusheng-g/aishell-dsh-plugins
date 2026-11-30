# PR #5 验证报告 — aishell-dsh-plugins / feat(#18): cross-workspace Recents

- **PR**: https://gitcode.com/huawei-developers/aishell-dsh-plugins/pull/5
- **分支**: `feat/issue-18` @ `77331d1`（4 个提交，基于 `d1f9311` = 已发布 0.0.40）
- **验证时间**: 2026-11-30 19:05 – 19:40 (Asia/Shanghai)
- **验证方式**: 本地 worktree 构建 → 打出临时包 tarball → 安装进 DSH `web` profile（与 GUI 同实例）→ 真实浏览器功能测试（gui-eyes）→ 截图留证 → 移除并恢复环境
- **总体结论**: ⚠️ **不建议按当前代码合并**——渲染、筛选、持久化、挂载全部正常，但**核心交互「点击行打开会话」在真实宿主上静默失效**（P0 缺陷，根因已定位并验证了一行修复）。

---

## 1. 仓库级验证（与 PR 声称逐项对照）

按仓库 CI 的标准顺序（`pnpm install --frozen-lockfile` → `lint` → `fetch-examples` → `build` → `typecheck` → `test`）在独立 worktree `/home/x30070689/projects/aishell-dsh-plugins-pr5` 完整执行：

| PR 声称 | 实测结果 | 一致 |
|---|---|---|
| `pnpm run typecheck` 通过 | `tsc -b` + `typecheck:tests` 全部通过 | ✅ |
| `pnpm run test` 通过：115 文件 / 1596 测试（新增 4 文件 / 33 测试） | **115 / 1596 全部通过**；recents 包 4 个 spec（store 8 + recents 11 + mount 8 + persist 6 = 33）全绿 | ✅ |
| `pnpm run lint` 通过（0 error） | 0 error / 33 warning | ✅ |
| `pnpm run build` 通过（check-packages 15 包全过） | build 通过；aggregate 重新生成（14 workspace 依赖）；`check-packages.mjs` 15 包全过（recents 15 entries） | ✅ |

> 说明：初次按 README 顺序（install→typecheck→test→build）跑会得到 typecheck TS2307 报错与 1 个测试失败——根因均为**环境性**：干净 checkout 上必须先 `fetch-examples`（deploy 包数据文件）再 build，typecheck 必须在 build 之后（CI `ci.yml` 内有注释明确记录这一顺序约定）。按 CI 顺序重跑后全绿。**这不是 PR 引入的问题**，但 PR 描述中的「测试」一节未提顺序前提。

## 2. 临时包（tarball）

| 项 | 值 |
|---|---|
| 产物 | `…/aishell-dsh-plugins-pr5/.pack/huaweidevtools-aishell-dsh-recents-0.0.40.tgz`（21,750 B） |
| 诊断修复版 | `…/.pack-pr5fix/huaweidevtools-aishell-dsh-recents-0.0.40.tgz`（见 §5） |
| 内容 | `cordis.patch.yml`、`lib/index.js`（Host 半空壳）、`lib/client.js`（`window.__ModuleLoader__.load` 包装的客户端 bundle）、`lib/types/**/*.d.ts`、`README.md`、`LICENSE` |
| files 惯例 | 与 peer 包（aishell-brand / aishell-share）一致：仅 lib + patch，不带 locale/icon——符合本仓库惯例 |

安装命令（与 PR 的 README 记载一致）：

```sh
dsh plugin --profile web add /abs/path/huaweidevtools-aishell-dsh-recents-0.0.40.tgz
```

## 3. 安装期环境异常（已恢复，非 PR 缺陷，建议知悉）

首次 `dsh plugin add`（tarball）后，profile 的 `dsh.profile.bundles` 中已选中的 `@huaweidevtools/aishell-dsh-base` 被移出（运行时插件行 229 → 218，aishell 全家下线）。已用 `plugin_manager set_bundle` 立即恢复。

- **非 PR 缺陷**：改动的只是 profile 侧选择状态，与 recents 包内容无关。
- **复现实验**：在一次性 profile `pr5repro` 上按相同两条命令复现，base 正常保留（干净环境不复现）；同一 web profile 第二次 add（修复版 tarball）也未复现。观察到的触发条件与该 profile 的 `nodeLinker: hoisted` + pnpm 11.28.5 重链（两次 add 均报 `+N -11`）相关，属 dsh 插件管理器/pnpm 交互的一次性环境异常。
- **建议**：在此类已有 aishell-base 的 profile 上用 `dsh plugin add` 装新包后，顺手核对 `dsh.profile.bundles` 是否仍含 base（或直接用 GUI 插件页安装）。

## 4. GUI 功能验证矩阵（真实浏览器，web profile）

环境：13 个工作区 / 大量历史会话 / 17 条归档会话的真实数据。安装后页面重载即生效（宿主半为空壳、无重启需求），与运行中会话共存无冲突。

| # | 验收点 | 结果 | 证据 |
|---|---|---|---|
| 1 | 区块出现在「工作区」标题与列表之间（锚点注入） | ✅ | DOM：host 的 prev=`[data-sidebar-workspace-header]`、next=`[data-sidebar-list-area]`、在 `[data-sidebar-scrollport]` 内；截图 1 |
| 2 | 跨工作区聚合、按 updatedAt 倒序、上限 20 | ✅ | 20 行封顶；第一行即当前会话（标题/工作区/相对时间三要素全部对得上）；未分组行正确显示「未分组」；截图 1 |
| 3 | 相对时间分桶（刚刚/分钟/小时/昨天/天/日期） | ✅ | 实测 18→20→29→33 分钟前持续演进（实时重渲染）；3 天前/4 天前/26 天前行正常 |
| 4 | 归档默认隐藏 | ✅ | 默认 20 行无归档行 |
| 5 | 「仅归档」筛选 | ✅ | 17 条归档会话（dsh是否支持自动压缩机制等）；截图 3 |
| 6 | 「包含归档」筛选 | ✅ | 19 行 = 2 活跃 + 17 归档（归档样式类） |
| 7 | 工作区筛选 | ✅ | 选 aishell-dsh-plugins → 恰 2 行（当前会话 + 核查华为云技能…） |
| 8 | 时间范围筛选 | ✅ | 「最近 24 小时」→ 恰 2 行（20 分钟前 + 8 小时前） |
| 9 | 重置筛选 | ✅ | 点击后回 20 行、三筛选项回默认 |
| 10 | 折叠 | ✅ | 列表消失、▾→▸、aria-expanded=false；截图 4 |
| 11 | 折叠状态跨重启保留 | ✅ | 重载后仍为 `▸ 最近会话 2 个` |
| 12 | 筛选跨重启保留 | ✅ | day 筛选重载后存活（计数 2 个） |
| 13 | localStorage 持久化 schema | ✅ | `aishell-recents:v1` = `{"collapsed":…,"filter":{workspaceId,archived,range}}`，与设计一致 |
| 14 | 锚点失效/恢复 | ✅ | 侧栏收起→区块整体移除；展开→MutationObserver 自动重挂载并恢复 20 行 |
| 15 | 窄栏（56px rail）无区块 | ✅ | rail 模式下无 host 元素；截图 5 |
| 16 | 工作区分组无回归 | ✅ | 分组渲染/展开/会话列表全程正常；重载后亦正常 |
| 17 | 长标题截断 + 悬浮全文 | ✅ | CSS `text-overflow:ellipsis`+`nowrap`+`overflow:hidden`、`title` 属性=全文；60 字符探针触发截断（当前数据无超宽标题实例，视觉截断由探针验证） |
| 18 | 刷新按钮 | ✅ | 点击无报错、列表稳定 |
| 19 | 插件页条目与详情 | ✅ | 「已安装插件」区 DOM 原文列出条目与描述；详情页渲染 tarball 内 README + v0.0.40 徽标（截图 6 取景裁切了该行，见 §9 说明；截图 7 为证据） |
| 20 | 控制台无新增错误 | ✅ | 安装前后对比，无插件引入的 console error |
| 21 | 空白草稿不进列表 | ✅ | 修复版上实测：点「+」新建的空白会话立即出现在侧栏但不在 Recents 中 |
| 22 | **行点击打开会话** | ❌ **P0** | 点击/Enter 均静默无操作（详见 §5） |
| 23 | 键盘 ↑↓+Enter | ❌（同根因） | ↑↓ 移动活动行正常、Enter 无动作 |
| 24 | 「+」新建按钮 | ❌（同根因，canStartSession=false） | 修复版上补测通过 |

## 5. 关键缺陷（P0）：导航链路在真实宿主上静默失效

### 现象（as-is 构建，真实 GUI）
- 点击任意行 → 无任何反应（不报错、不跳转）；
- 键盘 Enter → 同样无动作（↑↓/Home/End 的活动行移动本身正常）；
- 头部没有「+」新建按钮（`canStartSession === false`）。

### 根因链（源码 + 运行时双重定位）
1. DSH 宿主侧：`UiWorkspaceService` 在 `@deepseek-ai/dsh-client-ui-workspace` 的 `apply()` 里构造，`class extends cordis.Service`，构造函数 `super(ctx, 'uiWorkspace')` **自注册为同名 context 服务**——即该服务只有在 ui-workspace fiber 激活后才存在。
2. PR 客户端（`src/client/index.ts`）：`inject = ['sessions', 'workspaces', 'locale']` **不含 `'uiWorkspace'`**，fiber 不等待该服务即可启动。
3. 启动时序：ui-workspace 的 fiber 依赖更多（contextMenus/slots/remote/layout/shortcuts/remoteAccess…），激活晚于 recents；recents 的 `ctx.effect` 内**一次性** `ctx.get('uiWorkspace')` 捕获到 `undefined`。
4. 代码把缺失当可选静默吞掉（`...(navigation === undefined ? {} : { navigation: … })`、`deps.navigation?.openSession?.(id)`）——无按钮、无动作、无日志。

**旁证**：DSH 自家客户端（ui-sidebar / ui-chat / ui-schedule / ui-conversation / entry-customization）的 `inject` 全部显式包含 `'uiWorkspace'`；PR 里的 type-only import 注释（"pulls … ctx.uiWorkspace"）表明作者本意就是消费该服务，只是漏了等待。

### 为什么现有测试拦不住
- 单测：`store.spec.ts` 用 fake `navigation` 注入，永远存在；
- typecheck：`ctx.get('uiWorkspace') as unknown as …` 无类型约束；`@deepseek-ai/dsh-client-ui-workspace/client` 也并未声明 `uiWorkspace` 的 Context 增强可供校验。

### 修复（一行，已验证）

```diff
- export const inject = ['sessions', 'workspaces', 'locale']
+ export const inject = ['sessions', 'workspaces', 'locale', 'uiWorkspace']
```

**修复验证**（打补丁 → 重建 → 重装 `.pack-pr5fix/` tarball → 重载 GUI）：
- 「+」按钮出现（`canStartSession` 变真）；
- 点击行 1（dsh-traj-export 工作区的「脱敏插件对中文名失效」）→ 页面标题/主视图切到该会话，**跨工作区跳转正确**；
- 键盘 Home → ↓×2 → Enter → 切到「调研dsh插件上架PR流程」；
- 点「+」→ 新建空白会话（不进 Recents，空草稿排除实测通过）；
- 截图 8/9 为修复后状态。

## 6. spec.md 验收标准对照

| 验收标准（docs/issue-18/spec.md） | 结果 |
|---|---|
| 多工作区下 Recents 首屏可见、按持久更新时间倒序 | ✅ |
| **行打开所属工作区的会话、不串工作区** | ❌ as-is 失效；加 inject 修复后 ✅（含跨工作区实测） |
| 新建/重命名/归档在一次刷新内反映 | ✅（订阅驱动实测：相对时间标签实时演进、归档/筛选即时生效；新建/重命名端到端由单测覆盖） |
| 折叠与筛选跨客户端重启保留 | ✅ |
| 工作区分组及其交互无回归 | ✅ |
| 长标题截断 + 悬浮全文 | ✅ |
| typecheck / test / lint / build 全绿（含新单测） | ✅ |

## 7. 结论与建议

1. **合并判定：暂缓**。`inject` 缺 `'uiWorkspace'` 使 PR 的核心卖点（点击直达会话）在真实宿主上不可用，且失败模式是静默的——上线后用户只会觉得「点了没反应」。修复是一行改动 + 对应说明，建议作者补上后合并。
2. 建议在 PR 描述「测试」一节补充 CI 顺序前提（先 `fetch-examples`、build 在 typecheck 前），避免按 README 顺序复跑得到假阴性。
3. 后续防回归建议：为「真实宿主服务时序」类问题留一条最小冒烟路径（例如在 PR 模板或 CI 说明中注明：装进真实 profile 后至少验证一次行点击跳转）——单测的 fake navigation 无法暴露这一类时序缺陷。
4. 数据层设计（改用 `ctx.sessions.list` / `ctx.workspaces.list` 公共控制器而非解析私有 schema）、锚点挂载与降级、持久化的防御式解析，实测质量都不错。

## 8. 环境恢复与残留说明

- ✅ 临时包已从 web profile 移除（`dsh plugin --profile web remove`），`dsh.profile.bundles` / dependencies / node_modules 与测试前逐字节一致（base 0.0.40 @ registry 恢复选中，插件运行行回到 229）。
- ✅ 重载后 GUI 无 Recents 区块、工作区分组正常、控制台零错误。
- ✅ 浏览器 `localStorage` 的 `aishell-recents:v1` 键已清除；一次性复现 profile `pr5repro` 已删除。
- ✅ worktree 源码已还原到 PR 原样（`git status` 干净，仅剩未跟踪的 `.pack/`、`.pack-pr5fix/` 产物目录）。
- ⚠️ 测试中点击过一次「+」，创建了一个**空白草稿会话**（未发送任何消息）。若侧栏出现一条多余「未命名」草稿，手动删除即可。
- 保留物：worktree `/home/x30070689/projects/aishell-dsh-plugins-pr5`（含两个 tarball）与本报告目录 `pr5-verification/`，不需要时可整体删除。

## 9. 截图多模态判读结论

9 张截图已由多模态子代理（deepseek-v4.1-flash-1017）逐张判读：**7 张 PASS、1 张 PARTIAL**。

- 侧栏插入位置、三要素行结构、相对时间渲染、修复前「⚲ ↻ 两按钮」与修复后「⚲ + ↻ 三按钮」的对照（#1 vs #8/#9）、点击行后主视图切换（#8）、筛选面板（#2）、仅归档 17 条（#3）、折叠单行头（#4）、rail 模式无区块（#5）、详情页 README 全量渲染 + `v0.0.40` 徽标（#7）——全部命中。
- **#6（插件页条目）为 PARTIAL**：视口裁切，`aishell-dsh-recents` 行落在截图下沿之外。该条目由两组证据补全：①当时抓取的页面 DOM 原文（「已安装插件」区：`@huaweidevtools/aishell-dsh-base … @huaweidevtools/aishell-dsh-openviking / @huaweidevtools/aishell-dsh-recents — Cross-workspace recent sessions…`）；②#7 详情页本身（能打开该包详情即证明条目存在）。
- 判读附带的两个正向确认：**归档行显示绝对日期**（2026/11/11 等）——`relativeTime` 的 date 分桶按设计对 7 天以上回落为日期，实测正确；**折叠态头部不渲染 ⚲/↻/+ 动作按钮**——与 `Recents.tsx` 的 `{!snapshot.collapsed && …headerActions}` 设计一致。
- 两处非缺陷观察：①全页截图右上角的桌宠浮层遮挡了部分正文（宿主既有装饰层，与本插件无关）；②长标题省略号在 274px 截图分辨率下肉眼不可辨（截断已由 DOM 探针验证：`scrollWidth > clientWidth` 触发 + `text-overflow: ellipsis` 在位）。

## 10. 截图清单（均在 `pr5-verification/shots/`）

### ① 安装后侧栏全景（as-is）

Recents 区块插入「工作区」标题与分组之间，跨工作区 20 行，每行「标题 + 工作区标签 + 相对时间」；头部此时只有 ⚲ / ↻ 两个按钮（无「+」——P0 缺陷的可见症状之一）。

![安装后侧栏](shots/pr5-recents-sidebar-1796037817656.png)

### ② 筛选面板

三个下拉（工作区 / 归档会话 / 时间范围）+ 重置按钮。

![筛选面板](shots/pr5-recents-filters-1796037872271.png)

### ③ 「仅归档」筛选结果

17 条归档会话；相对时间对 7 天以上回落为绝对日期（date 分桶）。

![仅归档](shots/pr5-recents-archived-only-1796037922260.png)

### ④ 折叠态

仅剩头部一行 `▸ 最近会话 2 个`（2 = 当时 day 筛选下的行数）；动作按钮按设计隐藏。

![折叠态](shots/pr5-recents-collapsed-1796037980071.png)

### ⑤ 窄栏（rail）模式

56px 窄条内无 Recents 区块。

![rail 模式](shots/pr5-rail-mode-no-recents-1796038398766.png)

### ⑥ 插件页「已安装插件」区（取景裁切，见 §9）

![插件页](shots/pr5-plugins-page-entry-1796038531310.png)

### ⑦ 插件详情页（README 渲染 + v0.0.40 徽标）

![插件详情页](shots/pr5-plugin-detail-page-1796038555125.png)

### ⑧ 修复后：点击行跳转到目标会话

主视图切换到 dsh-traj-export 工作区的「脱敏插件对中文名失效」（跨工作区跳转）。

![修复后点击导航](shots/pr5-fixed-click-navigation-1796038653933.png)

### ⑨ 修复后：头部出现「+」新建按钮

与 ① 对照：⚲ / **+** / ↻ 三个按钮。

![修复后带加号](shots/pr5-fixed-sidebar-with-plus-1796038741223.png)
