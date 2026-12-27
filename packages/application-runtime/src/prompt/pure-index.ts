export {
  DEFAULT_KEYWORD_SCAN_DEPTH,
  MAX_KEYWORD_REGEX_LENGTH,
  collectKeywordRegexPatterns,
  combineActivationGates,
  evaluateCondition,
  evaluatePromptActivation,
  isActivationCondition,
  isPromptActivation,
  keywordRegexKey,
  type ActivationCondition,
  type ActivationEvaluation,
  type ActivationFacts,
  type KeywordMatchMode,
  type KeywordRegexSpec,
  type KeywordSecondaryLogic,
  type PromptActivation,
} from './prompt-activation.js'

export {
  appendBuildEvidence,
  buildKeywordScanText,
  captureBuildEvidence,
  collectPromptKeywordRegexPatterns,
  compilePromptDataModel,
  emitObservedPromptBlocks,
  planPromptBlocks,
  recordMacroReads,
  recordPromptSources,
  type PromptBuildTrace,
  type PromptDataModel,
} from './prompt-build-pipeline.js'

export {
  cloneVariableRenderTrace,
  createVariableRenderContext,
  renderVariableMacros,
  type VariableDiagnostic,
  type VariableReadTrace,
  type VariableRenderContext,
  type VariableRenderTrace,
  type VariableSnapshot,
} from './variables.js'

export type {
  CompiledMessage,
  CompiledPrompt,
  PromptContribution,
  PromptFragment,
  PromptProviderRole,
  SourceNode,
} from './prompt-builder.js'

export type { ObservationBuild } from '../observability/types.js'
