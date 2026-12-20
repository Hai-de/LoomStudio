import { parseDocument, stringify } from 'yaml'
import {
  canonicalMacroName,
  isReservedMacroName,
  isValidMacroName,
  type MacroDefaultLabels,
  type MacroOption,
  type MacroOptions,
} from '@loom-studio/shared'

const decoder = new TextDecoder('utf-8', { fatal: true })
export const MACRO_INLINE_MAX_LENGTH = 80
export const MACROS_MANIFEST_PATH = 'macros.yaml'
export const MACROS_DIRECTORY_PREFIX = 'macros/'

type ObjectValue = Record<string, unknown>

export type AuthoringMacroBundle = {
  macros?: Record<string, string>
  macroOptions?: MacroOptions
  macroDefaultLabels?: MacroDefaultLabels
}

function fail(path: string, message: string): never {
  throw new Error(`${path}: ${message}`)
}

function isPlainObject(value: unknown): value is ObjectValue {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function encodeMacroSegment(value: string): string {
  // Keep ordinary Unicode readable while making path separators and reserved characters unambiguous.
  // eslint-disable-next-line no-control-regex -- Control characters are intentionally percent-encoded in paths.
  return value.replace(/[%./\\:*?"<>|\u0000-\u001f]/g, char => encodeURIComponent(char).replace(/\./g, '%2E'))
}

export function shouldInlineMacroValue(value: string): boolean {
  return !value.includes('\n') && !value.includes('\r') && value.length <= MACRO_INLINE_MAX_LENGTH
}

function normalizeMacroFilePath(rawFile: unknown, contextPath: string): string {
  if (typeof rawFile !== 'string' || !rawFile.trim()) {
    fail(contextPath, 'Macro file reference must be a non-empty string path')
  }
  const normalized = rawFile.trim().replace(/^\.\//, '')
  if (
    !normalized
    || normalized.startsWith('/')
    || normalized.includes('\\')
    || normalized.includes(':')
    || normalized.split('/').some(part => !part || part === '.' || part === '..')
  ) {
    fail(contextPath, `Unsafe macro file path: ${rawFile}`)
  }
  if (!normalized.startsWith(MACROS_DIRECTORY_PREFIX)) {
    fail(contextPath, `Macro file path must reside under ${MACROS_DIRECTORY_PREFIX}: ${rawFile}`)
  }
  return normalized
}

function readRawMacroFile(
  files: ReadonlyMap<string, Uint8Array>,
  used: Set<string>,
  rawFile: unknown,
  contextPath: string,
): string {
  const path = normalizeMacroFilePath(rawFile, contextPath)
  const bytes = files.get(path)
  if (!bytes) fail(contextPath, `Referenced macro file not found: ${path}`)
  used.add(path)
  try {
    return decoder.decode(bytes)
  } catch {
    fail(path, 'Expected UTF-8 text in macro file')
  }
}

function resolveValueOrFile(
  entry: ObjectValue,
  files: ReadonlyMap<string, Uint8Array>,
  used: Set<string>,
  contextPath: string,
): string {
  const hasValue = 'value' in entry
  const hasFile = 'file' in entry
  if (hasValue && hasFile) {
    fail(contextPath, 'Cannot declare both "value" and "file" on the same macro entry')
  }
  if (!hasValue && !hasFile) {
    fail(contextPath, 'Macro entry must declare either "value" or "file"')
  }
  if (hasFile) {
    return readRawMacroFile(files, used, entry.file, `${contextPath}.file`)
  }
  if (typeof entry.value !== 'string') {
    fail(
      `${contextPath}.value`,
      `Macro value must be a string (got ${typeof entry.value}). Quote YAML scalars like "${String(entry.value)}" to prevent implicit type conversion.`,
    )
  }
  return entry.value
}

function assertAllowedKeys(entry: ObjectValue, allowed: readonly string[], contextPath: string): void {
  for (const key of Object.keys(entry)) {
    if (!allowed.includes(key)) {
      fail(contextPath, `Unsupported field "${key}" in macros.yaml`)
    }
  }
}

function setOwn<T>(target: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(target, key, {
    configurable: true,
    enumerable: true,
    writable: true,
    value,
  })
}

function indexByCanonical<T>(record: Record<string, T>, fieldName: string): Map<string, { name: string; value: T }> {
  const map = new Map<string, { name: string; value: T }>()
  for (const [name, value] of Object.entries(record)) {
    if (!isValidMacroName(name) || isReservedMacroName(name)) {
      fail(MACROS_MANIFEST_PATH, `Invalid or reserved macro name in ${fieldName}: ${name}`)
    }
    const key = canonicalMacroName(name)
    const existing = map.get(key)
    if (existing) {
      fail(MACROS_MANIFEST_PATH, `Duplicate macro name "${name}" in ${fieldName} (conflicts with "${existing.name}")`)
    }
    map.set(key, { name, value })
  }
  return map
}

/**
 * Project macros, multi-option choices, and default labels into `macros.yaml` + raw `macros/*.md` files.
 * Short single-line values (<= 80 chars) stay inline in `macros.yaml`; multi-line or long values are
 * written as raw UTF-8 `.md` files with zero YAML frontmatter.
 */
export function projectMacrosAuthoring(input: AuthoringMacroBundle): Map<string, string> {
  const files = new Map<string, string>()
  const macrosByKey = indexByCanonical(input.macros ?? {}, 'macros')
  const optionsByKey = indexByCanonical(input.macroOptions ?? {}, 'macroOptions')
  const labelsByKey = indexByCanonical(input.macroDefaultLabels ?? {}, 'macroDefaultLabels')

  const orderedEntries: Array<{ key: string; name: string }> = []
  const seenCanonical = new Set<string>()
  const addCanonical = (key: string, name: string) => {
    if (seenCanonical.has(key)) return
    seenCanonical.add(key)
    orderedEntries.push({ key, name })
  }

  for (const [key, entry] of macrosByKey) addCanonical(key, entry.name)
  for (const [key, entry] of optionsByKey) addCanonical(key, entry.name)
  for (const [key, entry] of labelsByKey) addCanonical(key, entry.name)

  if (orderedEntries.length === 0) return files

  const manifest: Record<string, unknown> = {}
  const usedPaths = new Set<string>()
  const putUniqueFile = (preferredPath: string, content: string): string => {
    let candidate = preferredPath
    let suffix = 2
    while (usedPaths.has(candidate)) {
      const dot = preferredPath.lastIndexOf('.')
      candidate = dot > 0
        ? `${preferredPath.slice(0, dot)}-${suffix}${preferredPath.slice(dot)}`
        : `${preferredPath}-${suffix}`
      suffix += 1
    }
    usedPaths.add(candidate)
    files.set(candidate, content)
    return `./${candidate}`
  }

  for (const { key, name } of orderedEntries) {
    const macroEntry = macrosByKey.get(key)
    const defaultValue = macroEntry?.value
    const options = optionsByKey.get(key)?.value ?? []
    const defaultLabel = labelsByKey.get(key)?.value
    const encodedName = encodeMacroSegment(name)

    // Skip orphan label or empty-options entry when there is neither a default value nor any options.
    if (defaultValue === undefined && options.length === 0) continue

    if (options.length === 0 && defaultLabel === undefined) {
      const value = defaultValue!
      if (shouldInlineMacroValue(value)) {
        setOwn(manifest, name, value)
      } else {
        const fileRef = putUniqueFile(`${MACROS_DIRECTORY_PREFIX}${encodedName}.md`, value)
        setOwn(manifest, name, { file: fileRef })
      }
      continue
    }

    const entry: Record<string, unknown> = {}
    if (defaultValue !== undefined) {
      if (defaultLabel !== undefined) {
        if (shouldInlineMacroValue(defaultValue)) {
          entry.default = { label: defaultLabel, value: defaultValue }
        } else {
          const fileRef = putUniqueFile(`${MACROS_DIRECTORY_PREFIX}${encodedName}/default.md`, defaultValue)
          entry.default = { label: defaultLabel, file: fileRef }
        }
      } else if (shouldInlineMacroValue(defaultValue)) {
        entry.default = defaultValue
      } else {
        const fileRef = putUniqueFile(`${MACROS_DIRECTORY_PREFIX}${encodedName}/default.md`, defaultValue)
        entry.default = { file: fileRef }
      }
    }

    if (options.length > 0) {
      entry.options = options.map(option => {
        if (shouldInlineMacroValue(option.value)) {
          return { id: option.id, label: option.label, value: option.value }
        }
        const optionSlug = `${encodeMacroSegment(option.id)}-${encodeMacroSegment(option.label)}`
        const fileRef = putUniqueFile(`${MACROS_DIRECTORY_PREFIX}${encodedName}/${optionSlug}.md`, option.value)
        return { id: option.id, label: option.label, file: fileRef }
      })
    }

    setOwn(manifest, name, entry)
  }

  if (Object.keys(manifest).length === 0) return files
  files.set(MACROS_MANIFEST_PATH, stringify(manifest))
  return files
}

/**
 * Restore macros, options, and default labels from `macros.yaml` + referenced raw `macros/*.md` files.
 * Marks `macros.yaml` and every consumed `macros/*.md` path in `used`, so unreferenced orphan files
 * under `macros/` are rejected by the caller's unconsumed-file check.
 */
export function restoreMacrosAuthoring(
  files: ReadonlyMap<string, Uint8Array>,
  used: Set<string>,
): AuthoringMacroBundle {
  const bytes = files.get(MACROS_MANIFEST_PATH)
  if (!bytes) fail(MACROS_MANIFEST_PATH, 'Missing macros.yaml manifest')
  used.add(MACROS_MANIFEST_PATH)

  let text: string
  try {
    text = decoder.decode(bytes)
  } catch {
    fail(MACROS_MANIFEST_PATH, 'Expected UTF-8 text')
  }

  const document = parseDocument(text, { schema: 'core', uniqueKeys: true })
  if (document.errors.length || document.warnings.length) {
    fail(MACROS_MANIFEST_PATH, [...document.errors, ...document.warnings].map(issue => issue.message).join('; '))
  }
  let parsed: unknown
  try {
    parsed = document.toJS({ maxAliasCount: 0 })
  } catch (error) {
    fail(MACROS_MANIFEST_PATH, String(error))
  }
  if (parsed === null || parsed === undefined) return {}
  if (!isPlainObject(parsed)) fail(MACROS_MANIFEST_PATH, 'Expected a YAML object mapping macro names to definitions')

  const macros: Record<string, string> = {}
  const macroOptions: MacroOptions = {}
  const macroDefaultLabels: MacroDefaultLabels = {}
  const seenCanonical = new Map<string, string>()

  for (const [name, rawEntry] of Object.entries(parsed)) {
    const entryPath = `${MACROS_MANIFEST_PATH}/${name}`
    if (!isValidMacroName(name)) fail(entryPath, `Invalid macro name: ${name}`)
    if (isReservedMacroName(name)) fail(entryPath, `Macro name "${name}" is reserved by the runtime`)
    const key = canonicalMacroName(name)
    const previous = seenCanonical.get(key)
    if (previous) fail(entryPath, `Duplicate macro name "${name}" (case-insensitive conflict with "${previous}")`)
    seenCanonical.set(key, name)

    if (typeof rawEntry === 'string') {
      setOwn(macros, name, rawEntry)
      continue
    }

    if (!isPlainObject(rawEntry)) {
      fail(
        entryPath,
        `Macro value must be a string or an object (got ${Array.isArray(rawEntry) ? 'array' : typeof rawEntry}). Quote YAML scalars like "${String(rawEntry)}" to prevent implicit type conversion.`,
      )
    }

    assertAllowedKeys(rawEntry, ['value', 'file', 'default', 'options'], entryPath)
    const hasSingleKeys = 'value' in rawEntry || 'file' in rawEntry
    const hasMultiKeys = 'default' in rawEntry || 'options' in rawEntry

    if (hasSingleKeys && hasMultiKeys) {
      fail(entryPath, 'Cannot mix single-value ("value"/"file") and multi-option ("default"/"options") fields')
    }
    if (!hasSingleKeys && !hasMultiKeys) {
      fail(entryPath, 'Macro object must define "value", "file", "default", or "options"')
    }

    if (hasSingleKeys) {
      setOwn(macros, name, resolveValueOrFile(rawEntry, files, used, entryPath))
      continue
    }

    if ('default' in rawEntry) {
      const rawDefault = rawEntry.default
      const defaultPath = `${entryPath}.default`
      if (typeof rawDefault === 'string') {
        setOwn(macros, name, rawDefault)
      } else if (isPlainObject(rawDefault)) {
        assertAllowedKeys(rawDefault, ['label', 'value', 'file'], defaultPath)
        if ('label' in rawDefault && rawDefault.label !== undefined) {
          if (typeof rawDefault.label !== 'string' || !rawDefault.label.trim()) {
            fail(`${defaultPath}.label`, 'Default macro label must be a non-empty string')
          }
          setOwn(macroDefaultLabels, name, rawDefault.label.trim())
        }
        setOwn(macros, name, resolveValueOrFile(rawDefault, files, used, defaultPath))
      } else {
        fail(
          defaultPath,
          `Macro default must be a string or an object (got ${Array.isArray(rawDefault) ? 'array' : typeof rawDefault}). Quote YAML scalars like "${String(rawDefault)}" to prevent implicit type conversion.`,
        )
      }
    }

    if ('options' in rawEntry) {
      const rawOptions = rawEntry.options
      const optionsPath = `${entryPath}.options`
      if (!Array.isArray(rawOptions)) fail(optionsPath, 'Macro options must be a YAML array')
      const seenOptionIds = new Set<string>()
      const parsedOptions: MacroOption[] = rawOptions.map((item, index) => {
        const optionPath = `${optionsPath}[${index}]`
        if (!isPlainObject(item)) fail(optionPath, 'Each macro option must be an object')
        assertAllowedKeys(item, ['id', 'label', 'value', 'file'], optionPath)
        if (typeof item.id !== 'string' || !item.id.trim()) {
          fail(`${optionPath}.id`, 'Macro option id must be a non-empty string')
        }
        const id = item.id.trim()
        if (seenOptionIds.has(id)) {
          fail(`${optionPath}.id`, `Duplicate macro option id "${id}" in macro "${name}"`)
        }
        seenOptionIds.add(id)
        if (typeof item.label !== 'string' || !item.label.trim()) {
          fail(`${optionPath}.label`, 'Macro option label must be a non-empty string')
        }
        const value = resolveValueOrFile(item, files, used, optionPath)
        return { id, label: item.label.trim(), value }
      })
      if (parsedOptions.length > 0) {
        setOwn(macroOptions, name, parsedOptions)
      }
    }
  }

  return {
    ...(Object.keys(macros).length > 0 ? { macros } : {}),
    ...(Object.keys(macroOptions).length > 0 ? { macroOptions } : {}),
    ...(Object.keys(macroDefaultLabels).length > 0 ? { macroDefaultLabels } : {}),
  }
}
