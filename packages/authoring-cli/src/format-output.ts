import type { formatCliError } from './errors.js'

export type FormattedCliError = ReturnType<typeof formatCliError>

export type OutputMode = 'human' | 'json'

export type FormatOutputOptions = {
  command?: string
  color?: boolean
}

export function resolveOutputMode(flags: { json?: boolean; human?: boolean }, isTTY: boolean): OutputMode {
  if (flags.json) return 'json'
  if (flags.human) return 'human'
  return isTTY ? 'human' : 'json'
}

export function shouldUseColor(isTTY: boolean, env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.NO_COLOR !== undefined && env.NO_COLOR !== '') return false
  if (env.FORCE_COLOR !== undefined && env.FORCE_COLOR !== '0') return true
  if (env.TERM === 'dumb') return false
  return isTTY
}

type Style = {
  bold: (s: string) => string
  dim: (s: string) => string
  green: (s: string) => string
  red: (s: string) => string
  yellow: (s: string) => string
  cyan: (s: string) => string
}

function createStyle(color: boolean): Style {
  if (!color) {
    const id = (s: string) => s
    return { bold: id, dim: id, green: id, red: id, yellow: id, cyan: id }
  }
  return {
    bold: s => `\x1b[1m${s}\x1b[0m`,
    dim: s => `\x1b[2m${s}\x1b[0m`,
    green: s => `\x1b[32m${s}\x1b[0m`,
    red: s => `\x1b[31m${s}\x1b[0m`,
    yellow: s => `\x1b[33m${s}\x1b[0m`,
    cyan: s => `\x1b[36m${s}\x1b[0m`,
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function kvLine(style: Style, label: string, value: string | number | boolean | undefined | null): string | undefined {
  if (value === undefined || value === null || value === '') return undefined
  return `  ${style.dim(label.padEnd(14))} ${String(value)}`
}

function pushKv(lines: string[], style: Style, label: string, value: string | number | boolean | undefined | null) {
  const line = kvLine(style, label, value)
  if (line) lines.push(line)
}

function formatLintSingle(data: Record<string, unknown>, style: Style): string {
  const ok = data.ok === true
  const target = typeof data.target === 'string' ? data.target : ''
  const summary = isRecord(data.summary) ? data.summary : {}
  const errors = Number(summary.errors ?? 0)
  const warnings = Number(summary.warnings ?? 0)
  const issues = Array.isArray(data.diagnostics)
    ? data.diagnostics
    : Array.isArray(data.issues)
      ? data.issues
      : []

  const badge = ok ? style.green('✓') : style.red('✗')
  const title = ok ? style.bold('Lint passed') : style.bold('Lint failed')
  const counts = `${errors} error${errors === 1 ? '' : 's'}, ${warnings} warning${warnings === 1 ? '' : 's'}`
  const lines = [`${badge} ${title} ${style.dim(`(${counts})`)}`]
  pushKv(lines, style, 'Target', target)
  if (typeof data.kind === 'string') pushKv(lines, style, 'Kind', data.kind)

  if (issues.length > 0) {
    lines.push('')
    for (const raw of issues) {
      if (!isRecord(raw)) continue
      const sev = raw.severity === 'error'
        ? style.red('ERR')
        : raw.severity === 'warning'
          ? style.yellow('WRN')
          : style.dim('INF')
      const code = typeof raw.code === 'string' ? style.dim(`[${raw.code}]`) : ''
      const loc = typeof raw.path === 'string' && raw.path
        ? style.cyan(raw.path)
        : typeof raw.file === 'string' && raw.file
          ? style.cyan(raw.file)
          : ''
      const msg = typeof raw.message === 'string' ? raw.message : ''
      lines.push(`  ${sev} ${code}${loc ? ` ${loc}:` : ''} ${msg}`.trimEnd())
      if (typeof raw.hint === 'string' && raw.hint) {
        lines.push(`      ${style.dim(`hint: ${raw.hint}`)}`)
      }
    }
  }
  return lines.join('\n')
}

function formatLint(value: unknown, style: Style): string | undefined {
  if (!isRecord(value)) return undefined
  if (Array.isArray(value.results)) {
    return value.results
      .map(item => (isRecord(item) ? formatLintSingle(item, style) : String(item)))
      .join('\n\n')
  }
  if ('diagnostics' in value || 'issues' in value || 'summary' in value) {
    return formatLintSingle(value, style)
  }
  return undefined
}

function formatPack(data: Record<string, unknown>, style: Style): string {
  const kind = typeof data.kind === 'string' ? data.kind : 'package'
  const carrier = typeof data.carrier === 'string' ? ` (${data.carrier})` : ''
  const lines = [`${style.green('✓')} ${style.bold(`Packed ${kind}${carrier}`)}`]
  pushKv(lines, style, 'Package', data.packageId ? `${data.packageId}${data.version ? `@${data.version}` : ''}` : undefined)
  pushKv(lines, style, 'Display Name', typeof data.displayName === 'string' ? data.displayName : undefined)
  pushKv(lines, style, 'Output', typeof data.out === 'string' ? data.out : undefined)

  const stats: string[] = []
  if (typeof data.contextAssetCount === 'number') stats.push(`${data.contextAssetCount} worldbook/context`)
  if (typeof data.stateVariableCount === 'number') stats.push(`${data.stateVariableCount} state vars`)
  if (typeof data.ruleCount === 'number') stats.push(`${data.ruleCount} rules`)
  if (typeof data.scriptCount === 'number' && data.scriptCount > 0) stats.push(`${data.scriptCount} scripts`)
  if (typeof data.subExtensionCount === 'number' && data.subExtensionCount > 0) stats.push(`${data.subExtensionCount} sub-extensions`)
  if (stats.length > 0) pushKv(lines, style, 'Contents', stats.join(' · '))
  return lines.join('\n')
}

function formatImport(data: Record<string, unknown>, style: Style): string {
  const title = data.replaced === true
    ? 'Updated existing card in LoomStudio'
    : 'Imported card into LoomStudio'
  const lines = [`${style.green('✓')} ${style.bold(title)}`]
  pushKv(lines, style, 'Card', data.cardName ? `${data.cardName} (${data.cardId})` : String(data.cardId ?? ''))
  pushKv(lines, style, 'Mode', data.replaced === true ? 'in-place update' : 'new card')
  pushKv(lines, style, 'Endpoint', typeof data.endpoint === 'string' ? data.endpoint : undefined)
  pushKv(lines, style, 'Source', typeof data.source === 'string' ? `${data.source} (${data.sourceKind ?? 'file'})` : undefined)
  pushKv(lines, style, 'Dev Target', typeof data.boundDevTarget === 'string' ? data.boundDevTarget : undefined)
  return lines.join('\n')
}

function formatPush(data: Record<string, unknown>, style: Style): string {
  const ok = data.ok === true
  const badge = ok ? style.green('✓') : style.yellow('⚠')
  const title = ok ? 'Pushed dev target' : 'Push completed with action required'
  const lines = [`${badge} ${style.bold(title)}`]
  pushKv(lines, style, 'Endpoint', typeof data.endpoint === 'string' ? data.endpoint : undefined)
  if (isRecord(data.updatedCard)) {
    const version = data.updatedCard.version !== undefined ? ` (v${data.updatedCard.version})` : ''
    pushKv(lines, style, 'Card', `${data.updatedCard.cardId ?? data.devCardId ?? ''}${version}`)
    const media = Array.isArray(data.updatedCard.updatedMedia) ? data.updatedCard.updatedMedia : []
    if (media.length > 0) pushKv(lines, style, 'Media', media.join(', '))
  } else if (typeof data.devCardId === 'string') {
    pushKv(lines, style, 'Card', data.devCardId)
  }

  const applied = Array.isArray(data.appliedResources) ? data.appliedResources : []
  if (applied.length > 0) {
    pushKv(lines, style, 'Resources', `${applied.length} updated`)
  }
  const mounts = Array.isArray(data.refreshedScriptMounts) ? data.refreshedScriptMounts : []
  if (mounts.length > 0) {
    pushKv(lines, style, 'Scripts', `${mounts.length} mount${mounts.length === 1 ? '' : 's'} refreshed`)
  }
  const modules = Array.isArray(data.reloadedModules) ? data.reloadedModules : []
  if (modules.length > 0) {
    pushKv(lines, style, 'Modules', modules.map(m => (isRecord(m) ? `${m.packageId}/${m.moduleId}` : String(m))).join(', '))
  }
  const warnings = Array.isArray(data.warnings) ? data.warnings : []
  if (warnings.length > 0) {
    lines.push('')
    for (const warning of warnings) {
      lines.push(`  ${style.yellow('⚠')} ${String(warning)}`)
    }
  }
  return lines.join('\n')
}

function formatInit(data: Record<string, unknown>, style: Style): string {
  const lines = [`${style.green('✓')} ${style.bold(`Initialized ${data.template ?? 'project'}`)}`]
  pushKv(lines, style, 'Directory', typeof data.directory === 'string' ? data.directory : undefined)
  const files = Array.isArray(data.files) ? data.files : Array.isArray(data.createdFiles) ? data.createdFiles : []
  if (files.length > 0) {
    pushKv(lines, style, 'Files', `${files.length} created`)
    for (const file of files.slice(0, 12)) {
      lines.push(`    ${style.dim('•')} ${String(file)}`)
    }
    if (files.length > 12) {
      lines.push(`    ${style.dim(`... and ${files.length - 12} more`)}`)
    }
  }
  return lines.join('\n')
}

function formatInspect(data: Record<string, unknown>, style: Style): string {
  if (typeof data.runId === 'string') {
    const lines = [`${style.cyan('ℹ')} ${style.bold(`Run ${data.runId}`)}`]
    pushKv(lines, style, 'Status', typeof data.status === 'string' ? data.status : undefined)
    pushKv(lines, style, 'Endpoint', typeof data.endpoint === 'string' ? data.endpoint : undefined)
    if (isRecord(data.tokens)) {
      pushKv(lines, style, 'Tokens', JSON.stringify(data.tokens))
    }
    return lines.join('\n')
  }
  const kind = typeof data.kind === 'string' ? data.kind : 'target'
  const lines = [`${style.cyan('ℹ')} ${style.bold(`Inspect (${kind})`)}`]
  pushKv(lines, style, 'Target', typeof data.target === 'string' ? data.target : undefined)
  if (isRecord(data.card)) {
    pushKv(lines, style, 'Card', typeof data.card.name === 'string' ? data.card.name : undefined)
  }
  if (isRecord(data.summary)) {
    for (const [key, val] of Object.entries(data.summary)) {
      if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') {
        pushKv(lines, style, key, val)
      }
    }
  } else {
    for (const key of ['packageId', 'version', 'displayName', 'resourceId', 'resourceKind']) {
      const val = data[key]
      if (typeof val === 'string' || typeof val === 'number') pushKv(lines, style, key, val)
    }
  }
  return lines.join('\n')
}

function formatPreview(data: Record<string, unknown>, style: Style): string {
  const ok = data.ok !== false
  const badge = ok ? style.green('✓') : style.red('✗')
  const lines = [`${badge} ${style.bold('Preview')}`]
  pushKv(lines, style, 'Target', typeof data.target === 'string' ? data.target : undefined)
  if (typeof data.estimatedTokens === 'number') pushKv(lines, style, 'Est. Tokens', data.estimatedTokens)
  if (Array.isArray(data.messages)) pushKv(lines, style, 'Messages', data.messages.length)
  if (Array.isArray(data.cases)) {
    const passed = data.cases.filter(c => isRecord(c) && c.ok === true).length
    pushKv(lines, style, 'Cases', `${passed}/${data.cases.length} passed`)
    for (const c of data.cases) {
      if (!isRecord(c)) continue
      const icon = c.ok === true ? style.green('✓') : style.red('✗')
      lines.push(`    ${icon} ${String(c.name ?? c.id ?? 'case')}`)
    }
  }
  if (Array.isArray(data.warnings) && data.warnings.length > 0) {
    for (const w of data.warnings) lines.push(`  ${style.yellow('⚠')} ${String(w)}`)
  }
  return lines.join('\n')
}

function formatState(command: string, data: Record<string, unknown>, style: Style): string {
  const label = command === 'state-check'
    ? 'State schema valid'
    : command === 'state-build'
      ? 'State compiled'
      : 'State unpacked'
  const lines = [`${style.green('✓')} ${style.bold(label)}`]
  pushKv(lines, style, 'File', typeof data.file === 'string' ? data.file : typeof data.input === 'string' ? data.input : undefined)
  pushKv(lines, style, 'Output', typeof data.out === 'string' ? data.out : undefined)
  const parts: string[] = []
  if (typeof data.variables === 'number') parts.push(`${data.variables} variables`)
  if (typeof data.entityTypes === 'number') parts.push(`${data.entityTypes} entity types`)
  if (typeof data.entities === 'number') parts.push(`${data.entities} entities`)
  if (parts.length > 0) pushKv(lines, style, 'Summary', parts.join(' · '))
  return lines.join('\n')
}

function formatLogs(data: Record<string, unknown>, style: Style): string {
  const count = Number(data.count ?? 0)
  const records = Array.isArray(data.records) ? data.records : []
  const lines = [`${style.cyan('ℹ')} ${style.bold(`Logs (${count})`)}`]
  for (const raw of records) {
    if (!isRecord(raw)) continue
    const level = String(raw.level ?? 'info').toUpperCase().padEnd(5)
    const coloredLevel = level.startsWith('ERR') ? style.red(level) : level.startsWith('WRN') ? style.yellow(level) : style.dim(level)
    const time = typeof raw.timestamp === 'string' ? style.dim(raw.timestamp) : ''
    const msg = typeof raw.message === 'string' ? raw.message : JSON.stringify(raw)
    lines.push(`  ${coloredLevel} ${time} ${msg}`.trimEnd())
  }
  return lines.join('\n')
}

function formatGeneric(value: unknown, style: Style, indent = 0): string {
  const pad = ' '.repeat(indent)
  if (value === null || value === undefined) return `${pad}${style.dim('null')}`
  if (typeof value !== 'object') return `${pad}${String(value)}`
  if (Array.isArray(value)) {
    if (value.length === 0) return `${pad}${style.dim('(empty)')}`
    return value.map(item => {
      if (isRecord(item) || Array.isArray(item)) {
        return `${pad}${style.dim('•')}\n${formatGeneric(item, style, indent + 2)}`
      }
      return `${pad}${style.dim('•')} ${String(item)}`
    }).join('\n')
  }
  const entries = Object.entries(value)
  if (entries.length === 0) return `${pad}${style.dim('(empty)')}`
  const lines: string[] = []
  for (const [k, v] of entries) {
    if (v === undefined) continue
    if (isRecord(v)) {
      lines.push(`${pad}${style.bold(k)}:`)
      lines.push(formatGeneric(v, style, indent + 2))
    } else if (Array.isArray(v)) {
      if (v.length === 0) {
        lines.push(`${pad}${style.dim(k)}: ${style.dim('[]')}`)
      } else if (v.every(el => el === null || typeof el !== 'object')) {
        lines.push(`${pad}${style.dim(k)}: ${v.map(String).join(', ')}`)
      } else {
        lines.push(`${pad}${style.bold(k)} (${v.length}):`)
        lines.push(formatGeneric(v, style, indent + 2))
      }
    } else {
      lines.push(`${pad}${style.dim(k)}: ${String(v)}`)
    }
  }
  return lines.join('\n')
}

export function formatCliOutput(value: unknown, mode: OutputMode, options: FormatOutputOptions = {}): string {
  if (mode === 'json') {
    return JSON.stringify(value)
  }
  const style = createStyle(options.color ?? false)
  const cmd = options.command

  if (cmd === 'lint') {
    const formatted = formatLint(value, style)
    if (formatted) return formatted
  }
  if (isRecord(value)) {
    if (cmd === 'pack') return formatPack(value, style)
    if (cmd === 'import') return formatImport(value, style)
    if (cmd === 'push' || cmd === 'dev') return formatPush(value, style)
    if (cmd === 'init') return formatInit(value, style)
    if (cmd === 'inspect') return formatInspect(value, style)
    if (cmd === 'preview') return formatPreview(value, style)
    if (cmd === 'state-check' || cmd === 'state-build' || cmd === 'state-unpack') return formatState(cmd, value, style)
    if (cmd === 'logs') return formatLogs(value, style)
    if (cmd === 'unpack') {
      const lines = [`${style.green('✓')} ${style.bold(`Unpacked ${value.kind ?? 'resource'}`)}`]
      pushKv(lines, style, 'Input', typeof value.input === 'string' ? value.input : undefined)
      pushKv(lines, style, 'Output', typeof value.out === 'string' ? value.out : undefined)
      pushKv(lines, style, 'Package', typeof value.packageId === 'string' ? value.packageId : undefined)
      pushKv(lines, style, 'Card', typeof value.cardName === 'string' ? value.cardName : undefined)
      pushKv(lines, style, 'Resource', typeof value.resourceId === 'string' ? value.resourceId : undefined)
      return lines.join('\n')
    }
    if (cmd === 'check') {
      const lines = [`${style.green('✓')} ${style.bold('Check passed')}`]
      pushKv(lines, style, 'Directory', typeof value.directory === 'string' ? value.directory : undefined)
      pushKv(lines, style, 'Resource', typeof value.resourceId === 'string' ? value.resourceId : undefined)
      return lines.join('\n')
    }
    if (cmd === 'build') {
      const lines = [`${style.green('✓')} ${style.bold('Built resource')}`]
      pushKv(lines, style, 'Resource', typeof value.resourceId === 'string' ? `${value.resourceId} (${value.resourceKind ?? ''})` : undefined)
      pushKv(lines, style, 'Output', typeof value.out === 'string' ? value.out : undefined)
      return lines.join('\n')
    }
  }
  return formatGeneric(value, style)
}

export function formatCliErrorOutput(error: FormattedCliError, mode: OutputMode, color = false): string {
  if (mode === 'json') {
    return JSON.stringify({ error })
  }
  const style = createStyle(color)
  const codeTag = error.code ? ` ${style.dim(`[${error.code}]`)}` : ''
  return `${style.red('✗')} ${style.bold('Error')}${codeTag}: ${error.message}`
}
