import { execSync } from 'node:child_process'
import { lstat, readdir, readFile } from 'node:fs/promises'
import { join, relative, resolve } from 'node:path'
import { parseDocument } from 'yaml'
import { wrapPackageZip } from '@loom-studio/kernel/platform'
import { ValidationCliError } from './errors.js'

export type SubExtensionBuildEntry = {
  name: string
  dir: string
  buildCommand?: string
  distDir?: string
}

export type LoomBuildConfig = {
  subExtensions: SubExtensionBuildEntry[]
}

export type EmbeddedSubExtensionPackage = {
  packageId: string
  version?: string
  displayName?: string
  zipBase64: string
}

async function exists(path: string): Promise<boolean> {
  try {
    await lstat(path)
    return true
  } catch {
    return false
  }
}

export function parseLoomBuildConfigYaml(text: string, sourcePath = 'loom.build.yaml'): LoomBuildConfig {
  const doc = parseDocument(text, { schema: 'core', uniqueKeys: true })
  if (doc.errors.length || doc.warnings.length) {
    throw new ValidationCliError(
      `${sourcePath}: ${[...doc.errors, ...doc.warnings].map(e => e.message).join('; ')}`,
      'build_config.invalid_yaml',
    )
  }
  const raw = doc.toJS({ maxAliasCount: 0 })
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ValidationCliError(`${sourcePath}: Expected a YAML object`, 'build_config.invalid_schema')
  }
  const obj = raw as Record<string, unknown>
  const rawExts = obj.subExtensions ?? obj.extensions ?? []
  if (!Array.isArray(rawExts)) {
    throw new ValidationCliError(`${sourcePath}: "subExtensions" must be an array`, 'build_config.invalid_sub_extensions')
  }
  const subExtensions: SubExtensionBuildEntry[] = rawExts.map((item, idx) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new ValidationCliError(`${sourcePath}: subExtensions[${idx}] must be an object`, 'build_config.invalid_entry')
    }
    const e = item as Record<string, unknown>
    if (typeof e.name !== 'string' || !e.name.trim()) {
      throw new ValidationCliError(`${sourcePath}: subExtensions[${idx}].name is required`, 'build_config.missing_name')
    }
    return {
      name: e.name.trim(),
      dir: typeof e.dir === 'string' && e.dir.trim() ? e.dir.trim() : `extensions/${e.name.trim()}`,
      ...(typeof e.buildCommand === 'string' && e.buildCommand.trim() ? { buildCommand: e.buildCommand.trim() } : {}),
      ...(typeof e.distDir === 'string' && e.distDir.trim() ? { distDir: e.distDir.trim() } : {}),
    }
  })

  return { subExtensions }
}

export async function loadLoomBuildConfig(projectDirectory: string): Promise<LoomBuildConfig | undefined> {
  const configPath = join(resolve(projectDirectory), 'loom.build.yaml')
  if (!(await exists(configPath))) return undefined
  return parseLoomBuildConfigYaml(await readFile(configPath, 'utf8'), configPath)
}

async function collectFilesRecursive(rootDir: string): Promise<Map<string, Uint8Array>> {
  const files = new Map<string, Uint8Array>()
  const visit = async (currentDir: string) => {
    const entries = await readdir(currentDir, { withFileTypes: true })
    for (const entry of entries) {
      const fullPath = join(currentDir, entry.name)
      if (entry.isSymbolicLink()) continue
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules' || entry.name === '.git') continue
        await visit(fullPath)
      } else if (entry.isFile()) {
        const rel = relative(rootDir, fullPath).replace(/\\/g, '/')
        files.set(rel, new Uint8Array(await readFile(fullPath)))
      }
    }
  }
  await visit(rootDir)
  return files
}

/**
 * Build (optional) and package sub-extensions under extensions/<name>/ into self-contained .zip blobs
 * ready to embed in character.json's extensionPackages (never sharing host React or running host npm install).
 */
export async function buildAndBundleSubExtensions(
  projectDirectory: string,
  options?: { runBuildCommands?: boolean },
): Promise<EmbeddedSubExtensionPackage[]> {
  const rootDir = resolve(projectDirectory)
  const config = await loadLoomBuildConfig(rootDir)
  const entries: SubExtensionBuildEntry[] = []

  if (config) {
    entries.push(...config.subExtensions)
  } else {
    const extensionsRoot = join(rootDir, 'extensions')
    if (await exists(extensionsRoot)) {
      const dirs = await readdir(extensionsRoot, { withFileTypes: true })
      for (const dir of dirs) {
        if (dir.isDirectory()) {
          entries.push({ name: dir.name, dir: `extensions/${dir.name}` })
        }
      }
    }
  }

  const embedded: EmbeddedSubExtensionPackage[] = []
  for (const entry of entries) {
    const extDir = resolve(rootDir, entry.dir)
    if (!(await exists(extDir))) {
      throw new ValidationCliError(`Sub-extension directory not found: ${extDir}`, 'build_config.missing_dir')
    }
    if (entry.buildCommand && options?.runBuildCommands !== false) {
      execSync(entry.buildCommand, { cwd: extDir, stdio: 'pipe' })
    }
    const distDir = resolve(extDir, entry.distDir ?? 'dist')
    const bundleRoot = (await exists(distDir)) ? distDir : extDir
    const files = await collectFilesRecursive(bundleRoot)

    // Ensure manifest.json is present in the sub-extension zip
    let manifestJson: Record<string, unknown> = {}
    const manifestInDist = files.get('manifest.json')
    if (manifestInDist) {
      manifestJson = JSON.parse(new TextDecoder().decode(manifestInDist)) as Record<string, unknown>
    } else if (await exists(join(extDir, 'manifest.json'))) {
      const rawBytes = new Uint8Array(await readFile(join(extDir, 'manifest.json')))
      files.set('manifest.json', rawBytes)
      manifestJson = JSON.parse(new TextDecoder().decode(rawBytes)) as Record<string, unknown>
    }

    const zipBytes = wrapPackageZip(Object.fromEntries(files.entries()))
    const packageId = (typeof manifestJson.id === 'string' && manifestJson.id.trim()) || entry.name
    embedded.push({
      packageId,
      ...(typeof manifestJson.version === 'string' ? { version: manifestJson.version } : {}),
      ...(typeof manifestJson.displayName === 'string' ? { displayName: manifestJson.displayName } : {}),
      zipBase64: Buffer.from(zipBytes).toString('base64'),
    })
  }

  return embedded
}
