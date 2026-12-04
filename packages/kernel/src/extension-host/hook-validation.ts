export const extensionHookIdPattern = /^[a-z][a-z0-9]*(?:[.-][A-Za-z0-9]+)+$/
export const extensionHookSelectorPattern = /^(?:\*|[a-z][a-z0-9]*(?:[.-][A-Za-z0-9]+)*(?:\.\*)?)$/

export function assertExtensionHookId(value: unknown, label: string): asserts value is string {
  if (typeof value !== 'string' || !extensionHookIdPattern.test(value)) throw new Error(`${label} is invalid: ${String(value)}`)
}

export function isExtensionHookSelector(value: unknown): value is string {
  return typeof value === 'string' && extensionHookSelectorPattern.test(value)
}

export function extensionHookSelectorMatches(selector: string, hookId: string): boolean {
  if (selector === '*') return true
  if (selector.endsWith('.*')) return hookId.startsWith(selector.slice(0, -1))
  return selector === hookId
}

export function readExtensionHookSelectors(value: unknown, label: string): string[] {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > 128) throw new Error(`${label} must be a bounded string array`)
  const selectors = new Set<string>()
  for (const selector of value) {
    if (!isExtensionHookSelector(selector)) throw new Error(`${label} contains an invalid selector: ${String(selector)}`)
    selectors.add(selector)
  }
  if (selectors.size !== value.length) throw new Error(`${label} must not contain duplicates`)
  return [...selectors]
}
