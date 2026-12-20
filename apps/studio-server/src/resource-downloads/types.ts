import type {
  PreparedResourceCandidate,
  ResourceKind,
  ResourceSource,
} from '@loom-studio/shared'

export type {
  PreparedResourceCandidate,
  ResourceCandidate,
  ResourceDependency,
  ResourceDownloadArtifact,
  ResourceDownloadSource,
  ResourceDownloadTarget,
  ResourceDownloadTask,
  ResourceKind,
  ResourceSource,
  ResourceUpdateRecord,
} from '@loom-studio/shared'

export type ResourceSourceAdapter = {
  id: string
  matches(url: URL): boolean
  resolve(input: { url: string; kind: ResourceKind; ref?: string }, signal: AbortSignal): Promise<PreparedResourceCandidate[]>
  prepare?(candidate: PreparedResourceCandidate, signal: AbortSignal): Promise<PreparedResourceCandidate>
  check?(input: { source: ResourceSource; installedVersion: string; packageId?: string; kind: ResourceKind; prerelease: boolean }, signal: AbortSignal): Promise<PreparedResourceCandidate | null>
}
