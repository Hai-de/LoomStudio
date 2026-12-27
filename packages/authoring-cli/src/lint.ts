import { lstat, readdir, readFile } from 'node:fs/promises'
import { join, relative, resolve } from 'node:path'
import { parseExtensionManifest } from '@loom-studio/kernel/extension-host'
import type { AuthoringNode, AuthoringResource } from '@loom-studio/shared'
import { isLoomScriptFileName, parseLoomScriptSource } from '@loom-studio/shared/loom-scripts'
import { compileCardAuthoringDirectory } from './card-authoring.js'
import { loadResourceAuthoring } from './resource-authoring.js'
import { checkSimpleStateFile } from './state-authoring.js'

export const MAX_KEYWORD_REGEX_LENGTH = 256
const ENTRY_TOKEN_WARN_THRESHOLD = 1_500
const ALWAYS_ON_LORE_TOKEN_WARN_THRESHOLD = 8_000

const BUILTIN_MACROS = new Set([
  'User',
  'Char',
  'user',
  'char',
  'lastUserMessage',
  'lastCharMessage',
  'time',
  'date',
  'weekday',
  'idle_duration',
])

const BUILTIN_ANCHORS = new Set([
  '@chat.system',
  '@chat.history',
  '@chat.input',
  '@chat.tools',
  '@chat.lore',
  '@chat.state',
  '@chat.persona',
  '@chat.character',
  '@chat.example',
])

export type LintSeverity = 'error' | 'warning' | 'info'

export type LintDiagnostic = {
  ruleId: string
  severity: LintSeverity
  file: string
  location?: string
  message: string
  hint?: string
}

export type LintResult = {
  ok: boolean
  target: string
  summary: {
    errors: number
    warnings: number
    infos: number
  }
  diagnostics: LintDiagnostic[]
}

export type LintOptions = {
  strict?: boolean
}

export function estimateTokens(text: string): number {
  if (!text) return 0
  // Lightweight CJK-aware token heuristic (~1.5 chars/token for CJK, ~4 chars/token for Latin).
  let cjk = 0
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i)
    if (code >= 0x3000 && code <= 0x9fff) cjk += 1
  }
  const nonCjk = text.length - cjk
  return Math.ceil(cjk / 1.5 + nonCjk / 4)
}

function hasBacktrackingRisk(pattern: string): boolean {
  // Detect common catastrophic backtracking shapes: nested quantifiers such as (a+)+, (.*)*, (.+){2,}.
  return /\([^()]*[+*][^()]*\)[+*{]/.test(pattern) || /\(\?:[^()]*[+*][^()]*\)[+*{]/.test(pattern)
}

function collectNodes(node: AuthoringNode, out: AuthoringNode[] = []): AuthoringNode[] {
  out.push(node)
  for (const child of node.children ?? []) {
    collectNodes(child, out)
  }
  return out
}

function extractMacroReferences(text: string): string[] {
  const matches: string[] = []
  const regex = /\{\{\s*([A-Za-z_][A-Za-z0-9_.-]*)\s*\}\}/g
  let match: RegExpExecArray | null
  while ((match = regex.exec(text)) !== null) {
    if (match[1]) matches.push(match[1])
  }
  return matches
}

function lintResource(
  resource: AuthoringResource,
  resourceFile: string,
  diagnostics: LintDiagnostic[],
  manifest?: ReturnType<typeof parseExtensionManifest>,
): void {
  const nodes = collectNodes(resource.rootNode)
  const declaredAnchors = new Set<string>(BUILTIN_ANCHORS)
  for (const node of nodes) {
    if (node.kind === 'virtual' && typeof node.capabilities?.targetAnchorId === 'string') {
      declaredAnchors.add(node.capabilities.targetAnchorId)
    }
    if (typeof node.id === 'string' && node.id.startsWith('@')) {
      declaredAnchors.add(node.id)
    }
  }

  const declaredMacros = new Set<string>([
    ...BUILTIN_MACROS,
    ...Object.keys(resource.macros ?? {}),
    ...Object.keys(resource.macroOptions ?? {}),
  ])

  // 1. Check macro references & target anchors on entries
  for (const node of nodes) {
    if (node.kind !== 'entry') continue
    if (typeof node.body === 'string' && node.body.length > 0) {
      for (const macroName of extractMacroReferences(node.body)) {
        if (!declaredMacros.has(macroName)) {
          diagnostics.push({
            ruleId: 'preset.macro-reference-unknown',
            severity: 'warning',
            file: resourceFile,
            location: node.id,
            message: `Entry "${node.label}" references undeclared macro "{{${macroName}}}"`,
            hint: 'Declare the macro in macros.yaml or verify that a runtime script/extension provides it.',
          })
        }
      }
    }
    const targetAnchor = node.capabilities?.targetAnchorId
    if (resource.resourceKind === 'preset' && typeof targetAnchor === 'string' && !declaredAnchors.has(targetAnchor)) {
      diagnostics.push({
        ruleId: 'preset.anchor-target-missing',
        severity: 'error',
        file: resourceFile,
        location: node.id,
        message: `Entry "${node.label}" targets anchor "${targetAnchor}" which is not declared in composition.xml`,
        hint: `Add <Slot target="${targetAnchor}" /> to composition.xml or use a built-in @chat.* anchor.`,
      })
    }
  }

  // 2. Preset toolMounts checks
  if (resource.resourceKind === 'preset') {
    const manifestTools = new Set((manifest?.contributes?.agentTools ?? []).map(item => item.id))
    const manifestDeps = new Set((manifest?.dependencies ?? []).map(item => item.id))
    for (const [index, mount] of (resource.toolMounts ?? []).entries()) {
      const targetAnchor = mount.content?.targetAnchorId
      if (targetAnchor && !declaredAnchors.has(targetAnchor)) {
        diagnostics.push({
          ruleId: 'preset.anchor-target-missing',
          severity: 'error',
          file: resourceFile,
          location: `toolMounts[${index}].content.targetAnchorId`,
          message: `Tool mount #${index} targets anchor "${targetAnchor}" which is not declared in composition.xml`,
          hint: `Add <Slot target="${targetAnchor}" /> to composition.xml or use @chat.tools.`,
        })
      }
      if (manifest && mount.reference?.kind === 'package' && !manifestTools.has(mount.reference.contributionId)) {
        diagnostics.push({
          ruleId: 'preset.tool-mount-package-undeclared',
          severity: 'error',
          file: resourceFile,
          location: `toolMounts[${index}]`,
          message: `Package tool mount "${mount.reference.contributionId}" is not declared in manifest.contributes.agentTools`,
          hint: 'Declare the tool in manifest.json contributes.agentTools or change reference.kind.',
        })
      }
      if (manifest && mount.reference?.kind === 'external' && !manifestDeps.has(mount.reference.packageId)) {
        diagnostics.push({
          ruleId: 'preset.tool-mount-external-dep-missing',
          severity: 'error',
          file: resourceFile,
          location: `toolMounts[${index}]`,
          message: `External tool mount from "${mount.reference.packageId}" is missing from manifest.dependencies`,
          hint: `Add { "id": "${mount.reference.packageId}", "version": "*" } to manifest.json dependencies.`,
        })
      }
    }
  }

  // 3. Lore-specific checks: duplicate/shadowed keywords, regex length/backtracking, token budget
  if (resource.resourceKind === 'lore') {
    const seenKeywords = new Map<string, { original: string; entryId: string; entryLabel: string }>()
    let alwaysOnTokens = 0

    for (const node of nodes) {
      if (node.kind !== 'entry' || node.enabled === false) continue
      const tokens = estimateTokens(node.body ?? '')
      if (tokens > ENTRY_TOKEN_WARN_THRESHOLD) {
        diagnostics.push({
          ruleId: 'lore.token-budget-high',
          severity: 'warning',
          file: resourceFile,
          location: node.id,
          message: `Lore entry "${node.label}" is ~${tokens} tokens (threshold: ${ENTRY_TOKEN_WARN_THRESHOLD})`,
          hint: 'Consider splitting large Lore entries into focused keyword-triggered entries.',
        })
      }

      const caps = (node.capabilities ?? {}) as Record<string, unknown>
      const trigger = typeof caps.trigger === 'string' ? caps.trigger : undefined
      const rawKeywords = Array.isArray(caps.keywords) ? caps.keywords.filter((k): k is string => typeof k === 'string') : []
      const matchMode = typeof caps.matchMode === 'string' ? caps.matchMode : 'literal'
      const isAlways = trigger === 'always' || (trigger === undefined && rawKeywords.length === 0)
      if (isAlways) {
        alwaysOnTokens += tokens
      }

      for (const kw of rawKeywords) {
        if (matchMode === 'regex') {
          if (kw.length > MAX_KEYWORD_REGEX_LENGTH) {
            diagnostics.push({
              ruleId: 'lore.regex-too-long',
              severity: 'error',
              file: resourceFile,
              location: node.id,
              message: `Regex keyword in "${node.label}" exceeds ${MAX_KEYWORD_REGEX_LENGTH} characters (${kw.length})`,
              hint: 'Shorten the regular expression or split it into multiple literal keywords.',
            })
          }
          try {
            new RegExp(kw)
          } catch (error) {
            diagnostics.push({
              ruleId: 'lore.regex-invalid',
              severity: 'error',
              file: resourceFile,
              location: node.id,
              message: `Invalid regex keyword "${kw}" in "${node.label}": ${error instanceof Error ? error.message : String(error)}`,
            })
          }
          if (hasBacktrackingRisk(kw)) {
            diagnostics.push({
              ruleId: 'lore.regex-backtracking-risk',
              severity: 'warning',
              file: resourceFile,
              location: node.id,
              message: `Regex keyword "${kw}" in "${node.label}" contains nested quantifiers with catastrophic backtracking risk`,
              hint: 'Rewrite the pattern without nested quantifiers (e.g. avoid (a+)+ or (.*)*).',
            })
          }
        } else {
          const normalized = kw.trim().toLowerCase()
          if (!normalized) continue
          const prev = seenKeywords.get(normalized)
          if (prev) {
            const sameCase = prev.original === kw.trim()
            diagnostics.push({
              ruleId: sameCase ? 'lore.keyword-duplicate' : 'lore.keyword-shadowed',
              severity: 'warning',
              file: resourceFile,
              location: node.id,
              message: `Keyword "${kw}" in "${node.label}" ${sameCase ? 'duplicates' : 'case-shadows'} "${prev.original}" from "${prev.entryLabel}"`,
              hint: 'Consolidate overlapping triggers or add secondary keywords to narrow activation.',
            })
          } else {
            seenKeywords.set(normalized, { original: kw.trim(), entryId: node.id, entryLabel: node.label })
          }
        }
      }
    }

    if (alwaysOnTokens > ALWAYS_ON_LORE_TOKEN_WARN_THRESHOLD) {
      diagnostics.push({
        ruleId: 'lore.token-budget-high',
        severity: 'warning',
        file: resourceFile,
        message: `Total always-on Lore is ~${alwaysOnTokens} tokens (threshold: ${ALWAYS_ON_LORE_TOKEN_WARN_THRESHOLD})`,
        hint: 'Convert non-essential always-on entries to keyword or conditional triggers.',
      })
    }
  }
}

async function lintStateFile(stateFilePath: string, displayFile: string, diagnostics: LintDiagnostic[]): Promise<void> {
  let compiled: Awaited<ReturnType<typeof checkSimpleStateFile>>
  try {
    compiled = await checkSimpleStateFile(stateFilePath)
  } catch (error) {
    diagnostics.push({
      ruleId: 'schema.state-load',
      severity: 'error',
      file: displayFile,
      message: error instanceof Error ? error.message : String(error),
    })
    return
  }

  for (const template of compiled.stateTemplates) {
    if (!template.schema || Object.keys(template.schema).length === 0) continue
    validateValueAgainstSchema(template.initial, template.schema as Record<string, unknown>, template.label ?? template.id, displayFile, diagnostics)
  }
}

function validateValueAgainstSchema(
  value: unknown,
  schema: Record<string, unknown>,
  location: string,
  displayFile: string,
  diagnostics: LintDiagnostic[],
): void {
  if (Array.isArray(schema.enum)) {
    if (!schema.enum.includes(value)) {
      diagnostics.push({
        ruleId: 'state.rule-type-or-range-drift',
        severity: 'error',
        file: displayFile,
        location,
        message: `Initial value ${JSON.stringify(value)} for "${location}" is not in allowed enum [${schema.enum.map(v => JSON.stringify(v)).join(', ')}]`,
      })
    }
    return
  }

  const allowedTypes = Array.isArray(schema.type)
    ? schema.type.filter((t): t is string => typeof t === 'string')
    : typeof schema.type === 'string'
      ? [schema.type]
      : []

  if (allowedTypes.length > 0) {
    const matchesType = allowedTypes.some(expected => {
      if (expected === 'null') return value === null
      if (expected === 'array') return Array.isArray(value)
      if (expected === 'object') return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
      if (expected === 'integer') return typeof value === 'number' && Number.isInteger(value)
      return typeof value === expected
    })
    if (!matchesType) {
      diagnostics.push({
        ruleId: 'state.rule-type-or-range-drift',
        severity: 'error',
        file: displayFile,
        location,
        message: `Initial value ${JSON.stringify(value)} for "${location}" does not match expected type ${allowedTypes.join(' | ')}`,
      })
      return
    }
  }

  if (typeof value === 'number') {
    if (typeof schema.minimum === 'number' && value < schema.minimum) {
      diagnostics.push({
        ruleId: 'state.rule-type-or-range-drift',
        severity: 'error',
        file: displayFile,
        location,
        message: `Initial value ${value} for "${location}" is below minimum ${schema.minimum}`,
        hint: `Adjust initial.${location} to be >= ${schema.minimum} or widen the rule range.`,
      })
    }
    if (typeof schema.maximum === 'number' && value > schema.maximum) {
      diagnostics.push({
        ruleId: 'state.rule-type-or-range-drift',
        severity: 'error',
        file: displayFile,
        location,
        message: `Initial value ${value} for "${location}" exceeds maximum ${schema.maximum}`,
        hint: `Adjust initial.${location} to be <= ${schema.maximum} or widen the rule range.`,
      })
    }
  }

  if (typeof value === 'string' && typeof schema.minLength === 'number' && value.length < schema.minLength) {
    diagnostics.push({
      ruleId: 'state.rule-type-or-range-drift',
      severity: 'error',
      file: displayFile,
      location,
      message: `Initial value for "${location}" is shorter than minLength ${schema.minLength}`,
    })
  }

  if (value && typeof value === 'object' && !Array.isArray(value) && schema.properties && typeof schema.properties === 'object') {
    const record = value as Record<string, unknown>
    for (const [propKey, propSchema] of Object.entries(schema.properties as Record<string, unknown>)) {
      if (propSchema && typeof propSchema === 'object' && !Array.isArray(propSchema) && Object.hasOwn(record, propKey)) {
        validateValueAgainstSchema(record[propKey], propSchema as Record<string, unknown>, `${location}.${propKey}`, displayFile, diagnostics)
      }
    }
  }
}

async function findAuthoringDirectories(rootDir: string, currentDir = rootDir, depth = 0, out: string[] = []): Promise<string[]> {
  if (depth > 6) return out
  const entries = await readdir(currentDir, { withFileTypes: true })
  const hasResourceYaml = entries.some(entry => entry.isFile() && entry.name === 'resource.yaml')
  if (hasResourceYaml) {
    out.push(currentDir)
    return out
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    if (['node_modules', '.git', '.loom', 'dist', 'tests'].includes(entry.name)) continue
    await findAuthoringDirectories(rootDir, join(currentDir, entry.name), depth + 1, out)
  }
  return out
}

async function findStateYamlFiles(rootDir: string, currentDir = rootDir, depth = 0, out: string[] = []): Promise<string[]> {
  if (depth > 5) return out
  const entries = await readdir(currentDir, { withFileTypes: true })
  for (const entry of entries) {
    if (entry.isFile() && entry.name === 'state.yaml') {
      out.push(join(currentDir, entry.name))
    } else if (entry.isDirectory() && !['node_modules', '.git', '.loom', 'dist', 'tests'].includes(entry.name)) {
      await findStateYamlFiles(rootDir, join(currentDir, entry.name), depth + 1, out)
    }
  }
  return out
}

export async function lintAuthoringTarget(targetPath: string, options: LintOptions = {}): Promise<LintResult> {
  const resolved = resolve(targetPath)
  const diagnostics: LintDiagnostic[] = []
  const info = await lstat(resolved)

  if (info.isFile()) {
    if (resolved.endsWith('.yaml') || resolved.endsWith('.yml')) {
      await lintStateFile(resolved, resolved, diagnostics)
    } else {
      diagnostics.push({
        ruleId: 'cli.unsupported-target',
        severity: 'error',
        file: resolved,
        message: 'Lint target file must be a state.yaml file or an authoring/package directory',
      })
    }
  } else if (info.isDirectory()) {
    let manifest: ReturnType<typeof parseExtensionManifest> | undefined
    const manifestPath = join(resolved, 'manifest.json')
    try {
      const manifestStat = await lstat(manifestPath)
      if (manifestStat.isFile()) {
        const rawManifest = JSON.parse(await readFile(manifestPath, 'utf8')) as Record<string, unknown>
        // DA-01 guardrails before/alongside manifest validation
        if (rawManifest && typeof rawManifest === 'object' && rawManifest.kind === 'card') {
          if (Array.isArray(rawManifest.bundledDependencies) && rawManifest.bundledDependencies.length > 0) {
            diagnostics.push({
              ruleId: 'card.unsupported-top-level-bundled-deps',
              severity: 'error',
              file: 'manifest.json',
              location: 'bundledDependencies',
              message: 'kind: "card" does not yet wire top-level manifest.bundledDependencies during card import',
              hint: 'Place card-bundled sub-extensions under extensions/<name>/ so pack embeds them into character.json extensionPackages.',
            })
          }
          if (Array.isArray(rawManifest.modules) && rawManifest.modules.length > 0) {
            diagnostics.push({
              ruleId: 'card.unsupported-top-level-modules',
              severity: 'error',
              file: 'manifest.json',
              location: 'modules',
              message: 'kind: "card" does not execute top-level manifest.modules directly on card import',
              hint: 'Move renderer/runtime modules into a sub-extension under extensions/<name>/ or package as kind: "extension".',
            })
          }
        }
        try {
          manifest = parseExtensionManifest(rawManifest)
        } catch (error) {
          diagnostics.push({
            ruleId: 'schema.manifest-load',
            severity: 'error',
            file: 'manifest.json',
            message: error instanceof Error ? error.message : String(error),
          })
        }
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        diagnostics.push({
          ruleId: 'schema.manifest-load',
          severity: 'error',
          file: 'manifest.json',
          message: error instanceof Error ? error.message : String(error),
        })
      }
    }

    const resourceDirs = await findAuthoringDirectories(resolved)
    for (const dir of resourceDirs) {
      const displayFile = relative(resolved, join(dir, 'resource.yaml')) || 'resource.yaml'
      try {
        const resource = await loadResourceAuthoring(dir)
        lintResource(resource, displayFile, diagnostics, manifest)
      } catch (error) {
        diagnostics.push({
          ruleId: 'schema.resource-load',
          severity: 'error',
          file: displayFile,
          message: error instanceof Error ? error.message : String(error),
        })
      }
    }

    const stateFiles = await findStateYamlFiles(resolved)
    for (const file of stateFiles) {
      const displayFile = relative(resolved, file) || 'state.yaml'
      await lintStateFile(file, displayFile, diagnostics)
    }

    let hasCardAuthoring = false
    for (const candidate of [join(resolved, 'authoring', 'card', 'card.yaml'), join(resolved, 'card', 'card.yaml')]) {
      try {
        const st = await lstat(candidate)
        if (st.isFile()) {
          hasCardAuthoring = true
          break
        }
      } catch {
        // not present
      }
    }
    if (hasCardAuthoring) {
      try {
        const compiledCard = await compileCardAuthoringDirectory(resolved)
        for (const rule of compiledCard.rules) {
          try {
            new RegExp(rule.pattern, rule.flags ?? '')
          } catch (error) {
            diagnostics.push({
              ruleId: 'card.rule-regex-invalid',
              severity: 'error',
              file: 'authoring/rules',
              location: rule.name,
              message: `Invalid regex pattern in card rule "${rule.name}": ${error instanceof Error ? error.message : String(error)}`,
            })
          }
        }
      } catch (error) {
        diagnostics.push({
          ruleId: 'card.authoring-invalid',
          severity: 'error',
          file: 'authoring/card/card.yaml',
          message: error instanceof Error ? error.message : String(error),
        })
      }

      const scriptsDir = join(resolved, 'authoring', 'scripts')
      try {
        const st = await lstat(scriptsDir)
        if (st.isDirectory()) {
          const scriptEntries = (await readdir(scriptsDir, { withFileTypes: true }))
            .filter(entry => entry.isFile() && isLoomScriptFileName(entry.name))
          for (const entry of scriptEntries) {
            const relPath = relative(resolved, join(scriptsDir, entry.name))
            try {
              const source = await readFile(join(scriptsDir, entry.name), 'utf8')
              parseLoomScriptSource(source)
            } catch (error) {
              diagnostics.push({
                ruleId: 'card.script-invalid',
                severity: 'error',
                file: relPath,
                message: error instanceof Error ? error.message : String(error),
              })
            }
          }
        }
      } catch {
        // no scripts directory
      }
    }

    if (!manifest && resourceDirs.length === 0 && stateFiles.length === 0 && !hasCardAuthoring) {
      diagnostics.push({
        ruleId: 'cli.empty-target',
        severity: 'error',
        file: resolved,
        message: 'No manifest.json, resource.yaml, state.yaml, or card.yaml found in target directory',
      })
    }
  }

  const errors = diagnostics.filter(d => d.severity === 'error').length
  const warnings = diagnostics.filter(d => d.severity === 'warning').length
  const infos = diagnostics.filter(d => d.severity === 'info').length

  return {
    ok: options.strict ? errors === 0 && warnings === 0 : errors === 0,
    target: resolved,
    summary: { errors, warnings, infos },
    diagnostics,
  }
}
