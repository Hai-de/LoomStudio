import { parentPort, workerData } from 'node:worker_threads'

export type PromptRegexWorkerInput = {
  text: string
  patterns: Array<{ key: string; pattern: string; caseSensitive: boolean }>
}

const input = workerData as PromptRegexWorkerInput
const results: Array<[string, boolean]> = []
for (const entry of input.patterns) {
  let matched: boolean
  try {
    matched = new RegExp(entry.pattern, entry.caseSensitive ? '' : 'i').test(input.text)
  } catch {
    matched = false
  }
  results.push([entry.key, matched])
}
parentPort?.postMessage({ results })
