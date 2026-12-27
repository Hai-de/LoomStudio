/** Static file-tree icon pack declared in manifest.contributes.iconPacks. */
export type ExtensionIconPackContribution = {
  id: string
  label: string
  description?: string
  /** Package-relative JSON file defining folder/file icon mappings. */
  source: string
  /** Optional up to 4 package-relative preview icon files (SVG/PNG/WebP/GIF/AVIF). */
  previewIcons?: string[]
}

export type IconPackFolderIcon = {
  closed: string
  open?: string
}

export type IconPackFolderRule = {
  keywords: string[]
  closed: string
  open?: string
}

export type IconPackDefinition = {
  schemaVersion: 1
  defaults?: {
    folder?: IconPackFolderIcon
    file?: string
  }
  folders?: {
    exact?: Record<string, IconPackFolderIcon>
    keywords?: IconPackFolderRule[]
  }
  files?: {
    exact?: Record<string, string>
    extensions?: Record<string, string>
  }
}
