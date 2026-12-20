export { createAiGateway, listOpenAICompatibleModels } from './gateway.js'
export {
  createAiGatewayCapabilityRegistry,
  registerOfficialFakeAiProvider,
} from './capability-registry.js'
export { createProfiledAiGateway, createProfiledRun } from './profiled-gateway.js'
export {
  createFakeDebugController,
  createOfficialFakeChatCompletion,
  officialFakeModelId,
  type FakeDebugController,
  type FakeDebugMetadata,
  type FakeExecuteChatInput,
  type FakeExecuteChatResult,
  type FakeExecutionSnapshot,
  type FakeExecutionStatus,
  type FakePauseReason,
  type FakeScenarioAssertion,
  type FakeScenarioDefinition,
  type FakeScenarioStep,
  type FakeScenarioToolCall,
} from './fake-provider.js'
export { parseProviderOptions } from './provider-options.js'
export { createOfficialProviderAdapterRegistry } from './provider-registry.js'
export type {
  AiGatewayCapabilityDefinition,
  AiGatewayCapabilityHandler,
  AiGatewayCapabilityRegistry,
  AiGatewayInvocationCaller,
  AiGatewayInvocationContext,
  AiGatewayFieldDefinition,
  AiGatewayFieldType,
  AiGatewayInvokeInput,
  AiGatewayInvokeResult,
  AiGatewayRegisteredInvokeInput,
  AiGatewayProviderDefinition,
  AiGatewayProviderRegistration,
  AiGatewayProviderRegistrationHandle,
  AiGatewayRegistrationOwner,
  RegisteredAiGatewayProvider,
} from './capability-registry.js'
export type {
  AiGatewayCredentialScope,
  ProfiledAiGateway,
  ResolvedAiCapabilityProfile,
} from './profiled-gateway.js'
export type {
  AiFunctionTool,
  AiGatewayRequest,
  AiGatewayResult,
  AiProviderConfig,
  AiProviderKind,
  AiToolChoice,
  AiGatewayError,
  AiGatewayEvent,
  AiGatewayRun,
  AiGatewayRunState,
  AiGatewayUsage,
  ProviderAccountSchema,
  ProviderAdapterRegistry,
  ProviderModelCapability,
  ResolvedProviderAdapter,
} from './types.js'
export { estimateRequestTokens, type RequestTokenEstimate } from './token-estimate.js'
