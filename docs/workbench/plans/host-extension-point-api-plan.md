# 宿主级扩展点 API 与 JS Extension Points 方案

> **状态**：核心 API 与 `js-extension-points` 已实现；本文保留为设计与验收基线。
> **日期**：2026-12-04
> **目标插件**：`extensions/js-extension-points`，Manifest ID 固定为 `js-extension-points`。
> **关联文档**：[Extension 架构](../../architecture/extensions/README.md)、[Client Renderer Host](../../architecture/extensions/client-renderer-host.md)、[Loom Script Runtime](../../architecture/extensions/loom-script-runtime.md)、[Agent Tool System](../../architecture/application/agent/tool-system.md)、[Extension Data 与 Portable Payload](../../architecture/application/extension/data-and-portable-payload.md)、[ADR-006](../../workbench/adr/ADR-006-extension-package-module-instance-model.md)。

> **2026-12-04 决策更新**：
> - 动态 Handler 与动态 Hook Contract 均采用 Package/Module 级高信任授权；
> - 用户显式启用后自动 Hook 可自动运行，Agent Tool/手动执行仍逐次审批；
> - observe / transform / guard / action 四种模式均已实现；Host 内置生命周期 Hook 仍以 observe 为主；
> - Client observe 采用 detached 调度，宿主等待预算固定为 0；Handler 超时只用于内部诊断/清理；
> - 跨 runtime Hook Gateway 在 P5 之后另议；
> - 用户脚本按脚本 Record 分别授予 Record/Config/State/History 能力，并允许动态定义 Hook Contract；
> - Server Extension API 新增受控 `history.read`，Server 用户脚本可读取 History；
> - Hook payload/result 强制使用现有 Tool JSON Schema 子集；
> - `client-worker` 纳入首批 Handler runtime。
>
> **类型细化**：[宿主级扩展点 API 类型设计 v0.1](./host-extension-point-api-types.md)。

## 1. 需求确认

用户已确认的目标：

1. 宿主能在内部生命周期的各个阶段插入 JavaScript；
2. 允许 DOM/UI 渲染，因此扩展点不能只有 Server 端；
3. 其他扩展可以定义和使用扩展点，不是某个插件私有的回调表；
4. 用户可在应用内编辑脚本，源码保存到 Extension Record；
5. 支持 observe、transform、guard、action 等语义，但暂不规定优先级；
6. 代码必须由用户显式确认后执行，优先通过 Agent Tool + 审批实现；
7. 插件 Manifest ID 直接使用 `js-extension-points`。
8. 用户脚本需要能够在应用内动态定义 Hook Contract，并供其他扩展发现和使用。
9. Server 用户脚本需要能够读取 History。

本文所称“宿主级扩展点”，不是插件在自己的模块里维护一张回调表，而是由 Host 统一注册、授权、发现、调度和清理的通用 Hook 系统。插件只是第一个大型消费者和用户脚本宿主。

## 2. 非目标与硬边界

### 2.1 不是安全沙箱

- Server Module 仍与 Node 服务同进程运行；
- Client Module 仍是同源 JavaScript，可接触 DOM、`fetch`、浏览器存储等；
- Client Sandbox iframe 只适合受限 Renderer，不是通用后台执行器；
- Hook capability 是治理、授权和审计边界，不是恶意代码隔离边界。

因此本方案不承诺“任意第三方脚本安全运行”。可执行脚本按可信本地扩展处理，但必须有显式启用、来源展示、运行记录和可停用入口。

### 2.2 不是任意函数 Monkey Patch

不通过修改全局对象、导入宿主内部模块、覆盖 Kernel/Store 方法或劫持 Node API 实现扩展点。所有宿主 Hook 必须在明确代码位置调用统一 dispatcher。

“任意内部生命周期都能插入 JS”的准确含义是：

- 宿主为自己的领域生命周期提供统一 Hook 基础设施；
- Hook 调用点由宿主显式接入；
- 扩展可以定义自己的命名空间 Hook，并在自己的代码中调用；
- 新增一个宿主 Hook 点意味着新增一个版本化合同和一个调用点，而不是让脚本自动拦截所有内部函数。

不承诺给每一个私有 helper、SQL 语句、React 渲染函数或闭包内部步骤增加 Hook。可扩展边界应是领域生命周期、交互生命周期和插件互操作边界。

### 2.3 不替代现有扩展能力

现有 `ctx.prompt.registerProcessor`、`ctx.narrative.registerPostprocessor`、`ctx.state.registerContentHandler`、Client Renderer、Command、Composer Transform 等继续有效。通用 Hook 是一种补充：

- 已有专门 API 能表达的，优先沿用专门 API；
- 通用 Hook 用于跨扩展互操作、需要统一顺序/错误/审批/观测的边界；
- 不为同一能力制造两套语义不清的入口。

### 2.4 V1 暂不做透明跨 runtime 调用

Server Hook 和 Client Hook 分别运行在各自 runtime：

- Client UI 同步生命周期不能被远端 Server Hook 阻塞；
- Server 生命周期也不能等待浏览器一定存在；
- Hook 的 payload/result 始终是 JSON，不传 live DOM、Store 或函数对象。

后续若需要 Server → Client 或 Client → Server 的显式请求/响应，应单独设计 Host Hook Gateway；不能把两套 registry 伪装成一个同步调用。

## 3. 当前实现提供的起点与缺口

| 需求 | 当前项目能力 | 缺口 |
| --- | --- | --- |
| 执行 JS | Loom Script Server/Client/Worker 已有运行时；Server Script 使用 data URL ESM 动态导入 | 通用 Hook API、动态 Handler 声明和用户脚本宿主未接通 |
| 扩展点注册 | Server/Client Module 只能使用宿主固定的 capability 和 contribution 类型 | 没有通用 Hook contract/registry/dispatcher |
| 跨扩展调用 | Server 端已有 public Event Bus 和扩展 RPC；Client 端 RPC 只能调用自己 Package namespace | 无 Client Hook 跨包注册/调用；Server 扩展 RPC 调用者身份不完整 |
| 生命周期接入 | Server/Client Extension 有 activate/dispose；数据、Prompt、Narrative、Agent 等有部分专用 hook | 没有统一调用点、排序、超时、失败策略和发现面 |
| 生命周期清理 | Extension Instance Scope 已能按注册反序释放 | Hook Handler 需纳入同一 Scope，禁止晚到回调 |
| 用户脚本存储 | Extension Record 已支持 JSON data、version、scope 与 owner | 需要脚本 schema、源码大小预算与编辑 API |
| UI 编辑 | Client Renderer/Command 与现有工作台可以承载编辑器 | 需要专用面板、保存/启用/运行/审批流程 |
| Agent Tool 审批 | Tool Registry 已支持 `approve` handler | Extension Tool Handler API 尚未暴露 `approve`；Agent Run/UI 也缺少通用工具审批事件 |
| 发现与审计 | `system.introspect`、扩展日志、Diagnostics 已存在 | 缺少 Hook contracts/handlers/invocations 的结构化发现 |

结论：

- 只在 `extensions/js-extension-points/` 写插件无法满足“宿主每个生命周期”；
- 必须先在 `@loom-studio/extension-sdk`、Kernel Extension Host、Studio Server、Studio Client 增加通用 Hook 能力；
- `js-extension-points` 作为首个消费方，用来验证 API 是否适合用户脚本、编辑器和 Agent Tool。

## 4. 术语与身份

- **Hook Contract / Hook Point**：一个版本化扩展点定义，包含 ID、runtime、mode、payload/result 约束、错误策略、超时、可见性；
- **Hook Handler**：某个 Extension Module/Instance 对 Hook Point 的具体实现；
- **Hook Invocation**：一次实际调用，具有 invocation ID、caller、signal、payload 与结果状态；
- **Hook Registry**：按 runtime 保存 contracts 与 active handlers 的宿主服务；
- **Hook Dispatcher**：负责匹配、授权、排序、执行、超时、取消、结果校验与日志的调度器；
- **Host Hook**：宿主内置、只有宿主可触发的 `loom.*` Hook；
- **Extension Hook**：扩展定义的 `<packageId>.*` Hook，可仅本包使用，也可显式公开给其他扩展。

所有 Hook Handler 的身份至少包含：

```text
hookId + hookVersion
packageId + moduleId + instanceId
handlerKey
runtime
installation target
```

`handlerKey` 是 Module 内的稳定注册 key。动态用户脚本场景可以用脚本 Record ID + 脚本版本组成 key，便于日志、发现和替换。

## 5. Hook ID、版本与命名空间

### 5.1 命名规则

- Host Hook 固定以 `loom.` 开头，例如 `loom.prompt.beforeBuild`；
- Extension Hook 必须以 `${packageId}.` 开头，例如 `js-extension-points.script.beforeRun`；
- Extension 不能定义、覆盖或伪装 `loom.*` Hook；
- Hook ID 沿用项目事件名的约束风格：

```text
^[a-z][a-z0-9]*(?:[.-][A-Za-z0-9]+)+$
```

最终实现时应复用或抽取共享 name validator，不在多端复制正则。

### 5.2 版本

- `version` 为正整数；
- Handler 必须声明目标 Hook version；
- version 不匹配时不得执行，产生 Diagnostic；
- 破坏 payload/result 语义、mode、错误策略或调用时序的变化必须递增 version；
- 同一 Hook ID 在一个 runtime registry 中不能同时存在两个不同语义的同版本定义；
- 发现面同时展示 stable / experimental / deprecated 状态。

## 6. Hook 模式

> **实现状态**：四种模式均已接入 Manifest、Server/Client/Worker Runtime Dispatcher 与 `js-extension-points` 用户脚本。Host 内置生命周期 Hook 目前仍以 observe 为主；Extension Hook 可按模式声明 transform/guard/action。

### 6.1 `observe`

只观察，不允许改变主流程。

- 可以有多个 Handler；
- 默认按确定顺序启动，可由 Hook Point 选择并行或串行；
- Handler 返回结果忽略；
- 单个 Handler 失败不影响主流程，但必须写 Diagnostic/日志；
- 适合 after-commit、生命周期通知、审计和统计。

### 6.2 `transform`

将数据依次交给 Handler 转换。

- 多个 Handler 串行执行；
- 每个 Handler 接收上一个 Handler 的输出；
- 输出必须是符合 Hook Contract 的 JSON 值；
- 所有输出都要重新做宿主领域校验；
- 不得绕过 CAS、Schema、权限或审批；
- 默认错误策略由 Hook Point 声明：`fail-open` 保留原值，`fail-closed` 中止本次领域操作；
- 不允许 Handler 在数据库事务内部执行。

### 6.3 `guard`

Handler 只做允许/拒绝决策，不直接修改 payload。

```ts
type ExtensionHookGuardResult = {
  decision: 'allow' | 'deny'
  reason?: string
}
```

- 可多个 Handler；
- 默认任一个 `deny` 即拒绝；
- 高风险 Hook 默认 `fail-closed`；
- 拒绝原因需要作为可解释结果返回调用方或写入诊断；
- Guard 不替代 Tool Approval、VFS Approval 或领域权限。

### 6.4 `action`

请求/响应型扩展服务。

- 同一 Hook Point 在同一 runtime/target 下默认最多一个 active handler；
- 第二个 Handler 注册应被拒绝，而不是随机选择赢家；
- Handler 返回 JSON 结果；
- 超时、异常、无 Handler 都返回明确状态；
- 适合插件对其他插件提供“执行一个操作”的服务，例如 `js-extension-points.script.invoke`。

如果后续确实需要多个 Handler 竞争同一个 action，应新增明确的 selection 策略；V1 不引入隐式优先级选主。

## 7. Contract 与 SDK API

### 7.1 Hook Contract 类型草案

```ts
export type ExtensionHookRuntime = 'server' | 'client' | 'client-worker'
export type ExtensionHookMode = 'observe' | 'transform' | 'guard' | 'action'
export type ExtensionHookStability = 'experimental' | 'stable' | 'deprecated'
export type ExtensionHookErrorPolicy = 'fail-open' | 'fail-closed'

export type ExtensionHookDefinition = {
  id: string
  version: number
  runtime: ExtensionHookRuntime
  mode: ExtensionHookMode
  title: string
  description?: string
  stability: ExtensionHookStability
  /** public 允许其他包注册；protected 需要额外 capability。 */
  visibility: 'public' | 'protected'
  /** Host Hook 由宿主调用；Extension Hook 可声明谁能 invoke。 */
  invocableBy: 'host-only' | 'owner' | 'public'
  errorPolicy: ExtensionHookErrorPolicy
  defaultTimeoutMs: number
  maxPayloadBytes: number
  maxResultBytes: number
  inputSchema?: JsonObject
  resultSchema?: JsonObject
  maxHandlers?: number
  /** observe 专用：串行或并行。 */
  observationMode?: 'sequential' | 'parallel'
}
```

实现前需确认项目现有 JSON Schema 子集能否复用为公共 Hook schema validator。若不能，V1 先要求 Contract 提供运行期 `validateInput/validateResult` 的宿主实现，而不是只依赖 TypeScript。

### 7.2 Handler Context

```ts
export type ExtensionHookHandlerContext = {
  hookId: string
  hookVersion: number
  invocationId: string
  runtime: ExtensionHookRuntime
  mode: ExtensionHookMode
  caller: {
    kind: 'host' | 'extension' | 'agent'
    packageId?: string
    moduleId?: string
    instanceId?: string
  }
  handler: {
    packageId: string
    moduleId: string
    instanceId: string
    handlerKey: string
    target?: ExtensionInstallationTarget
  }
  signal: AbortSignal
  logger: ExtensionLogWriter
  diagnostics: {
    report(input: Omit<DiagnosticInput, 'packageId' | 'moduleId' | 'extensionId' | 'source'>): void
  }
}
```

Handler 的闭包可以引用自己 `activate(ctx)` 内获得的合法 capability。Host 不向 Handler 额外注入完整 Kernel/Store/Application Context。

### 7.3 Server SDK

```ts
ctx.hooks = {
  define(definition: ExtensionHookDefinition): ExtensionRegistrationHandle
  register(input: {
    hookId: string
    version: number
    key: string
    handler: ExtensionHookHandler
    suggestedOrder?: number
  }): ExtensionRegistrationHandle
  invoke<TResult = JsonValue>(input: {
    hookId: string
    version: number
    payload: JsonValue
    timeoutMs?: number
  }): Promise<ExtensionHookInvocationResult<TResult>>
  list(input?: {
    runtime?: ExtensionHookRuntime
    hookId?: string
  }): Promise<ExtensionHookDescriptor[]>
}
```

Client Context 提供同形 `ctx.hooks`，但 Client 调度器只处理 Client Hook。`invoke()` 在 V1 只对同 runtime、且 Contract 允许当前调用者调用时可用。

### 7.4 Handler 签名

```ts
export type ExtensionHookHandler = (
  payload: JsonValue,
  context: ExtensionHookHandlerContext,
) => JsonValue | void | Promise<JsonValue | void>

export type ExtensionHookGuardHandler = (
  payload: JsonValue,
  context: ExtensionHookHandlerContext,
) => ExtensionHookGuardResult | Promise<ExtensionHookGuardResult>

export type ExtensionHookInvocationResult<T = JsonValue> =
  | { status: 'completed'; value?: T; invocationId: string; durationMs: number }
  | { status: 'skipped'; invocationId: string; reason?: string }
  | { status: 'denied'; invocationId: string; reason?: string }
  | { status: 'failed'; invocationId: string; error: { code: string; message: string } }
  | { status: 'timed_out'; invocationId: string; timeoutMs: number }
  | { status: 'no_handler'; invocationId: string }
```

具体的 handler 返回类型在实现时可按 mode 分发，避免要求 observe Handler 返回无用值。

## 8. Manifest 声明

Manifest v2 保持向后兼容。新增可选贡献与 capability。

### 8.1 静态 Handler

```json
{
  "id": "example.consumer",
  "modules": [
    {
      "id": "server",
      "runtime": "server",
      "entry": "./dist/server.js",
      "capabilities": {
        "hooks.handle": ["loom.prompt.*", "loom.narrative.*"]
      },
      "contributes": {
        "hookHandlers": [
          {
            "hookId": "loom.prompt.beforeBuild",
            "version": 1,
            "key": "example.consumer.prompt"
          }
        ]
      }
    }
  ]
}
```

规则：

- 静态 Handler 必须同时出现在 `contributes.hookHandlers` 和 capability grant 中；
- production 模式下运行时注册未声明 Handler 应拒绝；
- development 模式可产生 warning，但不得绕过 capability grant；
- `key` 在 Module 内唯一；
- order 使用整数 `suggestedOrder`，稳定排序最后按 identity 比较。

### 8.2 动态 Handler

`js-extension-points` 的 Hook 来自用户脚本，源码保存后才知道具体 hook ID，不能在 Manifest 中穷举。为此需要显式的动态 Handler 声明：

```json
{
  "capabilities": {
    "hooks.handle": ["loom.*"],
    "hooks.define": ["js-extension-points.user.*"],
    "hooks.invoke": ["js-extension-points.*"]
  },
  "contributes": {
    "dynamicHookHandlers": [
      {
        "selector": "loom.*",
        "reason": "用户启用脚本后动态注册宿主生命周期 Hook"
      }
    ]
  }
}
```

规则：

- 动态注册只能匹配 Manifest 声明的 selector 与用户 grant 的交集；
- 每次动态注册仍然生成独立 Handler Record，记录 handlerKey、hookId、version 和脚本来源；
- 动态 Handler 不得绕过 mode、payload、result 和超时检查；
- 高信任 wildcard grant 必须在启用界面上明确提示，不能与其他普通设置混在一起；
- Host 更新新增 Hook 是否落入既有 wildcard grant，需要单独审计策略；V1 至少允许 UI 按“当前 Hook 目录”展示已覆盖的合同，并在 Hook 目录变化时产生一次授权复核提示。

### 8.3 Extension 自定义 Hook

```json
{
  "modules": [
    {
      "id": "server",
      "runtime": "server",
      "entry": "./dist/server.js",
      "capabilities": {
        "hooks.define": ["example.provider.*"],
        "hooks.invoke": ["example.provider.*"]
      },
      "contributes": {
        "hookPoints": [
          {
            "id": "example.provider.afterRender",
            "version": 1,
            "mode": "observe",
            "title": "渲染完成观察",
            "stability": "experimental",
            "visibility": "public",
            "invocableBy": "owner",
            "inputSchema": { "type": "object" },
            "observationMode": "sequential",
            "maxPayloadBytes": 262144
          }
        ]
      }
    }
  ]
}
```

- `contributes.hookPoints` 是静态声明，runtime `ctx.hooks.define()` 必须与声明对账；
- `loom.*` 永远只由宿主定义；
- 动态 Hook Contract 必须同时匹配 Manifest `dynamicHookPoints` selector、Module `hooks.define` grant 与 `js-extension-points` 脚本级 selector；
- 动态 Contract 的 source 需要携带 runtimeSource，并在脚本停用/reload 后随 Instance Scope 清理；
- 其他 Package 想注册 Handler，需要自己的 `hooks.handle` grant 与 Manifest Handler/动态 selector；Contract 未出现时 Handler 保持 dormant；
- 其他 Package 想主动 invoke，需要 `hooks.invoke` grant，且 Contract 的 `invocableBy` 不是 `owner`/`host-only`；
- V1 不允许 Extension invoke 任何 Host Hook。

## 9. 执行语义

### 9.1 顺序

- Handler 按 `suggestedOrder` 升序；
- 同 order 按稳定身份 `packageId/moduleId/key` 排序；
- 不允许运行时插入到已排序队列前方而不重新计算；
- 每次 invoke 使用当时的 active handler snapshot，避免遍历过程中修改集合；
- disable、reload、脚本版本替换后旧 handler 不再被调用。

### 9.2 超时与取消

- invocation 自带 `AbortSignal`；
- Handler 超时或宿主实例 dispose 时 abort；
- Handler 返回后必须再次检查 signal 和实例存活状态，晚到结果不得写入宿主；
- 同步无限循环无法被 `AbortSignal` 打断，这是同进程 JS 的现实限制；若未来需要强制终止，必须使用 Worker/子进程，不在本 API 中伪装支持；
- Client UI 生命周期 Hook 应使用较短预算；某些高频 Hook 可选择异步 observe，避免每次渲染等待扩展。

### 9.3 错误策略

- `observe`：错误隔离，继续主流程；
- `transform`：按 Contract `fail-open` / `fail-closed`；
- `guard`：默认 fail-closed；
- `action`：返回失败，不伪造成功；
- Handler 连续失败需要进入限流或临时隔离，避免每个生命周期都重复异常；
- 所有失败必须产生结构化 Diagnostic 和日志事件，不能静默 swallow。

### 9.4 JSON 与预算

- payload/result 必须为 JSON 兼容值；
- 默认 payload/result 上限可按 Hook 合同配置，建议普通 Hook 256 KiB，大文本 Hook 单独提高；
- 超限返回明确错误，不截断后继续执行；
- 不允许传 live objects、函数、Promise、DOM 节点、Store handle、数据库事务或二进制 Buffer；需要二进制的边界使用现有 Asset API。

### 9.5 事务规则

- 不在 SQLite 事务内部等待任意 JS Handler；
- `before*` transform/guard 在领域 mutation 组合完成后、正式事务开始前调用；
- `after*` observe 在事务提交后调用；
- 如果 Hook 结果需要写回，宿主必须重新执行领域校验、CAS、审批与事务；
- Hook 不拥有事务能力，也不能通过闭包延长事务对象生命周期。

### 9.6 递归与循环保护

- 每次 invocation 记录调用链；
- 同一个 Hook 在同一调用链中的重复深度有上限，建议初始值 8；
- 超过后返回明确错误；
- Extension Hook 的 `invoke` 不自动转发到其他 runtime；
- Handler 内调用 Hook 必须显式且受能力授权，不使用隐式 broadcast。

## 10. 宿主 Hook 调用点目录

下面是最初的接线目录建议，不代表所有点都在第一批实现。每个点实现前必须有独立 payload/result 合同和失败策略评审。

### 10.1 Server

| Hook ID | Mode | 说明 |
| --- | --- | --- |
| `loom.server.beforeStart` / `loom.server.started` | observe | Kernel/Studio Server 启动生命周期 |
| `loom.server.beforeStop` / `loom.server.stopped` | observe | 优雅停机生命周期 |
| `loom.extension.beforeActivate` / `afterActivate` | observe | Extension Module 激活前后 |
| `loom.extension.activationFailed` | observe | 激活失败 |
| `loom.extension.beforeDispose` / `afterDispose` | observe | Module 释放前后 |
| `loom.rpc.beforeDispatch` | guard | RPC dispatch 前允许/拒绝，不改写参数 |
| `loom.rpc.afterDispatch` | observe | RPC 成功完成后 |
| `loom.rpc.failed` | observe | RPC 失败 |
| `loom.document.beforeWrite` | guard | Document 写入前审核，不直接改内容 |
| `loom.document.afterWrite` | observe | Document 写入提交后 |
| `loom.data.beforeCommit` | guard | Data commit 前审核 |
| `loom.data.afterCommit` | observe | Data commit 后 |
| `loom.state.beforeWrite` | transform | State mutation 草稿转换，输出重新校验 |
| `loom.state.afterWrite` | observe | State 写入后 |
| `loom.prompt.beforeBuild` | transform | Prompt 构建输入/附加内容转换，需复用现有 Prompt 语义 |
| `loom.prompt.afterBuild` | observe | Prompt 构建结果观察 |
| `loom.ai.beforeRequest` | transform | Provider 请求前，仅允许经二次校验的字段 |
| `loom.ai.afterResponse` | observe | 完整响应或终态事件后 |
| `loom.ai.streamEvent` | observe | 可选高频 Hook，需降频/丢弃策略 |
| `loom.narrative.beforeCommit` | transform | 最终叙事正文提交前 |
| `loom.narrative.afterCommit` | observe | 叙事提交后 |
| `loom.agent.beforeRun` / `afterRun` | observe | Agent Run 生命周期 |
| `loom.agent.beforeStep` / `afterStep` | observe | Agent Step 生命周期 |
| `loom.agent.beforeTool` | guard | Tool 执行前，不替代 Tool Approval |
| `loom.agent.afterTool` | observe | Tool 完成后 |

`loom.rpc.beforeDispatch`、`loom.document.beforeWrite`、`loom.agent.beforeTool` 这类 Hook 可能与鉴权/审批边界重叠。模式本身已实现，但这些高风险 Host 调用点仍应先以 observe 收集证据，再逐个开放 guard/transform。

### 10.2 Client

| Hook ID | Mode | 说明 |
| --- | --- | --- |
| `loom.client.beforeMount` / `mounted` | observe | Studio Client 根生命周期 |
| `loom.client.beforeUnmount` | observe | 页面卸载 |
| `loom.client.scope.beforeChange` / `afterChange` | guard / observe | Workspace/Timeline/Session Scope 切换；guard 是否阻塞切换需单独评审 |
| `loom.renderer.beforeMount` / `afterMount` | observe / transform? | Renderer 实例挂载；当前 Host 只开放 observe |
| `loom.renderer.beforeUpdate` / `afterUpdate` | observe | Renderer 更新 |
| `loom.renderer.beforeDispose` | observe | Renderer 销毁 |
| `loom.command.beforeExecute` | guard | Client Command 执行前 |
| `loom.command.afterExecute` | observe | Command 完成 |
| `loom.command.failed` | observe | Command 失败 |
| `loom.composer.beforeSubmit` | transform | Composer 文本提交前；与现有 ComposerTransform 的职责需拆分 |
| `loom.composer.submitFailed` | observe | 提交失败 |
| `loom.notification.beforeShow` | guard | 站内通知显示前 |
| `loom.navigation.beforeChange` | guard | 页面导航前 |
| `loom.client.data.invalidated` | observe | 扩展数据事件/缓存失效后 |

Client observe 已确定为 detached：宿主不等待 Handler，`hostWaitBudgetMs = 0`；Handler 超时只用于内部诊断和清理，不作为作者可配置项。`beforeMount`、`beforeUpdate`、`beforeSubmit` 等路径不得等待 Handler 或 Server。未来 transform/guard 再按生命周期点单独定义短预算。

### 10.3 当前已接入 Host 调用点

Server：

- `loom.extension.activated` / `loom.extension.disposed`：observe；
- `loom.rpc.beforeDispatch`：guard，deny 时 RPC Handler 不执行；
- `loom.rpc.invoked` / `loom.rpc.completed`：observe，completed 记录 success/error/denied/guard_failed；
- `loom.document.beforeWrite`：guard，deny 时事务不启动。

Client：

- `loom.client.extensionActivated` / `loom.client.extensionDisposed`：observe；
- `loom.client.renderer.mounted` / `loom.client.renderer.disposed`：observe；
- `loom.client.command.beforeExecute`：guard，deny 时 Command Handler 不执行；
- `loom.client.command.invoked` / `loom.client.command.completed`：observe；
- `loom.client.notification.transform`：transform，结果通过 notification resultSchema 后显示。

### 10.4 Custom Extension Hook

- Extension 可以定义 `example.provider.render` 这类自定义 Hook；
- 是否允许其他包 invoke 由 `invocableBy` 与 grant 决定；
- Host Hook 不允许 Extension 模拟或 invoke；
- 自定义 Hook 仍然走同一 Registry、日志、Diagnostic、超时和版本校验。

## 11. 授权、发现与生命周期

### 11.1 Capability

建议新增：

```ts
'hooks.define'?: string[]   // 允许动态/静态定义的 Hook ID selector
'hooks.handle'?: string[]   // Hook ID selector
'hooks.invoke'?: string[]   // Hook ID selector
'history.read'?: boolean
```

用户授权应由“Module + runtime + hook selector + mode”组成。UI 至少应展示：

- Hook ID 和版本；
- mode；
- 是否可改写数据；
- 是否可阻断主流程；
- handler 来源 Package/Module；
- 动态 wildcard 的实际高危提示。

### 11.2 注册生命周期

1. Module 的 Manifest 声明 Hook Point / Handler / dynamic selector，或声明 dynamicHookPoints；
2. Manager 保存 desired state 与 grant；
3. Host Module 激活时创建 Instance Scope；
4. runtime `ctx.hooks.define()` 检查静态声明或 dynamicHookPoints、grant、namespace、version、schema 和 runtime；
5. runtime `ctx.hooks.register()` 检查声明、grant、version、runtime 和 handler key；Contract 未出现时保留 dormant；
6. Hook/Handler 注册纳入 Instance Scope，按反序 dispose；
7. Module reload/disable 后旧 Hook/Handler 立即失效；
8. 动态 Hook Contract 随定义它的脚本/实例生效；消费者 Handler 在 Contract 出现且 version 匹配后激活，Contract 消失后回到 dormant；
9. 对不存在的 Contract 调用 invoke 返回明确 `hook.not_found`，不能静默成功。

### 11.3 发现

建议新增只读发现面：

- SDK `ctx.hooks.list()` 获取当前可见 contracts；
- Server typed RPC `extensions.listHookContracts({ runtime?, packageId? })`；
- Server typed RPC `extensions.listHookHandlers({ hookId?, packageId? })`；
- Client Host 的 module summary / diagnostics 增加 Hook 注册摘要；
- 日志/诊断事件：`hook.registered`、`hook.registration_rejected`、`hook.invoked`、`hook.failed`、`hook.timeout`。

发现面不能暴露其他 Package 的私密实现细节、源码、Secret 或 handler 闭包。

## 12. JS Extension Points 插件映射

### 12.1 包结构

```text
extensions/js-extension-points/
  LICENSE
  README.md
  manifest.json
  package.json
  server/        # Server Module：Record、脚本加载、Server Hook 桥
  client/        # Client Module：编辑器、DOM Hook 桥、面板
  shared/        # protocol / schema / script record 类型
```

Manifest 至少包含：

- `server` Module：`hooks.define`、`hooks.handle`、`hooks.invoke`、`agentTools.register` 所需声明；
- `client` Module：`hooks.handle`、`hooks.invoke`、Renderer/Command；
- 一个自定义 Agent Tool Definition：管理脚本和触发执行；
- `shell.workspace-panel` Renderer：脚本管理器；
- 可选 `standalone.page` 或命令：独立编辑器入口。

### 12.2 脚本 Record

建议 Record Type：

```text
js-extension-points.script.v1
```

建议 data：

```ts
type JsExtensionScriptRecord = {
  scriptId: string
  name: string
  description?: string
  runtime: 'server' | 'client'
  source: string
  sourceSha256: string
  enabled: boolean
  hookSelectors: string[]
  suggestedOrder?: number
  settings?: JsonObject
  createdAt: string
  updatedAt: string
}
```

- 使用 `ctx.storage.records.create/update/delete`，更新必须带 `expectedVersion`；
- Client Module 不直接写 Record，通过自己 package namespace 的 Server RPC 保存；
- 源码保存不触发执行；
- Record 版本、source hash 与脚本运行 revision 必须一起校验；
- 建议插件级上限：单脚本源码 256 KiB、启用脚本数 100、单脚本 Hook Handler 数 100；实现前再根据 Record/日志预算复核。

### 12.3 用户脚本入口合同

用户脚本是单文件 ESM，建议导出：

```js
export async function activate(api) {
  const handle = await api.hooks.register({
    hookId: 'loom.narrative.afterCommit',
    version: 1,
    key: 'example.narrative-observer',
    async handler(payload, context) {
      if (context.signal.aborted) return
      api.logger.info('narrative committed', { event: 'narrative.observed' })
    },
  })

  return {
    async dispose() {
      await handle.dispose()
    },
  }
}
```

Handler 的返回值按 Hook mode 解释：observe 不返回值，transform 返回下一版 payload，guard 返回 allow/deny，action 返回服务结果；具体类型见[API 类型设计](./host-extension-point-api-types.md)。

`api` 是 `js-extension-points` 提供的受控脚本适配层，不是完整 Extension Activation Context。第一版提供：

- `api.hooks.register/list`，以及受授权的 `api.hooks.invoke`
- `api.records`、`api.configs`、`api.state`、`api.history`，按用户对当前脚本的逐项 grant 生效
- `api.logger`
- `api.signal`
- `api.script` 身份、Record version 与 source hash
- `api.storage` 插件自有配置

Server 脚本由 Server Module 用 data URL ESM `import()`；Client 脚本由 Client Module 用 Blob URL ESM `import()`。不得使用 `eval`/`new Function` 作为主执行路径。

### 12.4 Server / Client 执行

- Server 脚本可选 `runtime: 'server'`，可运行于 Node 同进程；
- Client 脚本可选 `runtime: 'client'`，可访问 DOM/UI，属于可信同源代码；
- Client sandbox 只作为受限 Renderer 的展示通道，不作为通用脚本 runtime；
- 若脚本需要独立后端能力，通过 Server Module 的 RPC/Adapter 暴露，不把 Server `ctx` 塞进 Client。
- 单文件脚本 V1 不解析裸模块 import；需要依赖时通过 `@require` 或后续显式依赖清单另行设计。

### 12.5 启用与执行确认

执行确认分成两个边界：

1. **启用边界**：用户保存脚本后，必须在面板中显式查看 runtime、hook 选择器、改写/阻断权限和源码 hash，然后点击启用；启用可让脚本随宿主生命周期自动运行。
2. **逐次执行边界**：Agent Tool 或外部调用触发的 ad-hoc 执行必须每次确认；确认内容至少包括脚本名、源码 hash、runtime、hook、payload 摘要和预期副作用。

保存不等于启用，启用不等于 Agent 可以绕过逐次确认。若用户要求所有自动 Hook 也逐次确认，则需要把 Hook 设计为交互审批流程；这会牺牲 UI 生命周期 Hook 的可用性，建议不要作为默认。

### 12.6 Agent Tools 与审批

建议工具集：

| Tool | 类型 | 审批 |
| --- | --- | --- |
| `js_extension_points/list_scripts` | 只读 | 不需要审批 |
| `js_extension_points/read_script` | 只读 | 不需要审批 |
| `js_extension_points/propose_script` | 写入源码/差异候选 | 每次审批，显示 diff |
| `js_extension_points/enable_script` | 启用自动 Hook | 每次审批，显示 runtime、Hook、能力 |
| `js_extension_points/invoke_script` | 立即执行 | 每次严格审批，不允许“永远允许” |
| `js_extension_points/disable_script` | 停用 | 建议审批但不阻断本地用户操作 |

要实现该边界，宿主需要补齐两件事：

1. `ExtensionAgentToolHandler` 注册增加可选 `approve`：

```ts
ctx.agentTools.register(toolId, handler, {
  approve(input) {
    return { decision: 'deny', reason: '需要用户显式确认脚本执行' }
  },
})
```

2. Extension Host / Application Adapter 把该 `approve` 传给 `AgentToolRegistry.registerRuntime({ toolId, execute, approve })`，并接入 Agent Run/UI 的通用工具审批请求和允许/拒绝回传。

现有 Tool Registry 已有 `approve` 基础，但 Extension SDK 未暴露、Agent Run 事件也没有通用 tool approval request。不能只在插件自己的面板做一个容易被绕过的确认弹窗。

### 12.7 UI 管理面板

Renderer 使用 `shell.workspace-panel`，至少包含：

- 脚本列表、runtime、启用状态、source hash、最近运行状态；
- 创建/编辑/保存/删除；
- Hook Contract 选择器与权限说明；
- 手动执行按钮与执行前确认；
- 运行历史、失败诊断、超时/预算信息；
- 动态 wildcard 授权的显式警告与撤销入口。

UI 只调用本 Package 的 Server RPC，不直接访问 Kernel、SQLite 或另一个插件的内部状态。

## 13. 与现有 Loom Script 的关系

本插件与 Loom Script 有重叠，但不能直接把两者混为一谈：

- Loom Script 是单文件源码分发、Mount、脚本编辑器与既有 runtime；
- 本插件用户脚本优先保存到 Extension Record，强调动态 Hook 注册和宿主生命周期插桩；
- 两者都执行可信 JS，都不提供强沙箱；
- 未来可以评估把 `js-extension-points` 的 Hook 脚本适配到 Loom Script Mount，但 V1 不复制 Loom Script 的 Mount/Grant/版本采用系统；
- 不允许因此创建第二套 Prompt/State/Narrative 领域 API。

本方案不修改 Loom Script 的既有行为。

## 14. 安全、审计与失败边界

- 所有脚本来源、source hash、runtime、Hook 授权、启用者和最近运行结果必须可查；
- 日志默认记录 Hook ID、handler identity、状态、耗时、错误码，不默认记录完整 payload；
- 动态 wildcard 是高风险授权，必须与普通 Hook 授权分开显示；
- Agent 生成的脚本只能作为候选写入 Record，不能未经审批执行；
- 不能在 Hook payload 中传播 Secret；
- Hook 失败不得破坏原事务、原主流程或旧版本 Handler 的清理；
- 客户端 Hook 同步阻塞会直接影响 UI；超时只能拒绝等待，不能终止被阻塞的同线程无限循环；
- 如果未来需要强隔离，使用 Worker/子进程/独立 runtime，届时重新定义 capability，不把当前 API 描述为沙箱。

## 15. 实施阶段

### P0：合同评审

- 评审 Hook ID、mode、manifest 字段、capability 名称和动态 Handler 例外；
- 评审首次 Server/Client Hook 点目录；
- 评审 Tool Approval 最小接线；
- 输出可执行测试矩阵。

### P1：Server Hook 基础设施

- SDK 类型与 Manifest parser；
- Kernel Hook Registry/Dispatcher；
- capability grant/desired state 持久化；
- 至少接入 `loom.server.*`、`loom.data.afterCommit`、`loom.prompt.afterBuild`、`loom.narrative.afterCommit` 等低风险点；
- 生命周期清理、顺序、超时、错误策略、发现与测试。

### P2：Client Hook 基础设施

- Client SDK Context、Client Hook Registry/Dispatcher；
- Renderer/Command/Composer/Scope 等首批 Hook；
- 与 Renderer Host 的 scope、abort、reload 生命周期对齐；
- Client Hook 发现与 Diagnostics。

### P3：JS Extension Points 插件

- Record schema、Server RPC、Client 编辑器；
- Server/Client/Worker 用户脚本加载与 Hook 注册；
- 动态 Hook Contract 定义、发现与生命周期清理；
- Server History 接线与脚本级 history.read 授权；
- 启用确认、手动运行、面板和日志；
- 自定义 Extension Hook 示例与测试。

### P4：Agent Tool 审批

- Extension Agent Tool `approve` 回调；
- Application Adapter 接线；
- Agent Run/UI 通用工具审批事件与恢复；
- 每次执行严格确认，禁止持久 allow。

### P5：扩展与硬化

- Extension-defined Hook 的公共发现和互操作示例；
- Hook 契约版本迁移、废弃和调试工具；
- 评估跨 runtime Hook Gateway、Worker 执行和强隔离；
- 根据真实使用量调整预算、限流和 API 稳定性。

## 16. 初步验收矩阵

- 未声明 Handler 在 production 被拒绝，development 产生 warning 且仍受 grant 限制；
- 未授权 handler 不执行；
- version 不匹配不执行；
- Handler 注册/dispose/reload 后旧实例永不回调；
- transform 结果非法时按合同失败，不写入领域数据；
- guard deny 不执行业务 mutation；
- observe handler 抛错不影响主流程；
- 超时、abort、晚到结果被丢弃；
- payload/result 超限明确失败；
- 同一 Hook 的 handler 按稳定顺序执行；
- Client 端 hook 不能在 scope 切换后向旧 scope 写入结果；
- 动态 wildcard 注册产生独立可见记录；
- 其他 Package 只能 invoke 其被授权的 Extension Hook；
- Extension Tool 无审批 handler 时不能执行代码；
- Agent Tool 审批拒绝、取消、Run 结束都产生明确状态；
- 源码保存 Record 不执行，启用/运行均为显式动作；
- Client observe Handler 不阻塞 UI，宿主等待预算为 0；晚到结果被丢弃；
- 动态 Hook Contract 在脚本启用后可被发现，脚本停用后 Contract/Handler 失效，消费方 Handler 回到 dormant；
- Server 脚本的 History 读取同时受 `history.read` 与脚本级 history.read 授权；
- 日志不包含 Secret，且源码 hash 与 Record version 可追溯。

## 17. 已确认决议与剩余悬置

2026-12-04 已确认：

1. 动态 Handler 使用 Package/Module 级高信任授权；`js-extension-points` 可以使用 `hooks.handle: ["*"]`，但每次动态注册仍形成独立、可查询的 Handler 记录。`*` 不匹配 protected Hook，protected Hook 需要 exact selector。
2. 用户显式启用脚本后，脚本注册的自动 Hook 可随宿主生命周期运行；Agent Tool 和手动执行仍逐次确认。
3. `observe`、`transform`、`guard`、`action` 均已实现。transform 输出必须通过 resultSchema；guard 返回固定 allow/deny 决策；action 每个 target/runtime 只允许一个 active Handler。
4. Client observe 使用 detached 调度，宿主等待预算固定为 0；Handler 超时只用于内部诊断/清理，不作为作者可配置项。未来 transform/guard 再按生命周期点分别定义短预算。
5. Server/Client 透明跨 runtime Hook Gateway 在 P5 之后单独设计。
6. 用户脚本允许按脚本分别授予 Record、Config、State、History 能力；授权保存在脚本 Record 并随版本校验。
7. Hook payload/result 复用现有 Tool JSON Schema 子集和同一个 validator；不引入 Ajv、Zod runtime 编译或宿主手写第二套 schema。
8. `client-worker` 纳入首批 Handler runtime；Worker 通过 MessagePort 异步注册/调用 Hook，不能回传 DOM、函数或 live object。
9. 用户脚本可以动态定义 Hook Contract：使用 Package 级 `hooks.define` 与 `dynamicHookPoints` selector，Contract 必须可发现、版本化、带 JSON Schema，并随脚本/Instance Scope 清理。
10. Server Extension API 新增受控 `history.read`；Server 用户脚本复用 Application Runtime 的 History Reader，不允许直接访问 Store。

剩余实现前需要收束的问题：

- `client-worker` 自定义 Hook Contract 是否与主线程共享同一用户可见命名空间，还是只允许消费 Client Hook。
- 跨包发现与稳定的人类可读 Hook ID 仍待继续打磨；当前动态 Contract 使用生成 ID + descriptor 发现。
- 动态 Hook Contract 的长期跨包发现体验与稳定人类可读 ID（V1 使用 `js-extension-points.user.*` 生成 ID + descriptor 发现）。

## 18. 结论

正式实现应遵循：

```text
Host Hook Contract + Host Dispatcher + Extension Grant/Discovery
  -> Client/Server lifecycle call sites
  -> js-extension-points scripts stored in Extension Record
  -> Agent Tool + user approval for write/execute
```

这样可以同时满足“宿主级”“可被其他扩展使用”“支持 UI”“可应用内编辑”和“执行需确认”，同时避免把插件私有回调表、同进程 monkey patch 或未经审批的模型生成代码误称为平台扩展点框架。
