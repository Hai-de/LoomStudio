# 宿主级扩展点 API 类型设计 v0.1

> **状态**：已实现并作为当前类型基线；本文保留设计推导与验收说明。
> **日期**：2026-12-04
> **上级方案**：[宿主级扩展点 API 与 JS Extension Points 方案](./host-extension-point-api-plan.md)
> **目标插件**：`js-extension-points`
> **类型来源原则**：本文定义建议的 TypeScript 形状和运行期校验边界；冲突时以未来合并后的当前源码为准。

## 1. 本轮已确认决议

1. 动态 Handler 使用 Package/Module 级高信任授权，不在宿主侧为每个用户脚本单独建立授权记录。
2. 用户显式启用脚本后，该脚本注册的自动 Hook 可随宿主生命周期运行；Agent Tool 和手动执行仍逐次确认。
3. `observe`、`transform`、`guard`、`action` 均已开放并通过 Manifest 与 Runtime 校验。
4. Client observe 采用 detached 调度：宿主不等待 Handler，`hostWaitBudgetMs` 固定为 0；Handler 超时只用于内部诊断/清理，不作为作者可配置项。未来 transform/guard 再按生命周期点分别定义等待预算。
5. Server/Client 透明跨 runtime Hook Gateway 在 P5 之后再设计。
6. 用户脚本允许访问 Record、Config、State、History，但必须按脚本分别授予能力；授权按脚本 Record 版本保存。
7. Hook payload/result 强制使用现有 Tool JSON Schema 子集校验；不新增第二套 schema 引擎。
8. `client-worker` 从首批 Hook runtime 开始支持，能力通过现有 Worker MessagePort 桥代理。
9. 用户脚本可以动态定义 Hook Contract，使用 Package 级 `hooks.define` 与 `dynamicHookPoints` selector 授权；动态 Contract 仍必须版本化、公开发现并纳入 Instance Scope 清理。
10. Server Extension API 新增受控 `history.read`，使 Server 用户脚本可以读取 History；领域读取仍由 Application Runtime 执行并校验安装 Target。

## 2. 类型放置

建议新增和修改：

| 位置 | 内容 |
| --- | --- |
| `packages/shared/src/json-schema.ts` | 从 `tool-registry.ts` 提取 Tool JSON Schema 子集校验器与结果类型 |
| `packages/extension-sdk/src/hooks.ts` | Hook Contract、Handler、Invocation、Host API、Selector、Grant 类型 |
| `packages/extension-sdk/src/agent-tool-approval.ts` | Extension Agent Tool approval 类型 |
| `packages/extension-sdk/src/index.ts` | 导出 hooks 类型；扩展 `ExtensionActivationContext`、`ClientExtensionActivationContext`、Manifest 类型 |
| `packages/extension-sdk/src/worker-context.ts` | Worker Hook API、Worker Handler 兼容合同 |
| `packages/kernel/src/extension-host/types.ts` | Runtime registry、grant、handler descriptor 内部类型 |
| `extensions/js-extension-points/shared/script-api.ts` | 用户脚本 Record schema、脚本级 grant 与脚本 `activate(api)` 类型 |

实现时应避免 `hooks.ts -> index.ts -> hooks.ts` 的 type-only 循环。建议先把通用 identity/diagnostic 类型下沉到独立模块，再由 `index.ts` 统一 re-export。

## 3. 通用 primitive

```ts
import type { JsonObject, JsonValue } from '@loom-studio/shared'
import type { ExtensionLogWriter } from '@loom-studio/logging'
import type { ExtensionInstallationTarget } from './installation.js'

export type ExtensionRuntime = 'server' | 'client' | 'client-worker'
export type ExtensionHookRuntime = ExtensionRuntime

/** ECMAScript 运行时无关的 JSON 值；Hook payload/result 只允许此类型。 */
export type ExtensionHookJson = JsonValue

/** 与 Tool input/state schema 共用的 JSON Schema 子集对象。 */
export type ExtensionHookJsonSchema = JsonObject

/**
 * Hook selector 规则：
 * - exact id：只匹配一个 Hook；
 * - `<prefix>.*`：只允许末尾一段通配；
 * - `*`：匹配全部 public Hook，包括 Host Hook 和 Extension public Hook；
 * - protected Hook 只有 exact selector 才能匹配。
 */
export type ExtensionHookSelector = string

export type ExtensionHookErrorCode =
  | 'hook.not_found'
  | 'hook.version_mismatch'
  | 'hook.unauthorized'
  | 'hook.unsupported_mode'
  | 'hook.unsupported_runtime'
  | 'hook.no_handler'
  | 'hook.duplicate_handler'
  | 'hook.invalid_definition'
  | 'hook.invalid_payload'
  | 'hook.invalid_result'
  | 'hook.payload_too_large'
  | 'hook.result_too_large'
  | 'hook.aborted'
  | 'hook.timed_out'
  | 'hook.handler_failed'

export type ExtensionHookError = {
  code: ExtensionHookErrorCode
  message: string
  details?: JsonValue
}
```

Hook ID 继续使用运行时校验，不在 TypeScript 类型里做不可能完整的字符串约束：

```text
^[a-z][a-z0-9]*(?:[.-][A-Za-z0-9]+)+$
```

## 4. Hook Contract 类型

### 4.1 模式

```ts
export const extensionHookModes = ['observe', 'transform', 'guard', 'action'] as const
export type ExtensionHookMode = (typeof extensionHookModes)[number]

export const supportedExtensionHookModes = extensionHookModes
export type SupportedExtensionHookMode = (typeof supportedExtensionHookModes)[number]
```

### 4.2 定义

```ts
export type ExtensionHookVisibility = 'public' | 'protected'
export type ExtensionHookInvocability = 'host-only' | 'owner' | 'public'
export type ExtensionHookStability = 'experimental' | 'stable' | 'deprecated'
export type ExtensionHookErrorPolicy = 'fail-open' | 'fail-closed'

type ExtensionHookDefinitionBase = {
  id: string
  version: number
  title: string
  description?: string
  stability: ExtensionHookStability
  /** public 允许 wildcard grant 命中；protected 只能被 exact selector 命中。 */
  visibility: ExtensionHookVisibility
  /** Host Hook 固定 host-only；Extension Hook 默认 owner。 */
  invocableBy: ExtensionHookInvocability
  /** 强制校验输入；必须是 Tool JSON Schema 子集。 */
  inputSchema: ExtensionHookJsonSchema
  /** 单个 invocation 最多参与多少 Handler；action 默认且必须为 1。 */
  maxHandlers?: number
  /** 合同默认值由 Host 设置上限并钳制；V1 observe 不定义结果预算。 */
  maxPayloadBytes?: number
  maxResultBytes?: number
}

export type ExtensionObserveHookDefinition = ExtensionHookDefinitionBase & {
  mode: 'observe'
  /** observe 不参与主流程等待；sequential 仅影响调度和日志顺序。 */
  observationMode: 'sequential' | 'parallel'
  /** observe Handler 不产生可消费结果。 */
  resultSchema?: never
  errorPolicy?: never
}

export type ExtensionTransformHookDefinition = ExtensionHookDefinitionBase & {
  mode: 'transform'
  resultSchema: ExtensionHookJsonSchema
  errorPolicy: ExtensionHookErrorPolicy
}

export type ExtensionGuardHookDefinition = ExtensionHookDefinitionBase & {
  mode: 'guard'
  resultSchema?: never
  errorPolicy: ExtensionHookErrorPolicy
}

export type ExtensionActionHookDefinition = ExtensionHookDefinitionBase & {
  mode: 'action'
  resultSchema: ExtensionHookJsonSchema
  errorPolicy: 'fail-closed'
  maxHandlers?: 1
}

export type ExtensionHookDefinition =
  | ExtensionObserveHookDefinition
  | ExtensionTransformHookDefinition
  | ExtensionGuardHookDefinition
  | ExtensionActionHookDefinition
```

运行期规则：

- `observe` Handler 必须返回 `undefined`；
- `transform` Handler 返回 JSON，并逐个通过 `resultSchema`；错误策略为 fail-open 时返回 `fallback`，调用方保留原值，fail-closed 时中止；
- `guard` Handler 返回 `{ decision: 'allow' }` 或 `{ decision: 'deny', reason?, details? }`；任一 deny 即拒绝；
- `action` 每个 target/runtime 只允许一个 active Handler，返回 JSON 并通过 `resultSchema`；
- `inputSchema` 必须存在并通过 Tool JSON Schema 子集验证；
- `visibility: 'protected'` 只能被 exact selector 注册；
- Host 只允许 `loom.*` 命名空间，Extension Hook 必须使用自己的 package namespace。

### 4.3 Runtime Contract 与发现

```ts
export type ExtensionHookRegistrationOrigin = 'declared' | 'dynamic'

export type ExtensionHookRuntimeSource = {
  /** Host 可见的来源身份，例如用户脚本的 Record ID。 */
  id: string
  /** 来源 revision/hash；用于动态 Contract 版本和审计。 */
  version?: string
  label?: string
}

export type ExtensionHookSource =
  | { kind: 'host'; id: string }
  | {
      kind: 'extension'
      packageId: string
      moduleId: string
      target?: ExtensionInstallationTarget
      registration: ExtensionHookRegistrationOrigin
      /** 仅 dynamic Contract 使用；不参与权限判断。 */
      runtimeSource?: ExtensionHookRuntimeSource
    }

export type ExtensionHookContract = ExtensionHookDefinition & {
  runtime: ExtensionHookRuntime
  source: ExtensionHookSource
}
```

`ExtensionHookDefinition` 是作者声明值；`ExtensionHookContract` 是 Host 规范化并带有 runtime/source 的注册事实。Manifest 模块本身已有 `runtime`，因此 `contributes.hookPoints[]` 不重复写 `runtime`，由 Module runtime 推导。

## 5. Handler 与 Context 类型

### 5.1 Handler

```ts
export type ExtensionObserveHookHandler = (
  payload: ExtensionHookJson,
  context: ExtensionHookHandlerContext,
) => void | Promise<void>

export type ExtensionTransformHookHandler = (
  payload: ExtensionHookJson,
  context: ExtensionHookHandlerContext,
) => ExtensionHookJson | Promise<ExtensionHookJson>

export type ExtensionGuardHookDecision =
  | { decision: 'allow' }
  | { decision: 'deny'; reason?: string; details?: ExtensionHookJson }

export type ExtensionGuardHookHandler = (
  payload: ExtensionHookJson,
  context: ExtensionHookHandlerContext,
) => ExtensionGuardHookDecision | Promise<ExtensionGuardHookDecision>

export type ExtensionActionHookHandler = (
  payload: ExtensionHookJson,
  context: ExtensionHookHandlerContext,
) => ExtensionHookJson | Promise<ExtensionHookJson>

export type ExtensionHookHandler =
  | ExtensionObserveHookHandler
  | ExtensionTransformHookHandler
  | ExtensionGuardHookHandler
  | ExtensionActionHookHandler
```

### 5.2 Caller 与 Handler identity

```ts
export type ExtensionHookCaller =
  | { kind: 'host'; runtime: ExtensionRuntime; source: string }
  | {
      kind: 'extension'
      packageId: string
      moduleId: string
      instanceId: string
      target?: ExtensionInstallationTarget
    }
  | {
      kind: 'agent'
      runId?: string
      toolInvocationId?: string
    }

export type ExtensionHookHandlerIdentity = {
  packageId: string
  moduleId: string
  instanceId: string
  runtime: ExtensionRuntime
  target?: ExtensionInstallationTarget
  /** Module/安装目标内稳定且唯一。动态脚本建议使用 `script:<recordId>`。 */
  key: string
}
```

### 5.3 Handler Context

```ts
export type ExtensionHookDiagnosticInput = {
  severity: 'error' | 'warning' | 'info'
  code: string
  message: string
  details?: JsonValue
  source?: string
}

export type ExtensionHookHandlerContext = Readonly<{
  hookId: string
  hookVersion: number
  hookRuntime: ExtensionHookRuntime
  mode: ExtensionHookMode
  invocationId: string
  caller: ExtensionHookCaller
  handler: ExtensionHookHandlerIdentity
  /** 实例 dispose、Hook 超时或调用方取消时 abort。 */
  signal: AbortSignal
  logger: ExtensionLogWriter
  diagnostics: {
    report(input: ExtensionHookDiagnosticInput): void
  }
  /** 注册时提供的不透明审计数据；Host 不解释其语义。 */
  metadata?: Readonly<JsonObject>
}>
```

Handler 的闭包可以访问自己 `activate(ctx)` 中获得的合法 capability。Host 不把完整 Kernel/Store/Application Runtime 注入 Handler Context。

## 6. 注册与调用结果

### 6.1 注册

```ts
export type ExtensionHookRegistrationInput = {
  hookId: string
  version: number
  /** Module 内唯一；动态脚本建议稳定为 `script:<recordId>`。 */
  key: string
  handler: ExtensionHookHandler
  suggestedOrder?: number
  /** 仅用于发现/审计，最多 4 KiB；不能用于鉴权或改变 Host 行为。 */
  metadata?: JsonObject
}

export type ExtensionHookRegistrationMode = 'declared' | 'dynamic'

export type ExtensionHookHandlerDescriptor = {
  hookId: string
  hookVersion: number
  key: string
  packageId: string
  moduleId: string
  instanceId: string
  runtime: ExtensionRuntime
  target?: ExtensionInstallationTarget
  registration: ExtensionHookRegistrationMode
  suggestedOrder?: number
  metadata?: JsonObject
  state: 'dormant' | 'active' | 'degraded'
  unavailableReason?: string
}
```

规则：

- `key` 在 `packageId + moduleId + instanceId + hookId` 下唯一；
- V1 每个 Module 最多注册 100 个动态脚本 Handler，具体预算由 Host 配置；
- 相同 key 重复注册必须拒绝；
- `metadata` 只能被观察和展示，不能改变授权或匹配；
- Handler 注册必须进入 Instance Scope，reload/disable 自动清理；
- Handler 可以注册到 Manifest 已声明的 Hook ID，但对应 Contract 尚未出现时保持 `dormant`；
- Contract 出现且 version 匹配后自动转为 `active`，Contract 消失后回到 `dormant`；
- 对不存在的动态 Contract 调用 invoke 返回 `hook.not_found`，不能静默当作成功。

### 6.2 调用

```ts
export type ExtensionHookInvokeInput = {
  hookId: string
  version: number
  payload: ExtensionHookJson
}

export type ExtensionHookHandlerOutcome = {
  handlerKey: string
  packageId: string
  moduleId: string
  instanceId: string
  runtime: ExtensionRuntime
  status: 'completed' | 'skipped' | 'failed' | 'timed_out' | 'denied'
  durationMs?: number
  error?: ExtensionHookError
  reason?: string
}

type ExtensionHookInvocationResultBase = {
  invocationId: string
  runtime: ExtensionHookRuntime
  hookId: string
  hookVersion: number
  durationMs: number
  handlers: readonly ExtensionHookHandlerOutcome[]
}

export type ExtensionHookInvocationResult<TResult extends JsonValue = JsonValue> =
  | (ExtensionHookInvocationResultBase & { status: 'completed'; value?: TResult })
  | (ExtensionHookInvocationResultBase & { status: 'fallback'; reason?: string })
  | (ExtensionHookInvocationResultBase & { status: 'skipped'; reason?: string })
  | (ExtensionHookInvocationResultBase & { status: 'denied'; reason?: string })
  | (ExtensionHookInvocationResultBase & { status: 'no_handler' })
  | (ExtensionHookInvocationResultBase & { status: 'failed'; error: ExtensionHookError })
  | (ExtensionHookInvocationResultBase & { status: 'timed_out'; timeoutMs?: number })
```

Invocation 结果按 mode 解释：

- observe：Handler 全部完成返回 `completed`，Handler 错误只进入 outcome，不影响主流程；
- transform：Handler 串行接收上一个输出，完成时返回 `value`；fail-open 失败时返回 `fallback` 并由调用方保留原值，fail-closed 返回 `failed`；
- guard：全部 allow 返回 `completed`；任一 deny 返回 `denied` 与 reason；fail-closed 失败返回 `failed`；
- action：唯一 Handler 完成时返回 `value`；异常或无 Handler 返回明确状态；
- 所有结果必须带 `invocationId`，用于日志串联和 Agent Tool 反馈。

## 7. Host API 类型

### 7.1 Server / Client Module

```ts
export type ExtensionHookListInput = {
  runtime?: ExtensionHookRuntime
  hookId?: string
  includeHandlers?: boolean
}

export type ExtensionHookDescriptor = {
  contract: ExtensionHookContract
  handlers: readonly ExtensionHookHandlerDescriptor[]
  available: boolean
  unavailableReason?: string
}

export type ExtensionHookDefineOptions = {
  /** 动态 Contract 必填；Host 会生成 ExtensionHookSource。 */
  runtimeSource?: ExtensionHookRuntimeSource
}

export type ExtensionHookHostApi = {
  /** 定义当前 Module 的自定义 Hook；静态定义与 Manifest hookPoints 对账，动态定义与 dynamicHookPoints 对账。 */
  define(
    input: ExtensionHookDefinition,
    options?: ExtensionHookDefineOptions,
  ): ExtensionRegistrationHandle
  register(input: ExtensionHookRegistrationInput): ExtensionRegistrationHandle
  invoke<TResult extends JsonValue = JsonValue>(
    input: ExtensionHookInvokeInput,
  ): Promise<ExtensionHookInvocationResult<TResult>>
  list(input?: ExtensionHookListInput): Promise<readonly ExtensionHookDescriptor[]>
}
```

Server/Client 使用同步 `define/register`，与现有 Extension Host 注册风格一致。`invoke` 天然 async。

在 `ExtensionActivationContext` 与 `ClientExtensionActivationContext` 增加：

```ts
hooks: ExtensionHookHostApi
```

### 7.2 `client-worker`

Worker 的 register/define 必须通过 MessagePort 才能落到主线程 registry，因此 Worker API 全异步：

```ts
export type WorkerExtensionHookHostApi = {
  define(
    input: ExtensionHookDefinition,
    options?: ExtensionHookDefineOptions,
  ): Promise<ExtensionRegistrationHandle>
  register(input: ExtensionHookRegistrationInput): Promise<ExtensionRegistrationHandle>
  invoke<TResult extends JsonValue = JsonValue>(
    input: ExtensionHookInvokeInput,
  ): Promise<ExtensionHookInvocationResult<TResult>>
  list(input?: ExtensionHookListInput): Promise<readonly ExtensionHookDescriptor[]>
}
```

`WorkerExtensionActivationContext` 增加：

```ts
hooks: WorkerExtensionHookHostApi
```

Worker Handler 兼容规则：

| Hook runtime | 允许的 Handler runtime |
| --- | --- |
| `server` | `server` |
| `client` | `client`, `client-worker` |
| `client-worker` | `client-worker` |

含义：

- Worker 可以为 Client Hook 注册 Handler；主线程把 observe invocation 通过 MessagePort 投递到 Worker；
- Worker 不能依赖同步 UI 返回值；V1 的 observe 不需要同步结果，适配成本可控；
- Worker 无 DOM，不能注册 Renderer；
- Worker Hook payload/result 只能 JSON；
- Worker Handler 的 signal 通过 cancel 消息传播；
- Worker 的 logger/diagnostics 通过 JSON 桥记录，不能传 Error 对象或函数。

Manifest parser 目前对 `client-worker` 禁止任何 `contributes` 数组。该限制需要收窄为：仍禁止 DOM/Server Contribution，但允许 `hookPoints`、`hookHandlers`、`dynamicHookHandlers`、`dynamicHookPoints`。

### 7.3 V1 Client observe 调度策略

已确认的 V1 策略：

```ts
/** Host 内部策略，不是 Extension 作者可配置的公开字段。 */
export type ExtensionClientObserveSchedulingPolicy = {
  dispatch: 'detached'
  /** Host 完全不等待当前 UI 生命周期。 */
  hostWaitBudgetMs: 0
  /** 仅用于内部诊断/清理，不决定 UI 是否继续。 */
  handlerTimeoutMs?: number
}
```

含义：

- `observe` Handler 不返回值，也不参与 UI 主流程；
- Host 投递 invocation 后立即可继续 mount/update/navigation/submit；
- `sequential` 只影响 dispatch 启动顺序，不表示等待前一个 Handler 完成；
- Handler 成功、失败、晚到结果只用于日志/Diagnostic；
- Handler 实例随 Module/脚本 disable、reload、scope 切换而 abort；
- 主线程同步死循环无法由超时中断；需要强制终止时只能使用 Worker/独立 runtime，但 Worker 无 DOM。

未来开放 transform/guard 时，不能给所有 Client Hook 一个统一的长超时，必须按 Hook 点分类：

- UI 关键路径：不开放异步 transform/guard，或只允许极短固定预算；
- 用户主动异步操作：可以有 loading 状态和固定 Host 预算；
- 明确 async 的生命周期：只 observe，不等待。

公开 API 不提供作者可配置的 `timeoutMs`，避免扩展自行扩大 UI 等待预算。

### 7.4 Server History API

现有 Server Extension Context 没有 History 读取。为满足 Server 用户脚本读取 History，需要新增 `history.read` capability 和受控 Context API。

```ts
import type { ClientHistorySource } from './index.js'

/** 统一两端名称；实现时可保留 ClientHistorySource 兼容别名。 */
export type ExtensionHistorySource = ClientHistorySource
export type ExtensionHistoryPhase = 'classify' | 'prompt' | 'display'

export type ExtensionHistoryProjectInput = {
  source: ExtensionHistorySource
  phase: ExtensionHistoryPhase
}

export type ExtensionHistoryExtractInput = {
  source: ExtensionHistorySource
  phase?: ExtensionHistoryPhase
  extractorId: string
}

export type ExtensionHistoryApi = {
  project(input: ExtensionHistoryProjectInput): Promise<JsonValue>
  extract(input: ExtensionHistoryExtractInput): Promise<JsonValue>
}
```

Host 改动：

- `ExtensionModuleManifest.capabilities` 增加 `'history.read'?: boolean`；
- `ExtensionActivationContext` 增加 `history: ExtensionHistoryApi`；
- Extension Host options 增加 `projectHistory` / `extractHistory` adapter；
- Server adapter 复用 Application Runtime 已有的 `projectHistory` / `extractHistory`，并固定传入当前 Extension 安装 Target；
- Application Runtime 继续负责资源/分支/History 权限与文本投影；
- `server-script-runtime.ts` 的 `serverScriptCapabilities` 增加 `history.read`；
- Client/Worker 继续使用现有 `ctx.history`，可统一下类型别名但不改变现有行为。

Server History 不是对 Store 的直接访问：它只返回已经过 Text Pipeline 和安装 Target 校验的投影/提取结果。V1 应限制为只读。

## 8. Manifest 与授权类型

### 8.1 Module capability

```ts
export type ExtensionHookCapabilityRequest = {
  'hooks.handle'?: readonly ExtensionHookSelector[]
  'hooks.invoke'?: readonly ExtensionHookSelector[]
  'hooks.define'?: readonly ExtensionHookSelector[]
}
```

`ExtensionModuleManifest.capabilities` 增加这三项及 `'history.read'?: boolean`。数组元素必须是合法 selector；`hooks.handle` 为空数组表示不申请 Handler 权限；`hooks.define` 为空数组表示不申请定义 Hook Contract 权限。

### 8.2 用户 grant

```ts
export type ExtensionHookCapabilityGrant = {
  handle: readonly ExtensionHookSelector[]
  invoke: readonly ExtensionHookSelector[]
  define: readonly ExtensionHookSelector[]
}
```

`ExtensionModuleCapabilityGrants` 增加：

```ts
hooks?: ExtensionHookCapabilityGrant
```

Package/Module 级高信任授权意味着：

- 用户一次授权的是该 Module 的 selector 集合；
- `js-extension-points` 的 `hooks.handle: ["*"]` 允许其运行时动态注册当前和后续 public Hook Handler；
- `*` 不匹配 protected Hook；protected Hook 必须 exact selector 才能申请/匹配；
- 每次动态 Handler 注册仍形成独立 `ExtensionHookHandlerDescriptor`，可查询、日志化、撤销；
- 用户脚本级 grant 由 `js-extension-points` 保存和执行，不是 Kernel 再向脚本作者发放 capability。Kernel 仍只把 `js-extension-points` 视为 Handler owner。

### 8.3 Manifest contribution

```ts
export type ExtensionHookPointContribution = ExtensionHookDefinition

export type ExtensionHookHandlerContribution = {
  hookId: string
  version: number
  key: string
  suggestedOrder?: number
  metadata?: JsonObject
}

export type ExtensionDynamicHookHandlerContribution = {
  /** 必须落在 Module 的 hooks.handle grant selector 内。 */
  selector: ExtensionHookSelector
  reason?: string
}

export type ExtensionDynamicHookPointContribution = {
  /** 必须落在 Module 的 hooks.define grant selector 内。 */
  selector: ExtensionHookSelector
  reason?: string
}
```

`ExtensionRuntimeContributions` 增加：

```ts
hookPoints?: ExtensionHookPointContribution[]
hookHandlers?: ExtensionHookHandlerContribution[]
dynamicHookHandlers?: ExtensionDynamicHookHandlerContribution[]
dynamicHookPoints?: ExtensionDynamicHookPointContribution[]
```

动态 Hook Contract 规则：

- `ctx.hooks.define(definition, { runtimeSource })` 的定义如果不在 `contributes.hookPoints[]` 中，必须匹配某个 `dynamicHookPoints[].selector`；
- 同时必须匹配当前 Module 的 `hooks.define` grant selector；
- Host 生成的 `ExtensionHookContract.source.registration` 为 `dynamic`；
- Contract ID 仍必须位于当前 Package namespace；`js-extension-points` 的用户脚本建议使用 `js-extension-points.user.*`；
- 动态 Contract 与静态 Contract 使用同一 version、schema、visibility、invocableBy 和 mode 校验；
- 动态 Contract 注册进入 Extension Instance Scope，脚本停用/reload 后自动消失；
- 消费方的 Handler 可以提前以 `dormant` 状态注册，Contract 出现且 version 匹配后激活；
- 同一 ID 的重复动态 Contract 必须拒绝，不能后注册覆盖先注册。


### 8.4 `js-extension-points` 的 Manifest 形状

```json
{
  "id": "js-extension-points",
  "modules": [
    {
      "id": "server",
      "runtime": "server",
      "entry": "./dist/server.js",
      "capabilities": {
        "hooks.handle": ["*"],
        "hooks.invoke": ["js-extension-points.*"],
        "hooks.define": ["js-extension-points.*"],
        "history.read": true,
        "agentTools.register": true
      },
      "contributes": {
        "hookPoints": [
          {
            "id": "js-extension-points.script.beforeRun",
            "version": 1,
            "mode": "observe",
            "title": "脚本运行前",
            "stability": "experimental",
            "visibility": "public",
            "invocableBy": "owner",
            "inputSchema": { "type": "object" },
            "observationMode": "sequential"
          }
        ],
        "dynamicHookHandlers": [
          {
            "selector": "*",
            "reason": "用户脚本可注册宿主与 public Extension Hook"
          }
        ],
        "dynamicHookPoints": [
          {
            "selector": "js-extension-points.user.*",
            "reason": "用户脚本可定义 public observe Hook Contract"
          }
        ]
      }
    }
  ]
}
```

Client 和 Worker Module 使用相同贡献形状，但 Handler runtime 必须符合兼容表。

## 9. Tool JSON Schema 子集

### 9.1 类型

`ExtensionHookJsonSchema` 已在第 3 节定义为 `JsonObject`。TypeScript 无法既保持与现有 Tool schema `JsonObject` 兼容，又对嵌套关键字做严格静态约束。因此：

- SDK 类型保持 `JsonObject`；
- Host 在 Manifest 解析和 `ctx.hooks.define()` 时做 schema shape 校验；
- payload/result 在每次 invocation 时用共享 validator 强制校验；
- 作者不能提供 JS validator 函数，避免 Manifest 与 runtime 语义不一致。

### 9.2 共享 validator 类型

建议从 Tool Registry 提取到 `packages/shared/src/json-schema.ts`：

```ts
export type JsonSchemaValidationIssue = {
  path: string
  code:
    | 'schema.invalid'
    | 'schema.unsupported_keyword'
    | 'schema.type'
    | 'schema.enum'
    | 'schema.required'
    | 'schema.additional_property'
  message: string
}

export function validateJsonSchemaSubset(
  schema: JsonObject,
  value: JsonValue,
  options?: { path?: string },
): JsonSchemaValidationIssue[]
```

实现要求：

- Tool Registry 改为调用同一 validator，不维护第二份；
- Hook payload/result 校验复用同一错误语义；
- 当前 Tool schema 子集支持的关键字与行为保持兼容；
- V1 不引入 Ajv、Zod runtime schema 编译或远程 schema。
- `inputSchema` 必须通过强制校验；observe 不定义 `resultSchema`。

## 10. Extension Agent Tool approval 类型

现有 `ToolRuntimeRegistration.approve` 位于 Application Runtime；Extension SDK 不能反向依赖 Application Runtime。增加作者侧类型，再由 Server Adapter 映射。

```ts
export type ExtensionToolApprovalPreview =
  | {
      kind: 'text'
      title?: string
      language?: string
      content: string
    }
  | {
      kind: 'json'
      title?: string
      value: JsonValue
    }

export type ExtensionToolApprovalRequest = {
  title: string
  message: string
  severity?: 'info' | 'warning' | 'danger'
  preview?: ExtensionToolApprovalPreview
  /** 默认“允许一次”；不得提供“永久允许执行代码”的选项。 */
  allowLabel?: string
  denyLabel?: string
}

export type ExtensionToolApprovalDecision =
  | { decision: 'allow' }
  | { decision: 'deny'; reason?: string }

export type ExtensionAgentToolApprovalContext = {
  toolId: string
  input: ExtensionAgentToolHandlerInput
  signal: AbortSignal
  requestUserApproval(
    input: ExtensionToolApprovalRequest,
  ): Promise<ExtensionToolApprovalDecision>
}

export type ExtensionAgentToolRegistrationOptions = {
  approve?: (
    context: ExtensionAgentToolApprovalContext,
  ) => ExtensionToolApprovalDecision | Promise<ExtensionToolApprovalDecision>
}
```

SDK 修改：

```ts
ctx.agentTools.register(
  toolId: string,
  handler: ExtensionAgentToolHandler,
  options?: ExtensionAgentToolRegistrationOptions,
): ExtensionRegistrationHandle
```

Agent Tool 执行边界：

- `propose_script`：每次审批，preview 为源码 diff；
- `enable_script`：每次审批，preview 展示 runtime、Hook、脚本级能力与源码 hash；
- `invoke_script`：每次严格审批，preview 展示脚本、hook、payload 摘要与副作用警告；
- `disable_script`：建议审批，但不要求持久 allow；
- `list_scripts` / `read_script`：只读，不需要审批；
- 不允许通过 Agent Tool 设置“以后都允许执行此脚本”。

`requestUserApproval()` 需要新增宿主通用工具审批事件和 UI 回传路径；不能仅由扩展自己的 Renderer 弹窗实现，否则 Agent 核心无法保证审批先于执行。

## 11. `js-extension-points` 用户脚本类型

以下类型放在插件 `shared/script-api.ts`，不属于 `@loom-studio/extension-sdk`。

### 11.1 脚本 Record

```ts
export type JsExtensionScriptRuntime = 'server' | 'client' | 'client-worker'

export type JsExtensionScriptCapabilities = Readonly<{
  /** 用户脚本的 Hook 能力；仍受插件 Module 的包级 grant 限制。 */
  hooks: {
    /** 允许为该 selector 命中的 Hook 注册 Handler。 */
    handle: readonly ExtensionHookSelector[]
    /** 允许动态定义该 selector 命中的 Hook Contract。 */
    define: readonly ExtensionHookSelector[]
  }

  records: {
    read: boolean
    write: boolean
  }
  configs: {
    read: boolean
    write: boolean
  }
  state: {
    read: boolean
    subscribe: boolean
    write: boolean
  }
  history: {
    read: boolean
  }
}>

export type JsExtensionScriptRecordData = {
  schemaVersion: 1
  name: string
  description?: string
  runtime: JsExtensionScriptRuntime
  source: string
  /** 由 Server 端根据 UTF-8 source 计算；不接受客户端传入值。 */
  sourceSha256: string
  enabled: boolean
  capabilities: JsExtensionScriptCapabilities
  suggestedOrder?: number
}

export type JsExtensionScriptEntry = {
  recordId: string
  recordVersion: number
  createdAt: string
  updatedAt: string
  data: JsExtensionScriptRecordData
}

/**
 * 编辑源码的写入合同：不包含 enabled 与 capabilities。
 * 保存不会改变当前已采用的运行 revision。
 */
export type JsExtensionScriptSaveInput = {
  recordId?: string
  expectedVersion?: number
  name: string
  description?: string
  runtime: JsExtensionScriptRuntime
  source: string
  suggestedOrder?: number
}

/**
 * 显式启用/应用当前 Record revision 的授权合同。
 * 用户确认后才更新当前采用的 sourceSha256 + recordVersion。
 */
export type JsExtensionScriptAuthorizeInput = {
  recordId: string
  expectedVersion: number
  enabled: boolean
  capabilities: JsExtensionScriptCapabilities
}

export type JsExtensionScriptRunStatus = {
  recordId: string
  state: 'stopped' | 'starting' | 'running' | 'degraded' | 'failed' | 'refresh_required'
  /** 当前实际执行的 Record revision 和源码 hash，不是 Record 最新 revision。 */
  adoptedRecordVersion?: number
  adoptedSourceSha256?: string
  instanceId?: string
  lastError?: string
}
```

关键规则：

- `sourceSha256` 由 Server 计算，客户端编辑器不能自行声明；
- 保存源码和授予/启用能力使用不同输入类型，避免一次写操作同时修改源码并扩大权限；
- 保存新源码不自动启用，也不自动替换当前运行 revision；已有脚本进入 `refresh_required`，用户显式应用后才采用新源码；
- `recordVersion` 与 `sourceSha256` 一起进入运行 revision；
- 修改 `runtime`、`capabilities`、`enabled` 都必须产生新的授权/启用确认；
- 用户脚本不能把 `capabilities` 写大，插件 Server 必须校验它不超出用户当前脚本 Record 的显式确认值；
- `capabilities.hooks.handle` 与 `capabilities.hooks.define` 都按脚本 Record 版本保存，任一变化都需要重新确认；
- 用户脚本不能访问宿主 Secret、其他 Extension Package 的 Record 或任意 RPC。

### 11.2 脚本 Hooks API

```ts
export type JsExtensionScriptHookRegistrationInput = {
  hookId: string
  version: number
  key: string
  handler: ExtensionObserveHookHandler
  suggestedOrder?: number
}

/**
 * 用户脚本不直接拼完整 Hook ID。插件生成并校验：
 * js-extension-points.user.<scriptRecordId>.<key>
 */
export type JsExtensionScriptHookPointInput =
  Omit<ExtensionObserveHookDefinition, 'id'> & { key: string }

export type JsExtensionScriptHookPointRegistration =
  ExtensionRegistrationHandle & {
    /** 生成后的完整 Hook Contract ID，可用于发现和与其他扩展互通。 */
    contractId: string
  }

export type JsExtensionScriptHooksApi = {
  register(
    input: JsExtensionScriptHookRegistrationInput,
  ): Promise<ExtensionRegistrationHandle>
  define(
    input: JsExtensionScriptHookPointInput,
  ): Promise<JsExtensionScriptHookPointRegistration>
  invoke<TResult extends JsonValue = JsonValue>(
    input: ExtensionHookInvokeInput,
  ): Promise<ExtensionHookInvocationResult<TResult>>
  list(input?: ExtensionHookListInput): Promise<readonly ExtensionHookDescriptor[]>
}
```

用户脚本总是 `await api.hooks.register()` / `await api.hooks.define()`，因此 Server、Client、Worker 都能使用同一脚本入口类型。

动态定义的用户 Hook 仍属于 `js-extension-points` Package：

- 插件在 `ctx.hooks.define()` 时传入 `runtimeSource: { id: recordId, version: sourceSha256, label: name }`；
- Host 生成 `source.registration = 'dynamic'` 并纳入发现；
- 用户脚本可以定义 observe/transform/guard/action Contract，但都必须通过对应的 mode-specific Runtime 校验；
- `capabilities.hooks.define` 与插件 Manifest 的 `dynamicHookPoints` 必须同时允许该 Contract ID；
- 脚本停用/刷新时 Contract 和其 Handler 一起失效；
- 其他扩展可以提前注册 Handler，Contract 出现后再转为 active；
- 用户脚本不能覆盖 Host Hook、其他脚本已注册的 Contract 或 protected Contract 的 exact ID。

### 11.3 数据 API

```ts
import type {
  ExtensionConfigEntry,
  ExtensionEntityRef,
  ExtensionRecordEntry,
  ExtensionStateChangeEvent,
  ExtensionStateMutationInput,
  ExtensionStateMutationResult,
  ExtensionStateSnapshot,
  ExtensionStateSubscription,
  ExtensionStateTarget,
  ExtensionStorageScope,
  ClientHistorySource,
} from '@loom-studio/extension-sdk'

export type JsExtensionScriptRecordsApi = {
  list(input?: {
    scope?: ExtensionStorageScope
    recordType?: string
    binding?: ExtensionEntityRef
  }): Promise<ExtensionRecordEntry[]>
  get(recordId: string): Promise<ExtensionRecordEntry | null>
  create(input: {
    scope: ExtensionStorageScope
    recordType: string
    data: JsonValue
    bindings?: ExtensionEntityRef[]
  }): Promise<ExtensionRecordEntry>
  update(input: {
    recordId: string
    expectedVersion: number
    scope: ExtensionStorageScope
    recordType: string
    data: JsonValue
    bindings?: ExtensionEntityRef[]
  }): Promise<ExtensionRecordEntry>
  delete(input: {
    recordId: string
    expectedVersion: number
  }): Promise<void>
}

export type JsExtensionScriptConfigsApi = {
  list(input?: { scope?: ExtensionStorageScope }): Promise<ExtensionConfigEntry[]>
  get(input: {
    scope: ExtensionStorageScope
    key: string
  }): Promise<ExtensionConfigEntry | null>
  upsert(input: {
    scope: ExtensionStorageScope
    key: string
    value: JsonValue
    expectedVersion?: number
  }): Promise<ExtensionConfigEntry>
  delete(input: {
    scope: ExtensionStorageScope
    key: string
    expectedVersion: number
  }): Promise<void>
}

export type JsExtensionScriptStateApi = {
  get(target: ExtensionStateTarget): Promise<ExtensionStateSnapshot>
  write(input: ExtensionStateMutationInput): Promise<ExtensionStateMutationResult>
  subscribe(
    input: ExtensionStateSubscription,
    handler: (event: ExtensionStateChangeEvent) => void | Promise<void>,
  ): ExtensionRegistrationHandle
}

export type JsExtensionScriptHistoryApi = {
  project(input: {
    source: ClientHistorySource
    phase: 'classify' | 'prompt' | 'display'
  }): Promise<JsonValue>
  extract(input: {
    source: ClientHistorySource
    phase?: 'classify' | 'prompt' | 'display'
    extractorId: string
  }): Promise<JsonValue>
}
```

最终实现应按 runtime 做可用性矩阵，不能让类型假装所有方法在所有 runtime 都能直接走同一条 Host API：

| 脚本 API | server | client | client-worker | 说明 |
| --- | --- | --- | --- | --- |
| Records list/get | 是 | 是 | 是 | Server 直接；Client/Worker 通过自身 Host API 或插件 Server RPC |
| Records create/update/delete | 是 | 通过插件 Server RPC | 通过插件 Server RPC | Client 不直接写 Record |
| Configs list/get/upsert/delete | 是 | 是 | 是 | `delete` 在 Client 侧通过插件桥补齐 |
| State get/subscribe | 是 | 是 | 是 | 受当前 Scope/目标校验 |
| State write | 是 | 通过插件 Server RPC | 通过插件 Server RPC | 需要插件 Module 的 state.write capability |
| History read | 是，新增 `history.read` | 是 | 是 | Server 复用 Application Runtime 的受控 History Reader |

V1 要求三种 runtime 都可读取 History；实现前置是新增 Server Extension `history.read` capability。用户脚本级 `capabilities.history.read` 与插件 Module 的 `history.read` 必须同时为真。

### 11.4 脚本 `activate(api)` 类型

```ts
export type JsExtensionScriptApi = {
  script: {
    recordId: string
    recordVersion: number
    sourceSha256: string
    name: string
    runtime: JsExtensionScriptRuntime
  }
  capabilities: Readonly<JsExtensionScriptCapabilities>
  hooks: JsExtensionScriptHooksApi
  records: JsExtensionScriptRecordsApi
  configs: JsExtensionScriptConfigsApi
  state: JsExtensionScriptStateApi
  history: JsExtensionScriptHistoryApi
  logger: ExtensionLogWriter
  signal: AbortSignal
}

export type JsExtensionScriptModule = {
  activate(
    api: JsExtensionScriptApi,
  ): void | ExtensionRegistrationHandle | Promise<void | ExtensionRegistrationHandle>
}
```

API 始终暴露方法，运行期逐调用检查脚本级 grant 与 runtime 支持，抛出统一错误码：

```ts
export type JsExtensionScriptErrorCode =
  | 'script.capability_denied'
  | 'script.capability_unavailable'
  | 'script.scope_denied'
  | 'script.record_version_conflict'
  | 'script.record_too_large'
  | 'script.runtime_unsupported'
  | 'script.run_cancelled'
  | 'script.run_failed'
```

### 11.5 用户脚本与 Hook Contract 的关系

- 用户脚本可以为**已存在、已声明、可见且被脚本 selector 命中的 Hook Contract** 注册 Handler；
- 用户脚本也可以通过 `api.hooks.define()` 动态定义 Hook Contract，但必须同时满足插件 Module 的 `hooks.define`/`dynamicHookPoints` 授权与当前脚本的 `capabilities.hooks.define`；
- 动态 Hook Contract 只能位于 `js-extension-points.user.*` 生成命名空间，必须使用 JSON Schema、版本、runtime 和 Instance Scope 规则；
- 用户脚本不能覆盖 Host Hook、其他脚本已经注册的 Contract，也不能修改其他脚本的 Contract；
- 用户脚本的 Hook Handler/Contract 在 Host 侧仍属于 `js-extension-points` Module，用户脚本级授权是插件内部治理，不是 Kernel capability；
- 其他扩展可以对动态 Hook ID 预先声明 Handler；Contract 未出现时状态为 `dormant`，出现且 version 匹配后激活；
- `handlerKey` 建议使用 `script:<recordId>`；同一脚本新版本替换时先注册新 revision，再用旧 revision dispose，不得让旧回调复活。

## 12. 类型级不变量

1. `HookDefinition.inputSchema` 必填；transform/action 必须提供 `resultSchema`，observe/guard 禁止声明 `resultSchema`。
2. `HookInvokeInput.payload` 必须是 JSON；Host 在进入 Handler 前校验 schema。
3. 每种 mode 的 Handler 返回值各不相同：observe 必须为 `undefined`，transform/action 必须通过 resultSchema，guard 必须返回固定决策对象。
4. `ExtensionHookInvocationResult` 必带 invocationId 和 handler outcomes。
5. `handlerKey` 在同一 Handler owner 范围内唯一；重复注册拒绝。
6. 动态 Handler 注册必须同时满足 Manifest selector、用户 grant selector 和允许的 runtime 兼容规则。
7. `hooks.define` 只能定义当前 Package namespace；`loom.*` 只能由 Host 定义。
8. `hooks.invoke` 只能调用非 host-only 且授权 selector 命中的 Extension Hook。
9. 用户脚本 Record 的 `capabilities` 不得超出该脚本 Record 的显式授权；插件保存、启用、运行前分别校验。
10. 所有 Agent Tool 执行入口必须通过 `approve`；不允许 SDK 默认把无 approve 的扩展 Tool 当成 allow。
11. JSON Schema 校验使用共享 Tool schema 子集；Hook 类型层不提供任意 schema 函数。
12. Client-worker Handler 只能接收 JSON，不能回传 DOM、Error、函数或 MessagePort。
13. 所有 async Handler 结果在写回前再次检查实例/Scope/signal 是否仍有效。
14. `sourceSha256` 和 Record version 必须进入脚本运行身份与日志。
15. 保存源码与启用/采用新版本必须是不同操作；Record 最新 revision 不等于当前执行 revision。
16. V1 Client observe 为 detached：`hostWaitBudgetMs = 0`，Handler 超时不能阻塞 UI。
17. 动态 Hook Contract 必须同时满足 Module grant selector、Manifest `dynamicHookPoints` selector 和脚本级 `capabilities.hooks.define`；重复 ID 必须拒绝。
18. 动态 Hook Contract 的 source 必须携带可审计的 runtimeSource，并与脚本 Record revision/source hash 关联。
19. Server History 必须通过新增 `history.read` 和 Application Runtime 受控读取，不得让 Server Module 直接访问 Store。
20. action Hook 在每个 target/runtime 下最多一个 active Handler；第二个注册必须拒绝。

## 13. 尚未定型的部分

- Client transform/guard 具体等待预算与允许阻塞的 Hook 点仍需按生命周期点收敛；observe 仍为 detached。
- Server → Client / Client → Server transparent Hook Gateway；P5 后再设计。
- `client-worker` 自定义 Hook Contract 是否与主线程共享同一个用户可见命名空间，还是仅允许它消费 Client Hook。
- 动态 Hook Contract 的长期跨包发现体验：是否提供稳定的人类可读 ID、目录页或依赖声明；V1 先以 `js-extension-points.user.*` 生成 ID + descriptor 发现为准。

## 14. 最小实现切片

如果评审通过，建议先按这个顺序落类型：

1. `packages/shared/src/json-schema.ts`：提取 Tool schema validator，工具注册继续通过测试。
2. `packages/extension-sdk/src/hooks.ts`：先只实现 observe 相关类型和 supported mode 校验；加入静态/动态 Contract、dormant Handler、detached client observe 类型。
3. Manifest 类型与 parser：增加 hook capabilities/contributions/grant、dynamicHookPoints、history.read；允许 Worker 的 Hook/History 贡献。
4. Server/Client/Worker Context 增加 `hooks` API；Server 增加 `history` API。
5. `agent-tool-approval.ts`：增加 approval request/decision 和 register options。
6. 插件 `shared/script-api.ts`：Record、脚本级 grant、动态 Hook Contract、activate(api) 类型。
7. TypeScript 编译夹具覆盖：
   - Manifest 静态/动态 Handler 与动态 Hook Contract；
   - Worker 异步 Hook API；
   - Server History API；
   - 脚本 Record、per-script capabilities 与动态 `define()`；
   - Tool approval 调用方；
   - JSON-only payload/result；
   - Client observe detached 调度不暴露作者 timeout。

这些类型冻结后，再进入 Kernel Hook Registry/Dispatcher 实现，避免运行时先长出一套与 SDK 不一致的接口。
