import { Worker } from 'node:worker_threads'
import { MAX_KEYWORD_REGEX_LENGTH, keywordRegexKey } from './prompt-activation.js'

const DEFAULT_REGEX_TIMEOUT_MS = 2_000

export type KeywordRegexPattern = {
  pattern: string
  caseSensitive: boolean
}

export type IsolatedRegexResult = {
  matches: Map<string, boolean>
  timedOut: boolean
}

/**
 * Evaluates user-supplied keyword regular expressions in a bounded Worker thread
 * so catastrophic backtracking (ReDoS) cannot freeze the server event loop.
 */
export async function evaluateKeywordRegexesIsolated(
  text: string,
  patterns: readonly KeywordRegexPattern[],
  timeoutMs = DEFAULT_REGEX_TIMEOUT_MS,
): Promise<IsolatedRegexResult> {
  const unique = new Map<string, { key: string; pattern: string; caseSensitive: boolean }>()
  for (const item of patterns) {
    if (!item.pattern || item.pattern.length > MAX_KEYWORD_REGEX_LENGTH) continue
    const key = keywordRegexKey(item.pattern, item.caseSensitive)
    if (!unique.has(key)) unique.set(key, { key, pattern: item.pattern, caseSensitive: item.caseSensitive })
  }
  if (unique.size === 0) return { matches: new Map(), timedOut: false }

  const matches = new Map<string, boolean>()
  let worker: Worker | undefined
  let timedOut = false
  try {
    const extension = import.meta.url.endsWith('.ts') ? 'ts' : 'js'
    worker = new Worker(new URL(`./prompt-regex-worker.${extension}`, import.meta.url), {
      workerData: { text, patterns: [...unique.values()] },
      execArgv: [],
      resourceLimits: { maxOldGenerationSizeMb: 64, maxYoungGenerationSizeMb: 16, stackSizeMb: 4 },
    })
    const activeWorker = worker
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        timedOut = true
        resolve()
      }, timeoutMs)
      activeWorker.once('message', (reply: { results?: Array<[string, boolean]> }) => {
        clearTimeout(timer)
        for (const [key, matched] of reply.results ?? []) matches.set(key, matched)
        resolve()
      })
      activeWorker.once('error', error => {
        clearTimeout(timer)
        reject(error)
      })
      activeWorker.once('exit', () => {
        clearTimeout(timer)
        resolve()
      })
    })
  } catch {
    timedOut = true
  } finally {
    await worker?.terminate().catch(() => {})
  }
  for (const key of unique.keys()) {
    if (!matches.has(key)) matches.set(key, false)
  }
  return { matches, timedOut }
}
