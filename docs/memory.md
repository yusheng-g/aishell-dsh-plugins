# DSH 源码阅读笔记（memory.md）

> **这是什么**：读 DSH 框架源码后沉淀的**可复用知识**，不是某一次 bug 的复盘。
> 目的是下一次要做新功能时，直接知道正确做法是什么、哪里有坑。
>
> **与 `deepseek-harness-guide.zh.md` 的关系**：那份是 DSH `0.1.6-alpha.2` 的全景指南（26 章）。本文是 **`0.2.0-rc.1` 的增量与实战细节**——重点是那份指南没覆盖、或版本已变、或只有踩过才知道的部分。两份配合看。
>
> **代码引用约定**：`文件:行号` 一律指**已安装的 DSH 发行包**，而非仓库源码。本机路径为：
>
> ```
> DSH_PKG=~/.nvm/versions/node/v24.16.0/lib/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai
> ```
>
> 下文写作 `$DSH_PKG/<包名>/lib/...`。升级 DSH 后行号会漂移，按符号名重新定位。
>
> **适用版本**：DSH `0.2.0-rc.1`（已用 `dsh --version` 确认）。DSH 处于 developer preview，API 会 break。

---

## 目录

1. [先读这节：五条硬约束](#1-先读这节五条硬约束)
2. [HMR 事务：最容易踩的坑](#2-hmr-事务最容易踩的坑)
3. [Settings 写入路径](#3-settings-写入路径)
4. [浏览器 ↔ 宿主通道：四种，选哪个](#4-浏览器--宿主通道四种选哪个)
5. [认证围栏](#5-认证围栏)
6. [Cordis 插件骨架](#6-cordis-插件骨架)
7. [Config / Volatile / Schema](#7-config--volatile--schema)
8. [客户端插件与构建产物](#8-客户端插件与构建产物)
9. [Slots 系统](#9-slots-系统) —— 含 `priority` 语义（§9.2.1）与各槽位的渲染守卫（§9.4.1）
10. [Locale 与类型化 `t`](#10-locale-与类型化-t)
11. [类型声明合并清单](#11-类型声明合并清单)
12. [凭据 seam（本次未采用，但要知道）](#12-凭据-seam本次未采用但要知道)
13. [诊断方法论](#13-诊断方法论)
14. [安全：密钥处理](#14-安全密钥处理)
15. [测试绝不能碰真实环境](#15-测试绝不能碰真实环境)
16. [速查表](#16-速查表)

---

## 1. 先读这节：五条硬约束

如果只读一节，读这节。这五条是**框架强制的**，违反会报错或静默出错。

### 1.1 一个路径只能注册一条 fetch 路由

`ctx.connection.fetch.register` 的路由表是 **`path → route` 的 Map**，`methods` 是**集合**。
同一个 path 注册两次会**抛错**：

```js
// $DSH_PKG/dsh-client-connection/lib/index.js:632
registerFetchRoute(owner, route) {
  assertFetchRoute(route);
  const registered = { methods: new Set(route.methods), requestBody: route.requestBody, fetch: route.fetch };
  return owner.effect(() => {
    if (this.fetchRoutes.has(route.path))
      throw new Error(`connection: exact Fetch route ${JSON.stringify(route.path)} is already registered`);
    this.fetchRoutes.set(route.path, registered);
    return () => { this.fetchRoutes.delete(route.path); };
  }, `client-connection: ${route.path} Fetch route`);
}
```

**正确做法**：一个路径一条注册，方法合并进同一个数组。

```ts
// ✅ 对：一条注册承载 GET + POST
ctx.connection.fetch.register({
  path: ROUTE,
  methods: ['GET', 'POST'],
  requestBody: 'buffered',
  fetch: (req) => req.method === 'GET' ? handleGet() : handlePost(req),
})

// ❌ 错：第二条会抛 "is already registered"
ctx.connection.fetch.register({ path: ROUTE, methods: ['GET'], ... })
ctx.connection.fetch.register({ path: ROUTE, methods: ['POST'], ... })
```

**为什么这个错特别疼**：`register` 在 `ctx.effect` 里执行，抛错会导致**整个插件条目激活失败**——
插件静默不工作，日志只有一行 `1 entry did not activate`。本次就是因此让设置页和 chip 一起失效。

`assertFetchRoute` 另外还校验（`index.js:758`）：

```js
function assertFetchRoute(route) {
  if (endpointFromPath("/api", route.path) === undefined)
    throw new Error(`connection: invalid exact Fetch route ${JSON.stringify(route.path)}`);
  if (route.methods.length === 0)
    throw new Error(`connection: exact Fetch route ${JSON.stringify(route.path)} declares no methods`);
  if (new Set(route.methods).size !== route.methods.length)
    throw new Error(`connection: exact Fetch route ${JSON.stringify(route.path)} repeats a method`);
}
```

而 `endpointFromPath` 的规则（`index.js:711`）是**比"以 /api 开头"更严**的：

```js
function endpointFromPath(channel, pathname) {
  if (!pathname.startsWith(`${channel}/`)) return void 0;
  const endpoint = pathname.slice(channel.length + 1);
  if (endpoint.split("/").some((segment) =>
        segment === "" || segment === "." || segment === ".." || !ENDPOINT_SEGMENT_PATTERN.test(segment)))
    return;
  return endpoint;
}
const ENDPOINT_SEGMENT_PATTERN = /^[A-Za-z0-9_$.-]+$/;   // index.js:550
```

**所以路径必须**：
- 严格以 `/api/` 开头（`/api` 后面得有 `/` 和内容）
- 每一段非空，且只含 `A-Z a-z 0-9 _ $ . -`
- 段不能是 `.` 或 `..`

**注意 `-` 在字符集里**：`/api/aishell/credentials/clear` 合法，
但如果你想用 `/api/aishell/credential-store` 这种连字符路径，也是合法的。
反过来说，**驼峰以外的奇怪字符（如 `:`、`%`）会直接抛错**。

**这条规则也解释了为什么单个路径要一次注册**：`endpointFromPath` 解析的是**终点段**，
不是完整路径集合。

### 1.2 不要在 `loader/volatile-update` 里回写 settings

详见 [第 2 节](#2-hmr-事务最容易踩的坑)。这是本次事故的直接原因。

**一句话**：该事件是**单向通知**。框架自己的插件在它里面只做内存重建，**无一回写 settings**。

### 1.3 fetch 路由没有 DELETE

`ConnectionFetchMethod = 'GET' | 'HEAD' | 'POST'`（`dsh-client-connection/lib/types/rpc.d.ts:107`）。
删除语义要自己用 POST 表达（如 `POST <path>/clear`）。

### 1.4 客户端请求用文档相对路径

服务端注入的 index HTML 带 `<base href="./">`：

```js
// $DSH_PKG/dsh-host-frontend-static/lib/index.js:85
return ctx.webServer.renderIndex(await readFile(distIndex, "utf8"))
  .replace(/<head(?:\s[^>]*)?>/i, (open) => `${open}<base href="./">`);
```

所以客户端要**去掉路径开头的 `/`**，让请求落在"当前文档的相对位置"：

```ts
// ✅ 官方写法（dsh-client-file-upload/lib/client.js:62）
const FILE_UPLOAD_ROUTE = "/api/session/uploadFileBinary".slice(1);   // → "api/session/uploadFileBinary"
const PRESENT_HOST_ROUTE = PRESENT_HOST_PATH.slice(1);                // dsh-client-ui-deliverables/lib/client.js:283

// ❌ 用绝对路径会落到站点根，绕过文档相对基址
fetch('/api/aishell/credentials')
```

**为什么**：DSH web 可以挂在子路径下。文档相对路径保证请求回到"提供本页面的那个源"，
而**同源正是认证 cookie 生效的前提**。

### 1.5 凭据不要经 settings 文档

settings 文档是**配置**，密钥是**秘密**。混在一起会导致：明文短暂落盘、需要"写完再清掉"的别扭设计、
以及 §2 整类时序缺陷。用 [§4](#4-浏览器--宿主通道四种选哪个) 的 fetch 路由。

---

## 2. HMR 事务：最容易踩的坑

### 2.1 现象

```
write FAILED -> Error: HMR transactions cannot be nested
```

伴随：写入**偶发**失败；消费方间歇报"凭据不存在"；UI 状态红绿闪烁。

**关键特征**：只有**某些路径**的写入失败，另一些同样代码的写入成功。这是定位它的突破口。

### 2.2 完整链条

```
浏览器保存
  └─ form.mutate(ns, ops)                       dsh-config-editor / dsh-settings
      └─ SettingsService.write(ns, ...)         $DSH_PKG/dsh-settings/lib/index.js:501
          └─ configEditor.edit(entry, change)
              └─ await hmr.runExclusive(run)    ← 整段 run 在 HMR 事务内
                                                    $DSH_PKG/dsh-config-editor/lib/index.js:134
                  └─ run() 内部：
                      └─ reconcileProfilePatches(...)
                          └─ fiber.ctx.emit(self, 'loader/volatile-update', paths)
                                                                ↑ 同步！
                                            $DSH_PKG/cordis-plugin-loader/lib/index.js:420
                              └─ 插件的 ctx.on('loader/volatile-update', () => settle())
                                  └─ settle() 起异步校验，.then 里调 ctx.settings.mutate
                                      └─ 又回到 configEditor.edit
                                          └─ hmr.runExclusive  ← 事务未结束 → 拒绝
```

事务守卫（`$DSH_PKG/dsh-hmr/lib/index.js:279`）：

```js
runExclusive(operation) {
  if (this.executing.getStore())
    return Promise.reject(new Error("HMR transactions cannot be nested"));
  const task = this.operations.then(async () => {
    if (this.closing) throw new Error("HMR is disposed");
    return this.executing.run(true, operation);
  });
  this.operations = task.catch(() => {});
  return task;
}
```

`executing` 是 `new AsyncLocalStorage()`（`index.js:271`）。

### 2.2.1 这个事件的准确契约

```ts
// $DSH_PKG/cordis-plugin-loader/lib/types/index.d.ts:29
'loader/volatile-update'(paths: readonly (readonly string[])[]): void
```

两个容易记错的点：

1. **参数是"路径数组的数组"**——每个变更字段是一条 key 路径，如 `[['accessKeyId'], ['securityToken']]`，
   不是扁平字符串数组
2. **它只派发给所属 fiber**（文档原文：*dispatched to the owning fiber only*）。发射时构造了一个
   过滤用的 self context：

   ```js
   // $DSH_PKG/cordis-plugin-loader/lib/index.js:417
   const self = Object.create(fiber.ctx);
   self[Context.filter] = (owner) => owner.fiber === fiber;
   fiber.ctx.emit(self, "loader/volatile-update", paths);
   ```

   所以**别的插件收不到你的配置变更**，你只能收到自己的。想跨插件广播要用自己的事件。

   发射处在 `try/catch` 里（只记日志），且**每个值在派发前都已提交**——监听器读到的必然是最终值。

### 2.3 为什么"延迟一下"没用

ALS 沿 **promise 续体**传播。实测结论（写过一个最小复现验证）：

| 逃逸手段 | 结果 |
|---|---|
| 直接调用 | ❌ 仍在事务内 |
| `await` 之后 | ❌ 仍在事务内 |
| `setTimeout` / `setImmediate` / `queueMicrotask` | ❌ 仍在事务内 |
| `Promise.resolve().then(...)` | ❌ 仍在事务内 |
| **事务外**构造的 `AsyncResource` + `runInAsyncScope` | ✅ **能逃出** |
| 事务**内**构造的 `AsyncResource` | ❌ 逃不出 |

```js
import { AsyncLocalStorage, AsyncResource } from 'node:async_hooks'
const als = new AsyncLocalStorage()
const outside = new AsyncResource('x')          // 在事务外构造

als.run(true, () => {
  als.getStore()                                 // true
  setTimeout(() => als.getStore(), 0)            // true  ← 逃不出
  outside.runInAsyncScope(() => als.getStore())  // undefined ← 逃出
})
```

**但不要用这个去绕**。它绕过的是框架**刻意设置**的守卫，属 hack。
正确做法是换通道（§4），或把写回挂到事务**之后**的官方事件（§2.4）。

### 2.4 事务之后有什么事件可用

`dsh-settings` 的 `write()` 在 `await configEditor.edit(...)` **返回之后**调 `describe()`，
而 `describe()` 会发 `settings/document-updated`：

```js
// $DSH_PKG/dsh-settings/lib/index.js:435（在 describe() 内，edit() 已 await 完毕）
if (previous?.raw !== raw || previous.autoGenerate !== autoGenerate)
  this.ownerContext.emit("settings/document-updated", entry.options.id, revision);
```

此时 ALS 里**没有**事务（已实测确认），在此回写合法。

**事件声明**：`$DSH_PKG/dsh-settings/lib/types/types.d.ts:73`
```ts
'settings/document-updated'(ns: SettingsNamespace, revision: number): void;
```

### 2.5 框架自己怎么用 `loader/volatile-update`

三个官方插件，全都**只做内存重建**，无一回写 settings：

```js
// dsh-llm-deepseek:2269 —— 重新计算 retry policy，必要时 replace 注册
ctx.on("loader/volatile-update", () => {
  let policy;
  try { policy = dependencies.options().retryPolicy; }
  catch (error) { ctx.logger.warn(error); return; }
  if (deepEqualJson(policy, registeredPolicy)) return;
  registration.replace([provider]);
  registeredPolicy = policy;
});

// dsh-llm-pi-ai:2624 —— 重建 facts + 确保目录存在
ctx.on("loader/volatile-update", () => {
  try { ensureRegistrationFacts(); ensureDirectory(); }
  catch (error) { ctx.logger.error(error); }
});

// dsh-client-product-analytics:109 —— 通知自己的订阅者
ctx.on("loader/volatile-update", () => {
  for (const listener of this.listeners) listener();
});
```

**判据**：这个事件是给你"配置变了，重建你的内存状态"用的，不是给你"回写配置"用的。

---

## 3. Settings 写入路径

### 3.1 服务端 API

```ts
// $DSH_PKG/dsh-settings/lib/types/index.d.ts
configure(presentation: {...}): void
prepareDocument(): Promise<string>
describe(options?: SettingsDescribeOptions): SettingsDescriptor[]
update(ns: string, patch: object, expectedRevision?: number): Promise<void>
replace(ns: string, section: object, expectedRevision?: number): Promise<void>
mutate(ns: string, ops: readonly SettingsPathOp[], expectedRevision?: number): Promise<void>
```

三者关系（`dsh-settings/lib/index.js:470+`）：`update` 是 merge，`replace` 是"先重置再套用"，
`mutate` 是**逐字段操作**、且**只有它能指定 volatile path**：

```ts
// 操作形状（$DSH_PKG/dsh-settings/lib/types/types.d.ts:47）
type SettingsPathOpView =
  | { op: 'set';   path: string[]; value: JsonValue }
  | { op: 'unset'; path: string[] }
```

`write()` 里会校验（`index.js:508-511`）：**只有 volatile 字段可写**，否则抛
`Config field "<path>" is not volatile`。

### 3.2 `ns` 是什么

**`ns` = Loader 那一行的 `id`**，即 profile `cordis.patch.yml` 里的行 id，
也是插件 `apply()` 里 `ctx.fiber.entry?.options.id` 的值。

```yaml
# ~/.dsh/profiles/<name>/cordis.patch.yml
- id: aishell-client-credentials        # ← 这个就是 ns
  name: "@huaweidevtools/aishell-dsh-client-credentials"
  config:
    credentialsStored: true
```

### 3.3 浏览器侧：configForms

```ts
// $DSH_PKG/dsh-client-ui-settings/lib/types/client/config-form.d.ts
class ConfigFormController<T> implements ConfigForm<T> {
  getSnapshot(): ConfigFormSnapshot<T>        // 稳定引用，uSES 安全
  subscribe(listener: () => void): () => void
  set(field: string, value: unknown): Promise<boolean>
  unset(field: string): Promise<boolean>
  mutate(ops: readonly SettingsPathOpView[], expectedRevision?: number): Promise<boolean>
}

class ConfigForms extends Service {
  get<T>(entryId: string): ConfigForm<T>
  whileServed(namespaces: readonly string[], register: (served: ReadonlySet<string>) => () => void): () => void
  readonly developerTools: DeveloperToolsPreference
}
```

- 返回值 `boolean` = **宿主是否接受**；`false` 表示被拒（revision 冲突等）
- **读始终合法**。非法的只有"在 volatile-update 处理器里写"
- `whileServed` = "仅当宿主确实提供该 namespace 时才注册这块 UI"，避免在没有该插件时留下痕迹

### 3.4 revision 乐观并发

`describe()` 为每个 ns 维护 `revision`：内容或 `autoGenerate` 变化时 +1。
写入可带 `expectedRevision` 做 CAS，不匹配抛 `SettingsConflictError(ns, expected, actual)`。
浏览器侧的 `ConfigFormController` 会自动带上最近已知 revision，并在失败后恢复读。

---

## 4. 浏览器 ↔ 宿主通道：四种，选哪个

| 通道 | 适用 | 第三方插件可用？ | 认证 |
|---|---|---|---|
| **`ctx.connection.fetch.register`** | 自定义 HTTP 端点、流式、原生响应 | ✅ **可以** | `/api` 围栏 + cookie |
| `ctx.connection.rpc.handle(prefix)` | 逻辑 RPC 通道 | ✅ 可以 | 同上 |
| Typert Remote（`@Remote` + `$mount`） | 框架内部跨进程类型投影 | ❌ **不行**（见 §4.2） | 同上 |
| `ctx.credentials` / `credentials/set` | 框架托管的密钥 | ⚠️ 可以，但**落点不是你的 keyring**（见 [§12](#12-凭据-seam本次未采用但要知道)） | — |

### 4.1 `ctx.connection.fetch.register`（本次采用）

```ts
// 签名（$DSH_PKG/dsh-client-connection/lib/types/rpc.d.ts:111）
interface ConnectionFetchRoute {
  readonly path: string                                        // 必须以 /api 开头
  readonly methods: readonly ('GET' | 'HEAD' | 'POST')[]
  readonly requestBody: 'buffered' | 'streaming'               // buffered 受 JSON 上限；streaming 有背压无总量上限
  readonly fetch: (request: Request) => Promise<Response>
}
// 返回 disposer，交给 ctx.effect 管生命周期
register(route: ConnectionFetchRoute): () => Promise<void>
```

宿主侧完整写法：

```ts
export const inject = ['connection']

ctx.effect(() => ctx.connection.fetch.register({
  path: '/api/aishell/credentials',
  methods: ['GET', 'POST'],
  requestBody: 'buffered',
  fetch: (req: Request): Promise<Response> =>
    req.method === 'GET' ? statusHandler() : saveHandler(req),
}), 'my-plugin: credentials route')
```

浏览器侧：

```ts
const ROUTE = 'api/aishell/credentials'   // 注意：无前导斜杠
const response = await fetch(ROUTE, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(payload),
  // 同源请求默认带 cookie；官方插件也用 credentials:'include' 显式表达
})
```

**关键性质**：
- 路由是 **fiber-scoped**（`registerFetchRoute(owner, route)` 里 `owner.effect(...)`），
  插件重载**自动清理**，不会泄漏
- `requestBody: 'buffered'` 的请求受 `ConnectionConfig.maxRequestBodyBytes` 限制——
  **默认 300 MiB**（`DEFAULT_MAX_REQUEST_BODY_BYTES = 300 * 1024 * 1024`，`index.js:25`）。
  超限时：有 `Content-Length` 就直接拒；分块传输则在累计字节数超限时中断（`index.js:50,61`）
- 用 `Response.json(...)` 返回；这是标准 Fetch API 的 `Response`
- `assertImageBodyCapacity`（`index.js:791`）会校验该上限不低于图片聚合限制——
  调小它可能让插件启动失败

**参考实现**：
- `dsh-client-file-upload/lib/index.js:171` — 流式上传
- `dsh-client-ui-deliverables/lib/index.js:49,55,84` — 一批 GET/POST 路由
- `dsh-api-session-controller/lib/index.js:2396` — `/api/file`
- `dsh-session-log-export/lib/index.js:516` — 带 HEAD 的下载

### 4.2 Typert Remote：看起来对，但第三方用不了

`@deepseek-ai/dsh-typert-protocol` 提供了完整机制：
`@Remote` 装饰器、`TypertRemoteService` 基类、`TypertRemoteContribution`、`$mount(contribution)`、
`TypertRemoteRegistry.register(contribution)`……

**但走不通**：各包的 Remote 描述符是被**代码生成器**产出、并被**打进 `dsh-api-remotes` 自己的
client bundle**（源码里可见 `TYPERT_REMOTE$1` 到 `TYPERT_REMOTE$23` 等常量，
见 `dsh-api-remotes/lib/client.js`）。第三方插件**没有把自己的贡献注册进去的入口**。

```js
// dsh-api-remotes/lib/client.js:4328 起，是一长串内联的 remote 描述符
//#region ../../client/product-analytics/lib/typert.remote-client.js
const TYPERT_REMOTE$23 = { package: '...', descriptors: [...] }
```

**结论**：想在插件里加浏览器可调的自定义 API，用 §4.1，不要试图走 Typert。

### 4.3 客户端如何知道自己能调什么

package.json 声明：

```json
{
  "dsh": {
    "client": {
      "platform": "web",
      "inject": ["@deepseek-ai/dsh-client-ui-settings", "@deepseek-ai/dsh-client-locale"],
      "immediately": false
    }
  }
}
```

`DshClientManifest`（`$DSH_PKG/dsh-package-manifest/lib/types/types.d.ts:76`）：
- `platform`（必填）：Web 消费者选 `web`
- `inject`：**信息性的包名依赖**，不是 Cordis 服务注入
- `immediately`：boot 第一阶段注册屏障；省略 = 走共享应用批次

注意：`dsh.client.inject` 是**包名**，而 Cordis 的 `export const inject` 是**服务名**。两者不同。

---

## 5. 认证围栏

### 5.1 两道检查

```js
// $DSH_PKG/dsh-client-connection/lib/index.js:585
requestRejection(request) {
  if (!isTrustedApiRequest(request, this.trustedHosts)) return 403;
  return this.browserAuth.isAuthenticated(request) ? void 0 : 401;
}
```

**先 trust 后 auth**，都在路由匹配**之前**。

```js
// index.js:205
function isTrustedApiRequest(request, trustedHosts) {
  const host = header(request.headers, "host");
  if (host === undefined) return false;
  const hostUrl = parseAuthority(host);
  if (hostUrl === undefined) return false;
  if (!isLoopbackHostname(hostUrl.hostname) && !isTrustedAuthority(hostUrl, trustedHosts)) return false;
  if (header(request.headers, "sec-fetch-site") === "cross-site") return false;
  const origin = header(request.headers, "origin");
  if (origin === undefined) return true;
  try { return new URL(origin).host === hostUrl.host; } catch { return false; }
}
```

通过条件是：**loopback 主机名**（或部署声明的 `trustedHosts`）+ **非 cross-site** + **Origin 与 Host 同源**。

### 5.2 ⚠️ 未认证探测无法判断路由是否存在

因为围栏在路由匹配**之前**执行，一个**不存在**的 `/api/*` 路径同样返回 401：

```
GET /api/aishell/credentials    → 401
GET /api/aishell/nonexistent    → 401   ← 也是 401
```

**所以**：拿不到认证凭据时，`curl` 得到 401 **不能**证明"路由已注册"。
要验证路由存在，必须带认证（会话 cookie），或从服务端日志/进程内确认。

（这是本次踩过的一个判断错误——一度把 401 当作"注册成功"的证据。）

### 5.3 浏览器侧如何通过

- 页面加载时通过 URL 的 `?token=...` 或 cookie 完成认证
- 会话 cookie 前缀 **`dsh-auth-`**
- 持久化记录键：`credentialKey("client-connection", "browser-session")`
- cookie 寿命默认 30 天（`cookieMaxAgeDays`）
- 之后浏览器只需**同源 fetch**，cookie 自动携带

---

## 6. Cordis 插件骨架

### 6.1 宿主插件

```ts
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'

/** 插件名，也被 Loader 用作默认的 entry id。 */
export const name = 'aishell-client-credentials'
/** 依赖的服务；未就绪则不激活。 */
export const inject = ['settings', 'connection']

export const Config = z.object({
  credentialsStored: z.boolean().default(false).volatile(),
  accessKeyIdHint: z.string().default('').volatile(),
})

export function apply(ctx: Context, config: z.infer<typeof Config>): void {
  // 所有注册都包在 ctx.effect 里 —— 返回 disposer，随 fiber 卸载
  ctx.effect(() => ctx.settings.configure({ auto: false }, ctx.fiber), 'label')
}
```

要点：
- `inject` 是**服务名**数组（`'settings'`、`'connection'`、`'llm'`…）
- `ctx.effect(fn, label)` 里 `fn` 返回 disposer；**所有注册都要走它**，否则重载会泄漏
- `ctx.fiber.entry?.options.id` = 本插件的 settings namespace（§3.2）
- `ctx.logger.warn/error` 而非 `console.*`

### 6.2 `ctx.effect` 的正确用法

```ts
// 返回 disposer
ctx.effect(() => someService.subscribe(handler), 'my-plugin: subscription')

// 返回清理函数
ctx.effect(() => {
  const controller = new AbortController()
  return () => controller.abort()
}, 'my-plugin: abort on dispose')
```

**它也是错误传播的边界**：`ctx.effect` 内抛错会导致整个条目激活失败——这正是 §1.1
那个"路由重复注册"让插件静默失效的原因。

---

## 7. Config / Volatile / Schema

### 7.1 `Volatile<T>`

```ts
// $DSH_PKG/cosmokit/lib/types/volatile.d.ts:7
interface Volatile<T> {
  /** 当前不可变快照（值缺失时为 undefined）。 */
  get(): VolatileSnapshot<T>
}
```

**只有 `get()`**——没有 `set`、没有 `subscribe`。这是刻意的：volatile 引用由宿主运行时更新，
插件只能读。**更新只能通过 settings 写入路径**（§3）。

`VolatileSnapshot<T>` 递归 readonly。

### 7.2 Schema 修饰符

```ts
z.object({
  plain:      z.string().default(''),            // 普通字段：改动会重挂插件
  hot:        z.string().default('').volatile(), // volatile：热更新，不重挂
  secretVal:  z.string().role('secret'),         // 脱敏：不上 wire、日志打码
})
```

- `.volatile()` → 进 volatile 集合，`loader/volatile-update` 能带它；**也是 `mutate` 唯一能写的字段**
- `.role('secret')` → `redactSecrets` 处理，`describe({redactSecrets:true})` 时替换为占位

**重要**：普通（非 volatile）字段变了会导致插件**重挂**；volatile 字段只更新引用。
`configEditor.edit` 里会检查：

```js
if (!deepEqual(fiber.config, candidate, true)) {
  this.ctx.logger.debug("ordinary config values ... changed with its volatile values; applying the ordinary update");
  return false;   // → 走重挂路径
}
```

### 7.3 配置从哪来

优先级（`configEditor.configuration()` 返回 `{entry, inherited, override}`）：
profile patch → 继承（bundles） → 命令行 overlay。
profile 文档是**唯一可写层**；被 home patch 或 CLI 覆盖时写入会抛
`Configuration for "<id>" is overridden by a home patch or command-line overlay`。

---

## 8. 客户端插件与构建产物

### 8.1 产物形态

客户端半必须是包在 `window.__ModuleLoader__.load({...})` 里的 **CJS 闭包工厂**：

```js
window.__ModuleLoader__.load({
  id: "@huaweidevtools/aishell-dsh-client-credentials",
  factory: (require) => {
    var module = { exports: {} }; var exports = module.exports;
    // ... 打包后的代码 ...
    return module.exports;
  }
});
```

用 tsdown 实现（本仓库 `packages/aishell-credentials/tsdown.config.ts`）：

```ts
const BANNER = `window.__ModuleLoader__.load({ id: "@huaweidevtools/aishell-dsh-client-credentials", factory: (require) => {`
const FOOTER = 'return module.exports; } });'
const INTRO  = 'var module = { exports: {} }; var exports = module.exports;'

export default defineConfig([
  { name: 'node',   entry: ['src/index.ts'], outDir: 'lib', format: ['esm'], platform: 'node', dts: true },
  { name: 'client', entry: { client: 'src/client/index.ts' }, outDir: 'lib', format: ['cjs'],
    platform: 'browser', external: isExternal, outputOptions: { entryFileNames: 'client.js', banner: BANNER, footer: FOOTER, intro: INTRO } },
])
```

**平台模块必须是 external**（由 shell 的模块表提供）：
`react`、`react/jsx-runtime`、`react-dom`、`react-dom/client`、`@deepseek-ai/cordis`、
`@deepseek-ai/dsh-client-store`、`@deepseek-ai/dsh-client-ui-slots`、
`@deepseek-ai/dsh-client-ui-primitives`、`@deepseek-ai/dsh-client-ui-dockkit`。

### 8.2 package.json 的 exports

```json
{
  "exports": {
    ".":        { "types": "./lib/types/index.d.ts",        "default": "./lib/index.js" },
    "./client": { "types": "./lib/types/client/index.d.ts", "default": "./lib/client.js" },
    "./package.json": "./package.json"
  },
  "dsh": { "client": { "platform": "web", "inject": [...] } }
}
```

**`./package.json` 必须导出**——`dsh.client` 清单是从它读的。

### 8.3 客户端的 `inject` 是服务名

```ts
// src/client/index.ts
export const inject = ['slots', 'locale', 'configForms']
```

用 slots 要 `'slots'`；用 locale 要 `'locale'`；用 configForms 要 `'configForms'`；
要调 fetch 路由则**不需要**在客户端注入 `connection`（fetch 是纯 HTTP）。

### 8.4 类型导入（很重要）

Cordis 用**声明合并**扩展 `Context`。要用某个服务，必须 **type-only import** 对应包把声明"拉"进来：

```ts
import type {} from '@deepseek-ai/dsh-settings'              // ctx.settings
import type {} from '@deepseek-ai/dsh-client-connection'     // ctx.connection
import type {} from '@deepseek-ai/cordis-plugin-loader'      // ctx.loader + Fiber.entry
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'    // settings.section 槽位 + ctx.configForms
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'    // ctx.slots
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client' // conversation.* 槽位
import type {} from '@deepseek-ai/dsh-client-locale/client'         // ctx.locale
```

**这类 import 不是装饰**。本次删掉 `cordis-plugin-loader` 的 import 后立刻报
`Property 'entry' does not exist on type 'Fiber'`——因为 `Fiber.entry` 正是由它合并进来的。

记得把这些包加进 `devDependencies`，否则类型解析不到。

---

## 9. Slots 系统

### 9.1 注册

```ts
ctx.effect(() => ctx.slots.inject('settings.section', () =>
  ctx.slots.register({
    name: 'settings.section',
    id: 'aishell',
    order: 50,
    label: () => 'AI Shell',
    locale: NS,                          // 声明后 props 上会有类型化的 t
    inject: () => ({ ...businessFace }), // 返回的对象成为组件 props 的一部分
  }, MyComponent)
), 'label')
```

`BaseOptions`（`$DSH_PKG/dsh-client-ui-slots/lib/types/index.d.ts:597`）：

| 字段 | 说明 |
|---|---|
| `name` | 目标槽位键（**必填**） |
| `id` | 条目标识，用于诊断与去重 |
| `order` | 同槽位内的排序 |
| `label` | 标签（section 类槽位用于导航） |
| `locale` | 字典命名空间；声明后组件 props 得到类型化 `t` |
| `children` | 子槽位声明 + 渲染授权 + 运行时规格，三合一 |
| `store` | store 座位：共享 handle 或独占工厂 |
| `inject` | 业务面工厂，返回值并入组件 props |
| `registrant` | 诊断用的注册者标识 |

### 9.2 槽位类型

```ts
type SlotKind  = 'single' | 'list' | 'keyed' | 'chain'
type SlotScope = 'root' | 'session-maybe' | 'session'
```

- `single` — 单占用
- `list` — 有序列表
- `keyed` — 按 key 派发
- `chain` — 选择器路由的接管链

`scope` 决定 `inject` 工厂收到什么参数（`InjectParams`，`index.d.ts:483`）：
- `session` → `[sessionId]`（必然存在）
- `session-maybe` → `[sessionId | undefined]`
- `root` → `[]`
- 声明了 `store` 还会追加 `actions`

### 9.2.1 ⚠️ `priority`：越低越优先（最容易出错的一处）

**`single` 槽渲染优先级「最低」的那个注册，默认值是 0。**
来源（`dsh-client-ui-slots/lib/index.js`）：排序是升序，`entries[0]` 即 winner；

```js
next.sort(spec.kind === 'list'
  ? (a, b) => (a.options.priority ?? 0) - (b.options.priority ?? 0) || (a.options.order ?? 0) - (b.options.order ?? 0)
  : (a, b) => (a.options.priority ?? 0) - (b.options.priority ?? 0))
```

配套约束：

| 事实 | 后果 |
|---|---|
| `single` 槽是**升序取第一个** | 写入正值（如 `30`）**永远输给任何 ≤0 的注册者** |
| 同优先级**不能有两个** `single` 注册 | 重复会抛 `single slot "..." already has a registration` |
| 报错原文写着 `lowest renders` | 出错时按这句理解，别按直觉 |

**失败形态很隐蔽**：占位被别人拿着时，`register()` **照常返回 disposer**，
只是组件**永远不渲染**——因此它的 `inject` 工厂**永不执行**，注册期间没有任何异常。
诊断信号就是这个不对称："注册成功" + "inject 从未触发" ⇒ 先查 priority。

- 想抢过默认（0）或官方实现：用 **负数**（`aishell-brand` 用 `-1` 抢官方 brand）
- 想排在别人后面：**不要靠 priority**，用 flex 的 `order`（见 §9.2.2）
- `list` 槽才用 `id` + `order`；`single` 槽只认 `priority`（写 `id` 会 TS 报错）

### 9.2.2 视觉顺序 ≠ 注册顺序

槽位在容器里的**位置由父组件的 JSX 写死**，注册者改不了。
要在兄弟元素之间换位，用 flex 的 `order`（组件自己的 style 就行，不用碰 DOM）：

```tsx
// hero 行里排在 agentPreset（order 默认 0）之后
<div style={{ order: 1, flex: 'none' }}>...</div>
```

**别用 `marginLeft: 'auto'` 做这件事**：它会把剩余空间全部吸走，
元素被顶到容器最边缘、与相邻元素之间出现一大段空白。
除非要的就是"贴容器右端"，否则用 `order` + 容器自身的 `gap`。

### 9.3 已声明的槽位键（节选）

**Conversation**（`dsh-client-ui-conversation/lib/types/client/contract/slots.d.ts`）：

| 槽位 | kind | scope | 备注 |
|---|---|---|---|
| `conversation.composer.dock` | list | session | 输入框**下方**的环境条目 |
| `conversation.input.dock` | list | session | 输入卡片**上方**的全宽条目 |
| `conversation.input.overlay` | list | session | 卡片**内部**的浮动条目 |
| `conversation.input.left` / `.right` | list | session | 工具行左右控件 |
| `conversation.input.model` / `.plan` / `.permission` | single | session | 工具行命名控件 |
| `conversation.input.activity` | single | session | 模型选择器之后、可展开 |
| `conversation.composer.bar` | single | session-maybe | 常驻输入体（hero 也渲染） |
| `conversation.hero.brand.mark` | single | root | 空白会话的 brand 标记 |
| `conversation.hero.workspace` | single | root | 空白会话的工作区选择 |
| `conversation.hero.agentPreset` | single | session-maybe | 新会话的 preset 控件 |
| `conversation.header.leading` | single | root | 会话标题前的全局导航 |
| `conversation.session.header.actions` / `.utilities` | list | session | 标题旁操作 |
| `conversation.session.header.corner` | single | session | 头部最右角 |
| `conversation.view` | list | session | 会话视图 |

**Settings**（`dsh-client-ui-settings/lib/types/client/contract/slots.d.ts`，全部 `root` scope）：

| 槽位 | kind | 用途 |
|---|---|---|
| `settings.section` | list | **一个设置页**。注册项带 `id`(section key，驱动 `only` 过滤)、`order`、`label` |
| `settings.trigger` | single | 侧栏底部触发器内容（图标 + 标签） |
| `settings.launcher` | single | 可选的侧栏账号启动器 |
| `settings.header` | single | 面板标题文本位 |
| `settings.action` | list | 内容列头部、Close 之前的操作 |
| `settings.close` | single | 关闭按钮的无障碍标签文本 |
| `settings.plugins.tab` | list | Plugins 分区内的一个页签 |
| `settings.onboarding` | list | 引导步骤 |
| `settings.general.item` | list | General 分区内的一行偏好 |

`SettingsSectionOwnerProps`（`slots.d.ts:154`）只给 `{ close: () => void }`——
**分区内容全部由你自己渲染**，包括标题。所以注册项要给 `label`，组件里也要自己画 `<h2>`。

侧栏设置触发器在 `sidebar.settings`（由 `dsh-client-ui-sidebar` 声明）。
「点击外部按钮打开设置」没有公开 API——设置面板的开关状态是 `SettingsRoot` 组件内部的。
实践做法是模拟点击 `[data-slot="sidebar.settings"] button[aria-haspopup="dialog"]`
（用 slot key + ARIA 选择器，而不是 CSS-module 类名）。

### 9.4 ⚠️ `conversation.composer.dock` 只在有会话时渲染

它的 `scope` 是 `session`，所以**空白/hero 页面不会渲染**。
需要"首页也显示"就要换槽位（如 `conversation.hero.*`，那些是 root scope）。

**hero 与 composer 的区别**：`conversation.composer.bar` 的 owner props 里有
`variant: 'hero' | 'composer'` 与 `phase: 'settling' | 'hero' | 'active'`——
需要在两种形态下都工作就挂 bar 级别的槽位。

### 9.4.1 ⚠️ `scope` 不是渲染的全部条件——还有硬编码守卫

`scope` 只说"需不需要会话"，**真正的渲染还受父组件 JSX 里的条件约束**。
空白会话下这一整排都**不渲染**（`InputBar`）：

```jsx
{variant === "composer" && input !== void 0 && sessionId !== void 0
   ? renderSlot("conversation.composer.dock", {}) : null}
{sessionId === void 0 ? null : renderSlot("conversation.input.right", {})}
{sessionId === void 0 ? null : renderSlot("conversation.input.model", {...})}
```

而 `variant` 由这里决定：`variant: hero ? "hero" : "composer"`。
**所以 `composer.dock` 在空白会话下是 `variant === "hero"` 把它挡掉的**——
即使那个容器本身是渲染的。

**结论**：空白会话下可用的槽位只有 `conversation.hero.*`
（`brand.mark` / `workspace` / `agentPreset`，**全是 `single`**），
`conversation.header`（`session-maybe`），以及 `conversation.composer.bar`（`session-maybe`，但那是整个输入体，接管即替换）。

**想要"输入框下方 + 空白会话可见"是做不到的**：那个位置是 `InputBar` 的
`dock` div（`ContextMeter` 也住在里面），而它里面的槽全被 `sessionId` 守卫。
只剩 DOM 注入一条路——见 §9.4.2 的代价。

### 9.4.2 ⚠️ `heroWorkspaceRow` 的真实结构

空白会话那一行（`workspace` + `Standard mode` 所在）是：

```jsx
heroWorkspaceRow = (
  <div className="heroWorkspaceRow">        // display:flex; gap:2px; padding:0 16px 0 20px
    <WorkspaceChip />                        // 硬编码组件，不占槽位
    {renderSlot("conversation.hero.workspace", {...})}   // 空槽（0.2.0-rc.1 无人注册）
    {renderSlot("conversation.hero.agentPreset", {})}    // "Standard mode"
  </div>
)
```

要点：

- 那个 **`WorkspaceChip` 是硬编码的**，不是 `hero.workspace` 槽；槽是**选择菜单**的座位
- `hero.workspace` 收的是 **workspace picker 的 props**（`open`/`anchorRef`/`selectedId`/`onPick`/`onClose`），
  占用它就得忽略这些 props（我们不需要它们）
- **这一行没有"最右边"的空位**——最后一个位置被 `agentPreset` 占着

### 9.5 组件 props 的拼装

```ts
type ComposedProps<K, EntryKey, S, H, I, M, N> =
  & PropsRuntime<K, EntryKey>     // 槽位自身 + 标准 props（按 scope 变化）
  & PropsRenderSlots<S>           // 子槽位渲染
  & PropsRenderFactories
  & PropsStore<H>                 // 声明的 store handle
  & InjectFace<I>                 // 你的业务面
  & MatchedShare<...>
  & PropsLocale<N>                // 声明的 locale → t
```

常写字面量：

```ts
export type MyProps =
  & PropsRuntime<'settings.section'>
  & InjectFace<MyInjected>
// 需要 t 时再加 & PropsLocale<'my-ns'>
```

**`InjectFace` 会把 `hooks` 字段特殊处理**：`inject: () => ({ hooks: { x: store } })`
会被转成组件 props 上的 `useX` 选择器 hook。这是框架的约定：

```ts
interface MyInjected {
  hooks: { credentials: SnapshotStore<Status> }
}
// 组件里：props.useCredentials(s => s)
```

---

## 10. Locale 与类型化 `t`

### 10.1 注册与绑定

```ts
ctx.effect(() => ctx.locale.register('aishell', { zh, en }), 'dicts')
const t = ctx.locale.bind('aishell')
```

**类型化形式要求两份字典齐全**（`BuiltInLocaleId = 'zh' | 'en'`，
见 `dsh-client-locale/lib/types/locale-settings.d.ts:10`），
且 key 集合必须与 `LocaleNamespaceMap` 声明**完全一致**——多一个少一个都是编译错误。
这是"双语平衡"的强制。

### 10.2 声明合并

```ts
// packages/aishell-credentials/src/client/locales.ts
export const NS = 'aishell' as const
export const zh = { 'account.unconfigured': '未配置凭据' } as const
export const en = { 'account.unconfigured': 'No credentials' } as const
export type AishellLocaleKey = keyof typeof zh

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap { aishell: AishellLocaleKey }
}
```

之后 `PropsLocale<'aishell'>` 就解析出类型化的 `t`。

### 10.3 回退链

查找顺序：**当前语言** → 该语言的 `fallback` 链 → 同一个 key 在 **`common`** 命名空间重走一遍 → 显示 key 本身。
英语既是默认回退语言，也是浏览器未指定语言时的初始语言。

### 10.4 `t` 的两个来源

- **组件 props 的 `t`**：注册时声明 `locale: NS`，框架合成
- **注入的 `t`**：`ctx.locale.bind(NS)`，返回引用**稳定**（重复 bind 返回同一函数），
  可以放进 inject 面而不破坏记忆化

---

## 11. 类型声明合并清单

Cordis 的扩展全靠声明合并。**用之前先 import**：

| 你想用 | import 这个 | 得到的 |
|---|---|---|
| `ctx.settings` | `@deepseek-ai/dsh-settings` | SettingsService |
| `ctx.connection` | `@deepseek-ai/dsh-client-connection` | HostConnectionHandle |
| `ctx.credentials` | `@deepseek-ai/dsh-credentials` | CredentialProvider |
| `ctx.loader` / `Fiber.entry` | `@deepseek-ai/cordis-plugin-loader` | Loader / Entry |
| `ctx.hmr` | `@deepseek-ai/dsh-hmr` | Hmr（含 `runExclusive`） |
| `ctx.configForms` | `@deepseek-ai/dsh-client-ui-settings/client` | ConfigForms |
| `ctx.slots` | `@deepseek-ai/dsh-client-ui-renderer/client` | SlotRegistry |
| `ctx.locale` | `@deepseek-ai/dsh-client-locale/client` | LocaleRuntime |
| `SlotMap['settings.section']` | `@deepseek-ai/dsh-client-ui-settings/client` | 槽位契约 |
| `SlotMap['conversation.*']` | `@deepseek-ai/dsh-client-ui-conversation/client` | 槽位契约 |
| `LocaleNamespaceMap['common']` | `@deepseek-ai/dsh-client-locale/client` | 共享词表 |

写法统一为 `import type {} from '<包>'`（type-only，不产生运行时依赖）。

### 11.1 事件也在合并表里

```ts
declare module '@deepseek-ai/cordis' {
  interface Events {
    'loader/config-update'(): void
    'loader/entry-init'(entry: Entry): void
    'loader/partial-dispose'(entry: Entry, legacy: Partial<EntryOptions>, active: boolean): void
    'loader/volatile-update'(paths: readonly (readonly string[])[]): void   // 只发给所属 fiber
    'loader/patch-context'(entry: Entry, next: () => void): void             // waterfall
    'settings/document-updated'(ns: SettingsNamespace, revision: number): void
    'credentials/reference-updated'(ref: CredentialRef): void
    'credentials/record-updated'(key: CredentialKey): void
    'locale/change'(snapshot: LocaleSnapshot): void
    'hmr/change'(url: string): void
    'hmr/reload'(reloads: Map<Plugin, Reload>): void
    'connection/request'(request, response, next): Promise<void>             // waterfall
  }
}
```

事件的 `@mode` 语义（JSDoc 里标注）：
- `emit` — 普通广播
- `waterfall` — 可拦截/改写，需调 `next()`
- `parallel` — 并行

**监听器失败是**contained**的**：sync throw 和 async rejection 都被记录而**不影响已提交操作的结果**——
除了 `INVARIANT` 编码的失败会重抛。所以别指望用监听器里的异常去回滚操作。

---

## 12. 凭据 seam（本次未采用，但要知道）

`@deepseek-ai/dsh-credentials` 提供 `ctx.credentials`（抽象类 `CredentialProvider`）。
**两套互不相通的关键字空间**：

| 关键字 | 语义 |
|---|---|
| `CredentialRef` | POSIX 环境变量名，如 `DEEPSEEK_API_KEY`。回答"这个名字背后是什么值" |
| `CredentialKey` | `<scope>/<id>`，`scope` 是拥有者插件名。回答"这个插件为这个 id 持有什么" |

主要方法：`resolve` / `describe` / `set` / `unset` / `readRecord` / `describeRecord` /
`listRecords` / `modifyRecord` / `deleteRecord`。

### 12.1 浏览器可直接调

`dsh-api-settings-controller` 导出了 Remote 命名空间（`typert.remote-client.d.ts`）：

```ts
interface TypertRemoteNamespaceMap {
  'credentials': {
    describe: (refs: string[]) => Promise<RemoteResult<Record<string, CredentialInfo>>>
    set: (ref: string, value: string) => Promise<RemoteResult<void>>
    unset: (ref: string) => Promise<RemoteResult<void>>
  }
  'settings': {
    describe, mutate, replace, update, openSettingsDocument
  }
}
```

官方 Models 页就是这么存 provider key 的
（`dsh-client-ui-settings-models/lib/client.js:2784`）：

```js
const response = await ctx.remote.credentials.set(ref, value)
```

页面在 `inject` 里声明 `'remote.credentials'`、`'remote.settings'` 等。

### 12.2 落点在哪 ← **决定性的**

`dsh-credentials-local` 是 `dsh-base` bundle 的组成部分
（`dsh-base/cordis.patch.yml:118`），它把值写到：

```
$DSH_HOME/.credentials.yaml      （版本 1，mode 600，provider 管理的可写源）
  > <cwd>/.env                    （只读回退）
  > $DSH_HOME/.env                （只读回退）
```

写入走 `withFileLock` + `writeFileAtomic`，**文件里只有凭据**（不是 dotenv 格式）。

**所以**：如果你要把密钥存到**自己的** keyring（而不是框架的 `.credentials.yaml`），
这条通道不适用——用 [§4.1](#41-ctxconnectionfetchregister本次采用) 的 fetch 路由。

---

## 13. 诊断方法论

### 13.1 ALS 上下文的探针

想知道某段代码是否在 HMR 事务内：

```js
import { AsyncLocalStorage } from 'node:async_hooks'
// 在插件 apply() 里，通过 ctx.get('hmr') 拿到实例后探测
const storing = ctx.get('hmr')?.executing?.getStore?.()
```

更通用的做法：任何 ALS 守卫都可以用"在事务外构造 `AsyncResource`"来对照验证（§2.3）。

### 13.2 `loader/volatile-update` 里打日志

这是定位"哪条写入路径失败"最有效的探针。本次就是靠它发现：
**`apply()` 里的写入成功，只有 volatile-update 里的失败**——由此锁定链条。

**记得事后删掉探针**。

### 13.3 插件"静默不工作"

先找日志里的：
```
warning: N entry did not activate
<plugin-name> (<package>): Error: ...
```
`ctx.effect` 内抛错会让整个条目失效，但**不会**让进程退出——很容易被忽略。

### 13.4 401 不能证明路由存在

见 [§5.2](#52--未认证探测无法判断路由是否存在)。必须带认证才能验证路由。

### 13.5 验证插件是否真的生效

- 符号链接安装 + `patchReload: live` 时，改源码后宿主半会热重载
- 客户端半需要**浏览器刷新**
- 检查 `lib/` 产物是否真的更新了（`grep` 关键字符串），不要假设构建成功就等于产物变了

`plugin-spec`：DSH 实际加载的是**构建产物**（`lib/client.js`），不是 `src/`。
profile 里的 `node_modules/@huaweidevtools/*` 是符号链接指向工作区，所以构建后
**文件是新的、但浏览器里跑的还是旧代码**——除非强刷。
判断方法：F12 → Network → 搜 `client.js` → Response 里 grep 你要的字符串。

### 13.6 注册成功但组件不渲染——按这个顺序查

这个症状**没有任何异常**，只表现为"元素不出现"。按代价从低到高：

1. **浏览器加载的是旧 bundle** → 强刷（Ctrl+Shift+R）；§13.5 的 grep 法确认
2. **`priority` 写成了正数**（§9.2.1）——最容易被忽略的一条。
   决定性信号：在 `inject` 工厂里放一个 `console.info`，
   **回调不触发**就说明占位不是我们（注册本身是成功的）
3. **父组件的守卫**（§9.4.1）——`variant` / `sessionId` / `input` 之类
4. 真到这一步再怀疑组件自身（宽度 0、被 `overflow` 裁掉等）

**探针放 `inject` 工厂里比放组件里更有信息量**：`register()` 返回 disposer 只说明
"注册被接受"，而 `inject` 工厂只在**框架真的渲染这个槽位**时才调用。
两者分开看，就能把"没注册上"和"注册了但没被选中"区分开。

### 13.7 读框架代码时别跳过条件行

本次两次判断错误的共同形态：**读了函数体，跳过了决定它的那一行**。

- 看到 `{activity ? null : <ContextMeter />}` 就断定"那个位置有东西"，
  漏了 `ContextMeter` 内部的 `if (context === null) return null`
- 看到 `priority` 字段存在就按直觉用正值，漏了 `lowest renders` 那句提示

**做法**：结论要落到"哪一行决定了它"，而且要能把那行贴出来。
从结构相似推断（"X 和 Y 结构一样，所以行为一样"）在这套框架里不可靠——
`single`/`list` 的 priority 语义就是相反的。

### 13.8 浏览器半边不能有 class 私有字段（`#x`）

**症状**：`pnpm run build:bundle` 看起来像卡住（几分钟不返回），产物 `lib/client.js`
消失，DSH 启动直接失败：

```
dsh: startup failed: 1 required plugin did not activate
  client-modules: 1 client package failed to compose:
    client bundles not found; run `pnpm run build` before launch
      path: packages/aishell-credentials/lib/client.js
```

**根因**：tsdown 用 oxc 编译，**oxc 处理 class 私有字段时会 panic**：

```
thread 'tokio-runtime-worker' panicked at
  oxc_transformer-0.67.0/src/es2022/class_properties/class_details.rs:138:9:
  internal error: entered unreachable code
```

Rust 侧 panic 后进程不退出 → 表现为"卡住"；而 tsdown 构建前会 `Cleaning N files`，
清理与写入之间被拉长，`lib/` 就处于**只剩宿主半边**的残缺状态。

**注意**：ESM（`lib/index.js`）和 CJS（`lib/client.js`）是两条独立管线，
**ESM 会成功、CJS 会崩**——所以 `lib/index.js` 是新的、`lib/client.js` 是旧的或不存在。
只看"构建有没有报错"会漏掉，因为输出里 `[ESM] Build complete` 照常打印。

**做法**：浏览器半边（`src/client/`）一律用**工厂闭包**，不用 class。
本仓库既有风格本来就是这样（`createCredentialPrompter`、`createPermissionRoutes`、
`createCredentialFormVisibility`），照抄即可：

```ts
export interface Thing { readonly doIt: () => void }
export function createThing(dep: Dep): Thing {
  let state: X | undefined          // 代替 #state
  return { doIt: () => { /* 闭包捕获 */ } }
}
```

需要运行时判别时用**标签 + 类型守卫**，不要 `instanceof`：

```ts
export function isCredentialForm(v: unknown): v is CredentialFormInteraction {
  return (v as { kind?: unknown } | null | undefined)?.kind === 'aishell-credential-form'
}
```

**排查手法**：构建后**一定检查 `lib/client.js` 是否存在且是新的**，不能只看退出码：

```sh
ls -l packages/<pkg>/lib/client.js     # 存在？mtime 是刚才？
```

构建耗时异常（>30s，正常约 1s）就是 panic 的信号，立刻停掉，别等。

---

## 14. 安全：密钥处理

### 14.1 原则

1. **密钥不进 settings 文档**（§1.5）
2. **校验通过才入库**——错误凭据不得落入任何持久层
3. **响应体永不带密钥**——状态端点只返回"是否已配置 + 账号名"
4. **密钥不进日志、不进对话上下文**

### 14.2 写测试来钉住这些性质

这些是**行为契约**，要断言在 `Response` 上：

```ts
it('stores nothing when verification rejects', async () => {
  const response = await routes.save(saveRequest(GOOD))
  expect(response.status).toBe(422)
  expect(store.get('HW_ACCESS_KEY')).toBeUndefined()   // ← 关键断言
})

it('never returns a secret in the status view', async () => {
  await routes.save(saveRequest({ ...GOOD, securityToken: 'sts-token' }))
  const text = await (await routes.get()).text()
  expect(text).not.toContain(GOOD.accessKeyId)          // ← 断言字节
  expect(text).not.toContain('sts-token')
})
```

把路由处理逻辑抽成**依赖注入的工厂函数**（`createCredentialRoutes(deps)`），
就能用真实 `Request`/`Response` 直接测，不必启动整个宿主。

### 14.3 keyring 的真实边界（如实说清）

本机用的 OS keyring 后端经 D-Bus secret service，条目在 `service=aishell-dsh` 下，
**不在任何配置文件里**。可用 `secret-tool` 查询：

```sh
secret-tool search --all service aishell-dsh        # ⚠️ 会打印 secret 值！
secret-tool search --all service aishell-dsh 2>&1 | grep '^attribute.username'   # 只看条目名
secret-tool clear service aishell-dsh username TEST  # 删除
```

**边界要说清**：这对"LLM 主动去翻凭据"是**有效隔离**（密钥不进上下文、不进配置文件、
状态端点无字段可承载），但**不是**针对本机同用户进程的**加密边界**——
同一用户会话下 `secret-tool` 可读。

**注意**：跑 `secret-tool search` 会把 secret 打到终端，被日志/工具输出捕获。
只查条目名时务必过滤。

### 14.4 凭据存储后端链

`createCredentialsStore()` 按优先级探测，返回第一个可用的：

```
KeyringBackend（OS keyring，跨进程持久）
  → FingerprintBackend（机器指纹加密文件，同机持久）
    → MemoryBackend（进程内存，易失）
```

API 是**同步**的：`get` / `set` / `delete` / `has`。默认 service 名 `'aishell-dsh'`。

**写失败降级（FailoverStore）**：构造期探测只能发现"读不通"（`getPassword`
抛错），发现不了"读得通但写不进"。实测（隔离 D-Bus 会话）：

| secret service 状态 | 读探测 | 写入 |
|---|---|---|
| **无会话总线**（`DBUS_SESSION_BUS_ADDRESS` 与 `XDG_RUNTIME_DIR` 均未设） | **构造期即抛**（约 0.2ms）→ 工厂退到 FingerprintBackend，不会构造出 KeyringBackend | —（到不了写入这一档） |
| 有服务但无该条目 | null，约 15ms | 正常写入 |
| default 别名指向**锁定**集合（真实桌面） | null | **弹系统解锁框，阻塞至用户响应**；取消后抛 `unlock prompt was dismissed` |

（第一行是 `secret-service` 被强制之后的行为，见 `keyring.ts`；强制之前它会被
原生库静默接住并落到 kernel keyring，那一档在 headless 下会给出一个重启即失的
"成功"，是本仓修掉的问题。）

所以 keyring 通过构造探测后会被包进 `FailoverStore`：首次 `set`/`delete`
失败（锁定钥匙环对**两者**都抛错，且保存路由先 delete 后 set）即**粘性**降级
到 FingerprintBackend，**该 store 实例**之后不再碰 keyring（不是整个进程——
一个 DSH 里有三个 store 实例：credentials / llm / ops-deploy 各一个）。
**不要**改成"构造时真写入探测"——锁定态会每次启动弹解锁框。

**为什么读不能简单地优先 keyring（踩过）**：锁定集合对**存在**的条目也返回
`null`，所以它的副本可能严重过期却看着像权威。等它解锁，这份旧值会盖过用户
期间保存的新值——**把用户已经轮换或已清除的凭据复活**，之后每次签名都用那把
作废的 AK。实测三条序列（`keyring.spec.ts` 已钉住）：锁定态 clear 后解锁 →
旧值回来；锁定态保存新值后解锁 → 读到旧值；`set` 降级写入后解锁 → 同样读旧值。

两个后端无法比新旧（谁都不记时间戳），所以规则是**fallback 对它有意见的账号
说了算**：

- fallback 里**有值** → 用它（它在那儿就说明发生过一次降级写入，按定义比
  keyring 的副本新）。不需要额外记账，值本身就把 primary 遮住了。
- fallback 里**有删除墓碑** → 视为已删除。降级态的 clear 没有值可以遮 primary，
  所以写一条显式墓碑；否则那份过期副本会读成"还在"。
- 两者都没有 → 交给 primary（正常健康路径）。

primary 写/删成功 → 同时清掉 fallback 的值**和**墓碑，权威交还 keyring。
**墓碑必须和值一起清**：只清值不清墓碑，会让一把好端端存在 keyring 里的凭据
读成"不存在"（这一条也钉了用例）。

**为什么墓碑必须落盘，不能放内存**：故障是"现在锁着"，而复活的读发生在
**下一个会话**、钥匙环已解锁之后——进程内的 `Set` 到那时已经没了。墓碑是
fallback 里 `\u0000aishell:tombstone:<account>` 一条，NUL 前缀不可能和真实账号名
冲突。代价：健康机器上 fallback 文件不存在，每次读两次亚毫秒 `existsSync`
未命中；唯一一次性开销是 fallback 改为**首次读**时构造（约 75-97ms，几乎全是
FingerprintBackend 的 scrypt 探测）。

**真实机器实测（本机：KDE + Wayland + ksecretd）**：`org.freedesktop.secrets`
由 **ksecretd**（`session-2.scope`）持有，`kwalletd6` 只做
`org.kde.kwalletd*` 后端，portal 是
`org.freedesktop.impl.portal.desktop.kwallet`；钱包文件在
`~/.local/share/kwalletd/{kdewallet.kwl,kdewallet.salt,kdewallet_attributes.json}`；
`pam_kwallet5.so` 已安装、`PAM_KWALLET5_LOGIN=/run/user/1000/kwallet5.socket`。
**`~/.local/share/keyrings/` 不存在**——GNOME/libsecret 那套路径和排查命令在
KDE 上全部不适用，别照抄。

排查 KDE 写入是否真的可用：`ls ~/.local/share/kwalletd/`；
`busctl --user list | grep -iE 'secret|kwallet'` 看谁持有
`org.freedesktop.secrets`；`grep -rn kwallet /etc/pam.d/` 看是否自动解锁。
**密钥环为什么会锁**（决定 failover 会不会被触发）：
(a) 进程不在桌面会话的 PAM 会话里——ssh、TTY 上 startx、systemd user service、
容器/WSL、**把服务装成开机自启服务**，都拿不到 PAM 建立的解锁连接；
(b) PAM 跑了但解锁失败——钱包密码 ≠ 登录密码时静默失败，首次访问弹密码框，
取消 → `unlock prompt was dismissed`；(c) `DBUS_SESSION_BUS_ADDRESS` **和**
`XDG_RUNTIME_DIR` 都没设 → 连不上会话总线。实测（2026-10-18）：只缺 `DBUS_SESSION_BUS_ADDRESS`
不影响——库会经 `XDG_RUNTIME_DIR` 自动发现总线；两个都缺才失败，
且因为 `secret-service` 是被**强制**的（见 `keyring.ts`），失败发生在
**构造期**并抛 `Platform failure: DBus error`，会让工厂退到 FingerprintBackend，
不是旧注释说的 "no result found"（那是读失败，属于另一档）。
**反复填写**不是这一档的症状：那是 fallback 也失败（`$DSH_HOME/credentials`
不可写）落到 MemoryBackend 才会发生；落到 FingerprintBackend 只需填一次。

真实机器排查命令：`ls ~/.local/share/keyrings/`；`default` 文件内容即别名
指向的集合名，指向的 `.keyring` 若是明文 ASCII（`keyring\n(name=...)`）即
损坏，libsecret 无法加载该集合，症状就是写入报 `no result found`。
修复：备份后把 `default` 别名文件改指有效集合（如 `default`），损坏文件
改名隔离（`.corrupt-<date>` 后缀），`pkill gnome-keyring-daemon` 让 D-Bus
重新激活以重载别名。注意重启后的 daemon 里集合是**锁定**态——无 PAM
自动解锁的 WSL/无头环境，弹框只在有 `DISPLAY` 的 daemon 下出现；
`gnome-keyring-daemon --daemonize --components=secrets --unlock` 从 stdin
读密码可无头解锁（密码正确时静默成功）。

---

## 15. 测试绝不能碰真实环境

**这一节是血写的。** 同一类事故在本仓库发生过**两次**，两次都是我（Claude）造成的，
两次都破坏了真实凭据，而且**都是静默的**——测试全绿，只有用户后来调不通才发现。

### 15.1 反面教材：`vi.mock` 拦不住 `createRequire`

`KeyringBackend` 这样加载原生绑定：

```ts
// packages/credentials-store/src/backends/keyring.ts:21
const require = createRequire(import.meta.url)
function loadKeyring(): KeyringModule {
  if (keyringModule === undefined) keyringModule = require('@napi-rs/keyring') as KeyringModule
  return keyringModule
}
```

`vi.mock('@napi-rs/keyring')` **对它完全无效**——mock 被静默忽略，真实模块照用。
于是测试里的 fixture 被写进了**开发者的真实 keyring**：

```ts
// 曾经的 packages/aishell-llm/tests/gateway.spec.ts —— 错误写法
vi.mock('@napi-rs/keyring', () => ({ Entry: MockEntry }))   // ← 无效！被忽略
const keyring = createCredentialsStore({ service: 'aishell-dsh' })
keyring.set('HW_ACCESS_KEY', 'test-ak')                      // ← 写进了真实 keyring
keyring.set('HW_SECRET_KEY', 'test-sk')
keyring.set('HW_SECURITY_TOKEN', 'test-sts-token')
```

**后果**（真实发生）：

- 真实 AK/SK 被覆盖成 `test-ak` / `test-sk`
- 凭空多出一个 `HW_SECURITY_TOKEN`（用户原本没有）
- 网关报 `403 {"code":"auth","message":"AK not in whitelist"}`——因为 `test-ak` 才 7 字符，
  真实 AK 是 20 位
- **UI 依然全绿**，因为状态端点只看"是否已配置 + 账号名"，不回读凭据本身

**为什么难查**：症状（网关 403）和病因（几小时前跑的单元测试）之间毫无关联。

### 15.2 正确写法：用包自己的测试钩子

`credentials-store` 专门为此提供了接缝：

```ts
// packages/credentials-store/src/backends/keyring.ts:31
/** @internal Test hook: inject a mock keyring module (vi.mock cannot intercept createRequire). */
export function __setKeyringModule(mock: KeyringModule | undefined): void {
  keyringModule = mock
}
```

```ts
// ✅ packages/aishell-llm/tests/gateway.spec.ts —— 正确写法
import { createCredentialsStore, __setKeyringModule } from '@huaweidevtools/aishell-dsh-credentials-store'

class MockEntry {
  constructor(private readonly service: string, private readonly account: string) {}
  private key(): string { return `${this.service}:${this.account}` }
  setPassword(v: string): void { /* 记到内存 Map */ }
  getPassword(): string | null { /* 从内存 Map 读 */ }
  deletePassword(): void { /* 从内存 Map 删 */ }
}

// 必须在任何 KeyringBackend 被构造之前注入
__setKeyringModule({ Entry: MockEntry })
```

**注意 `__setKeyringModule` 是模块级状态**：一旦设置，同一进程内所有
`createCredentialsStore()` 都走这个 mock。测试文件之间由 vitest 的进程隔离兜底。

**另一条更干净的路**：不要去 mock 存储层，而是**注入 store**。
`aishell-credentials` 的 `createCredentialRoutes(deps)` 就是为这个设计的——
直接用 `MemoryBackend`，一行 mock 都不需要：

```ts
import { MemoryBackend } from '@huaweidevtools/aishell-dsh-credentials-store'
const routes = createCredentialRoutes({ store: new MemoryBackend(), verify, ... })
```

`MemoryBackend` 是**纯进程内 `Map`**（`backends/memory.ts`），不碰任何外部状态。
**凡是能依赖注入的，就不要 mock。**

### 15.3 规律：什么时候 `vi.mock` 会静默失效

`vi.mock` 拦截的是 **ESM/CJS 的模块解析**。以下情况它拦不住：

| 情况 | 例子 |
|---|---|
| `createRequire(...)` 懒加载 | `KeyringBackend` 加载 `@napi-rs/keyring` |
| 原生插件 / `.node` 绑定 | napi-rs、node-gyp 产物 |
| `require()` 动态路径 | `require(someVar)` |
| 模块级 `const x = require(...)` | 在测试文件被求值**之前**就已固定 |

**判别方法**：看目标模块是不是通过 `require` 拿的。若是，`vi.mock` 基本无效。

### 15.4 自动防护：`vitest.setup.ts`

**不要再依赖自觉。** 根目录的 `vitest.setup.ts` 已在每个测试进程启动时把真实环境封死
（`vitest.config.ts` 的 `setupFiles` 加载它）：

| 防护 | 做法 |
|---|---|
| **密封 OS keyring** | `__setKeyringModule` 装一个构造函数即抛错的桩。任何 keyring 访问都会失败，并给出修复指引 |
| **重定向 home 派生路径** | `DSH_HOME` 与 `HOME` 都指向 `mkdtempSync(tmpdir()/aishell-test-home-*)`，使 `FingerprintBackend` 落到一次性目录，而不是 `~/.dsh` |
| **功能自检** | 启动时用 `createCredentialsStore()` 探一次：若返回 `KeyringBackend`，说明密封失效，**直接抛错终止**，绝不带着假安全感继续跑 |

自检是**功能性**的而非检查标志位——这正是它的价值：密封若悄悄失效，测试会当场失败，
而不是恢复成"看起来通过、实际在写真实环境"。

**验证过的实际效果**：

```
createCredentialsStore()  →  FingerprintBackend   （keyring 被密封，自动回落）
DSH_HOME                  →  /tmp/aishell-test-home-7RcTIn
直接 new KeyringBackend() →  抛错："Refusing to touch the real OS keyring from a test …"
```

**逃生舱**：测试确实要碰真实存储时，显式开启（会打印醒目警告）：

```sh
AISHELL_TEST_ALLOW_REAL_MACHINE_STATE=1 npx vitest run
```

优先用桩；只在"被测对象就是真实存储"时才用它。

### 15.5 仍然应该手动验证：哨兵法

自动防护挡住了已知路径，但**新代码可能引入新的泄漏路径**（新的配置文件、新的外部服务）。
改动测试基础设施之后，仍建议用哨兵法确认：

```sh
# 1. 放哨兵进真实 keyring
printf '%s' 'SENTINEL' | secret-tool store --label='sentinel' \
  service aishell-dsh username HW_ACCESS_KEY

# 2. 跑测试
npx vitest run

# 3. 检查哨兵
secret-tool lookup service aishell-dsh username HW_ACCESS_KEY
#    SENTINEL → ✓ 没碰真实 keyring
#    别的值   → ✗ 有泄漏路径，必须修
```

**这一步不能省。** 我第一次"修复"时省略了它，结果没生效——直到又写坏一次才发现。

### 15.6 写测试前先问三个问题

1. **这个测试会不会读/写机器上的真实状态？**（keyring、`~/.dsh`、环境变量、网络）
2. **我用的是 mock 还是依赖注入？** 优先依赖注入。
3. **如果我搞错了，会静默毁掉什么？** 若答案是"用户的凭据/配置"，改完必须用哨兵法验证。

### 15.7 跨进程状态：测试写不到，但真机会

测试里的 `MemoryBackend` 是进程内的，真机是 D-Bus。两者行为**不同**，
所以下面这条也要记住（本次事故的另一半原因）：

- `secret-tool search` **会把 secret 明文打到终端**——查询时务必过滤
  ```sh
  secret-tool search --all service aishell-dsh 2>&1 | grep '^attribute.username'   # 只看条目名
  ```
- 诊断时若要把值取出来比对，**用比对而不是打印**：
  ```sh
  AK=$(secret-tool lookup service aishell-dsh username HW_ACCESS_KEY)
  [ "$AK" = "$EXPECTED" ] && echo "OK" || echo "MISMATCH"
  ```

---

## 16. 速查表

### 16.1 我要做 X，该用什么

| 需求 | 做法 |
|---|---|
| 加一个设置页 | `ctx.slots.register({name:'settings.section',...})` + `ctx.configForms.get(ns)` 读写 |
| 加一个状态/操作端点 | `ctx.connection.fetch.register`（§4.1） |
| 在输入框下方加东西 | `conversation.composer.dock`（**仅 session**） |
| 首页也显示 | `conversation.hero.*`（root scope）—— 但**全是 `single`**，见 §9.4.1 |
| 抢过官方/默认的同名槽位 | `priority: -1`（**越低越优先**，默认 0）—— §9.2.1 |
| 在同一行里换视觉位置 | 组件自己的 `order`（**不要** `marginLeft:'auto'`）—— §9.2.2 |
| 加双语文本 | `ctx.locale.register` + `LocaleNamespaceMap` 合并 |
| 存密钥 | 自己的 keyring + fetch 路由（**不要**走 settings） |
| 读宿主配置变化 | `ctx.on('loader/volatile-update', ...)` —— **只读，别回写** |
| 配置变化后要改配置 | 挂 `settings/document-updated`（事务后） |
| 给组件传业务对象 | `inject: () => ({ hooks: {...}, ... })` |
| 加宿主依赖 | `export const inject = ['serviceName']` |
| 加客户端包依赖 | package.json `dsh.client.inject`（**包名**） |
| 打开设置面板 | 点 `[data-slot="sidebar.settings"] button[aria-haspopup="dialog"]`（无公开 API） |
| 可点击元素 | 用真 `<button>`，别用 `<span role="button">`——原生自带键盘与焦点语义 |
| **测试里要 keyring** | `__setKeyringModule({ Entry: MockEntry })`（**不是** `vi.mock`）—— §15 |
| **测试里要凭据存储** | 直接注入 `new MemoryBackend()` —— §15.2 |

### 16.2 错误信息 → 原因

| 错误 | 原因 | 解法 |
|---|---|---|
| `HMR transactions cannot be nested` | 在 `loader/volatile-update` 里回写 settings | 换通道；或挂 `settings/document-updated` |
| `exact Fetch route "..." is already registered` | 同一 path 注册了两次 | 合并 methods 到一条注册 |
| `single slot "..." already has a registration` | 同 priority 已有 `single` 占位 | 换一个 priority（**负值才抢得过**）—— §9.2.1 |
| `Config field "..." is not volatile` | 写非 volatile 字段 | schema 加 `.volatile()` |
| `No configurable plugin entry "..."` | ns 不对 | ns = Loader 行的 id |
| `Configuration for "..." is overridden by a home patch` | 被更高优先级层覆盖 | 改 profile patch，别改别的层 |
| `Property 'x' does not exist on type 'Context'` | 缺 type-only import | §11 的表 |
| `1 entry did not activate` | `ctx.effect` 内抛错 | 看紧随其后的堆栈 |
| 网关 `403 AK not in whitelist` | **凭据被测试写坏了**，或凭据本身错 | 查 keyring 实际值 —— §15.1 |
| 组件不渲染、且**无任何报错** | 多半是 `priority` 正值或 bundle 未刷新 | §13.6 的四步 |
| `client bundles not found; run pnpm run build` + `lib/client.js` 不存在 | 浏览器半边有 class 私有字段，oxc panic；**CJS 崩、ESM 成功** | §13.8 |
| 构建耗时异常（>30s，正常约 1s） | 同上，Rust panic 后进程不退出，表现为卡住 | 立刻停掉，§13.8 |

### 16.3 别做的事

- ❌ 在 `loader/volatile-update` 里 `settings.mutate`
- ❌ 同一路径注册两条 fetch 路由
- ❌ 用绝对路径 `/api/...` 调 fetch 路由（用 `api/...`）
- ❌ 试图给第三方插件注册 Typert Remote
- ❌ 把密钥写进 settings 文档
- ❌ 用 `console.log` 代替 `ctx.logger`
- ❌ 在 `ctx.effect` 外做注册（会泄漏）
- ❌ 靠未认证的 401 判断路由是否存在
- ❌ 把会话 token / keyring secret 打进工具输出
- ❌ **用 `vi.mock` 去 mock `createRequire` 加载的模块**（静默失效，会写坏真实环境）—— §15
- ❌ **改完测试不验证就认为没事**（必须用哨兵法）—— §15.5
- ❌ **给 `single` 槽写正的 `priority`**（输给默认 0，且无报错）—— §9.2.1
- ❌ **用 `marginLeft:'auto'` 调兄弟元素位置**（会顶到容器最边缘）—— §9.2.2
- ❌ **从结构相似推断行为**（`single` 与 `list` 的 priority 语义相反）—— §13.7
- ❌ **改了行为不改注释**（本次 hero chip 注释说"无 logo"，代码已有 logo）
- ❌ **在 `src/client/` 里用 class 私有字段**（oxc panic → `lib/client.js` 不产出）—— §13.8
- ❌ **只看构建退出码/`Build complete`**（ESM 成功不代表 CJS 成功）—— §13.8

---

## 附：本仓库相关文件

| 路径 | 说明 |
|---|---|
| `packages/aishell-credentials/src/index.ts` | 宿主半：fetch 路由 + IAM 校验 + keyring 写入 |
| `packages/aishell-credentials/src/client/index.ts` | 客户端半：槽位注册 + 路由调用 |
| `packages/aishell-credentials/src/client/AishellAccountHint.tsx` | composer 行上的账号 + 模式 chip（会话存在时才渲染） |
| `packages/aishell-credentials/src/client/AishellHeroChip.tsx` | 空白会话 hero 行上的同款 chip（`hero.workspace`） |
| `packages/aishell-credentials/src/client/permission-mode.ts` | 模式读取/切换的共享 hook（两个 chip 共用） |
| `packages/aishell-credentials/src/client/huawei-mark.ts` | 共享：logo 路径、品牌红、`CHIP_CLASS` 与 hover 样式注入 |
| `packages/aishell-credentials/src/client/open-settings.ts` | 共享：打开设置面板（点 sidebar 触发器） |
| `packages/aishell-credentials/src/client/locales.ts` | 字典 + `LocaleNamespaceMap` 合并 |
| `packages/aishell-credentials/tests/routes.spec.ts` | 路由行为契约测试（含安全断言） |
| `packages/credentials-store/src/signer.ts` | SDK-HMAC-SHA256 签名 |
| `packages/aishell-base/aggregate.yml` | 聚合清单；`cordis.patch.yml` 由它生成 |
| `vitest.setup.ts` | 测试环境密封：封死真实 keyring + 重定向 home 路径 —— §15.4 |
| `docs/deepseek-harness-guide.zh.md` | 0.1.6-alpha.2 全景指南（配合阅读） |

### 本仓库约定

- 构建：`pnpm run build`（= `tsc -b` + 各包 `build:bundle` + `node scripts/aggregate.mjs`）
- 单包重建：`pnpm --filter <pkg> run build:bundle`
- 测试：`npx vitest run`（配置 `vitest.config.ts`，`include: packages/**/tests/*.spec.ts`）
- 类型：`npx tsc -b`
- Lint：`npx oxlint packages`
- `packages/aishell-base/cordis.patch.yml` 是**生成物**，改 `aggregate.yml` 后重新聚合
