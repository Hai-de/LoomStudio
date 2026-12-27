export {
  loadResourceAuthoring,
  projectResourceAuthoring,
  restoreResourceAuthoring,
  writeResourceAuthoring,
} from './resource-authoring.js'
export {
  projectPresetComposition,
  restorePresetComposition,
} from './preset-composition.js'
export {
  buildPromptResourceFile,
  compilePromptResourceArtifact,
  unpackPromptResourceArtifact,
  unpackPromptResourceFile,
  type CompiledPromptResourceArtifact,
  type CompilePromptResourceResult,
  type UnpackPromptResourceOptions,
} from './artifact-codec.js'
export {
  isCardProjectDirectory,
  isUnifiedPackageCarrierBytes,
  packCardPackageV3,
  packPromptResourcePackageV3,
  restorePresetContributionMounts,
  serializePresetContributionMounts,
  unpackUnifiedPackageV3File,
  type PackCardPackageV3Options,
  type PackCardPackageV3Result,
  type PackPromptResourceV3Options,
  type PackPromptResourceV3Result,
  type UnpackUnifiedPackageV3Options,
  type UnpackUnifiedPackageV3Result,
} from './package-v3.js'
export {
  MACRO_INLINE_MAX_LENGTH,
  MACROS_DIRECTORY_PREFIX,
  MACROS_MANIFEST_PATH,
  projectMacrosAuthoring,
  restoreMacrosAuthoring,
  shouldInlineMacroValue,
  type AuthoringMacroBundle,
} from './macro-authoring.js'
export {
  buildSimpleStateFile,
  checkSimpleStateFile,
  formatSimpleStateYaml,
  parseSimpleStateYaml,
  unpackSimpleStateFile,
  type CompiledSimpleStateYaml,
} from './state-authoring.js'
export {
  AuthoringCliError,
  EXIT_CODE,
  SyncConflictCliError,
  ValidationCliError,
  formatCliError,
  resolveCliExitCode,
  type ExitCode,
} from './errors.js'
export {
  connectStudioClient,
  validateLoopbackEndpoint,
  type StudioRpcClient,
} from './studio-client.js'
export {
  MAX_KEYWORD_REGEX_LENGTH,
  estimateTokens,
  lintAuthoringTarget,
  type LintDiagnostic,
  type LintOptions,
  type LintResult,
  type LintSeverity,
} from './lint.js'
export {
  inspectAuthoringOffline,
  inspectRunOnline,
  type InspectOfflineResult,
  type InspectResourceSummary,
} from './inspect.js'
export {
  createStudioPromptMatrixBackend,
  loadPromptMatrixFile,
  parsePromptMatrixYaml,
  runPromptMatrix,
  type PromptMatrixBackend,
  type PromptMatrixCase,
  type PromptMatrixCaseResult,
  type PromptMatrixDiff,
  type PromptMatrixRunResult,
  type PromptMatrixSpec,
} from './prompt-matrix.js'
export {
  loadOfflinePreviewCasesFile,
  parseOfflinePreviewCasesYaml,
  previewAuthoringOffline,
  runOfflinePreviewCases,
  type OfflinePreviewActivationSummary,
  type OfflinePreviewBatchResult,
  type OfflinePreviewCase,
  type OfflinePreviewCaseResult,
  type OfflinePreviewInput,
  type OfflinePreviewResult,
} from './preview-offline.js'
export {
  buildChaosScenario,
  buildKeepTimelineUrl,
  createStudioScenarioBackend,
  loadScenarioFile,
  parseScenarioYaml,
  runScenario,
  type ScenarioFakeStep,
  type ScenarioRunResult,
  type ScenarioRunnerBackend,
  type ScenarioSeedMessage,
  type ScenarioSetup,
  type ScenarioSpec,
  type ScenarioTurnResult,
  type ScenarioTurnSpec,
} from './scenario-runner.js'
export {
  runDebugControl,
  type DebugControlAction,
} from './debug-control.js'
export {
  compileCardAuthoringDirectory,
  writeCardAuthoringDirectory,
  type CardOpeningEntry,
  type CardOpeningSpec,
  type CardRuleSpec,
  type CompiledCardAuthoring,
} from './card-authoring.js'
export {
  buildAndBundleSubExtensions,
  loadLoomBuildConfig,
  parseLoomBuildConfigYaml,
  type EmbeddedSubExtensionPackage,
  type LoomBuildConfig,
  type SubExtensionBuildEntry,
} from './build-config.js'
export {
  classifyExtensionChanges,
  createStudioDevLoopBackend,
  devTargetPath,
  hashFileSha256,
  pushDevTarget,
  readDevTarget,
  watchDevLoop,
  writeDevTarget,
  type DevExtensionTarget,
  type DevLoopBackend,
  type DevPushResult,
  type DevResourceBinding,
  type DevTargetBinding,
  type DevTargetKind,
  type ExtensionChangeClassification,
  type PushDevOptions,
  type WatchDevOptions,
} from './dev-loop.js'
export {
  INIT_TEMPLATES,
  initAuthoringProject,
  type InitProjectOptions,
  type InitProjectResult,
  type InitTemplateName,
} from './init.js'
export {
  packExtensionDirectory,
  type PackExtensionResult,
} from './ext-pack.js'
export {
  createStudioCardImportBackend,
  importCardTarget,
  type CardImportBackend,
  type ImportCardTargetOptions,
  type ImportCardTargetResult,
} from './card-import.js'
