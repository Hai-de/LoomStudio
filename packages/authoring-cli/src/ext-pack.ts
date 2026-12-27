import { lstat, mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { wrapPackageZip } from '@loom-studio/kernel/platform'
import { ValidationCliError } from './errors.js'

export type PackExtensionResult = {
  sourceDirectory: string
  out: string
  packageId: string
  version: string
  fileCount: number
  bytes: number
}

const SKIP_DIRS = new Set(['.git', '.loom', 'node_modules', 'tests'])

/**
 * Pack a standalone LoomStudio extension directory (containing `manifest.json`)
 * into a standard v3 `.zip` archive without including `.git`, `.loom`, `node_modules`, or `tests/`.
 */
export async function packExtensionDirectory(
  sourceDirectory: string,
  outZipFile: string,
): Promise<PackExtensionResult> {
  const source = resolve(sourceDirectory)
  const out = resolve(outZipFile)
  if (!out.toLowerCase().endsWith('.zip')) {
    throw new ValidationCliError(`Extension package output must end with .zip: ${out}`, 'ext_pack.invalid_output')
  }

  const manifestPath = join(source, 'manifest.json')
  let manifestRaw: Record<string, unknown>
  try {
    manifestRaw = JSON.parse(await readFile(manifestPath, 'utf8')) as Record<string, unknown>
  } catch (error) {
    throw new ValidationCliError(`Failed to read manifest.json in ${source}: ${String(error)}`, 'ext_pack.missing_manifest')
  }

  const packageId = typeof manifestRaw.id === 'string' && manifestRaw.id.trim()
    ? manifestRaw.id.trim()
    : undefined
  const version = typeof manifestRaw.version === 'string' && manifestRaw.version.trim()
    ? manifestRaw.version.trim()
    : undefined
  if (!packageId || !version) {
    throw new ValidationCliError('manifest.json must declare non-empty string "id" and "version"', 'ext_pack.invalid_manifest')
  }

  const entries: Array<{ path: string; bytes: Uint8Array }> = []
  async function walk(dir: string, prefix = ''): Promise<void> {
    const items = await readdir(dir, { withFileTypes: true })
    for (const item of items) {
      if (SKIP_DIRS.has(item.name)) continue
      const fullPath = join(dir, item.name)
      const relPath = prefix ? `${prefix}/${item.name}` : item.name
      if (item.isSymbolicLink()) {
        throw new ValidationCliError(`Symlinks are not supported in extension packages: ${relPath}`, 'ext_pack.symlink')
      }
      if (item.isDirectory()) {
        await walk(fullPath, relPath)
      } else if (item.isFile()) {
        const info = await lstat(fullPath)
        if (info.size > 64 * 1024 * 1024) {
          throw new ValidationCliError(`File exceeds 64 MiB limit: ${relPath}`, 'ext_pack.file_too_large')
        }
        entries.push({ path: relPath, bytes: await readFile(fullPath) })
      }
    }
  }
  await walk(source)

  entries.sort((a, b) => a.path.localeCompare(b.path))
  const fileMap = new Map<string, Uint8Array>()
  for (const entry of entries) fileMap.set(entry.path, entry.bytes)
  const zipBytes = wrapPackageZip(fileMap)
  await mkdir(dirname(out), { recursive: true })
  await writeFile(out, zipBytes)

  return {
    sourceDirectory: source,
    out,
    packageId,
    version,
    fileCount: entries.length,
    bytes: zipBytes.byteLength,
  }
}
