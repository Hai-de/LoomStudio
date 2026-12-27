import { chmod } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'vite'

const __dirname = dirname(fileURLToPath(import.meta.url))
const pkgRoot = resolve(__dirname, '..')

const EXTERNAL_PACKAGES = new Set([
  'fflate',
  'gpt-tokenizer',
  'saxes',
  'yaml',
  'zod',
])

function isExternal(id) {
  if (id.startsWith('node:')) return true
  const pkg = id.startsWith('@') ? id.split('/').slice(0, 2).join('/') : id.split('/')[0]
  return EXTERNAL_PACKAGES.has(pkg)
}

await build({
  root: pkgRoot,
  configFile: false,
  logLevel: 'warn',
  build: {
    outDir: resolve(pkgRoot, 'dist'),
    emptyOutDir: false,
    ssr: true,
    target: 'node22',
    minify: false,
    lib: {
      entry: {
        cli: resolve(pkgRoot, 'src/cli.ts'),
        index: resolve(pkgRoot, 'src/index.ts'),
      },
      formats: ['es'],
    },
    rolldownOptions: {
      external: isExternal,
      output: {
        entryFileNames: '[name].js',
        chunkFileNames: 'chunks/[name]-[hash].js',
      },
    },
  },
})

await chmod(resolve(pkgRoot, 'dist/cli.js'), 0o755)
