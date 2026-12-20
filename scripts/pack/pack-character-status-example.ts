import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { defaultCardPng } from '../../apps/studio-server/src/codecs/card-png.js'
import { encodeUnifiedCardPackageZip } from '../../apps/studio-server/src/codecs/unified-package-v3.js'
import type { CardBundleArtifact } from '../../packages/application-runtime/src/index.js'

export async function buildCharacterStatusCardBundle(root = resolve('official/cards/character-status')) {
  const artifact = JSON.parse(await readFile(join(root, 'card.json'), 'utf8')) as CardBundleArtifact
  const source = await readFile(join(root, 'character-status.loom.js'), 'utf8')
  artifact.scriptAttachments = [{
    orderIndex: 120,
    script: {
      format: 'loom.script',
      schemaVersion: 1,
      fileName: 'character-status.loom.js',
      source,
    },
  }]
  return encodeUnifiedCardPackageZip({
    artifact,
    avatar: { bytes: defaultCardPng, mediaType: 'image/png' },
  })
}

const output = resolve(process.argv[2] ?? '.artifacts/character-status.loomcard.zip')
await mkdir(dirname(output), { recursive: true })
const bundle = await buildCharacterStatusCardBundle()
await writeFile(output, bundle)
console.log(JSON.stringify({ file: output, bytes: bundle.byteLength }, null, 2))
