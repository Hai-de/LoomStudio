import { normalizeMacroDefaultLabels, normalizeMacroOptions } from '@loom-studio/shared'
import type { CardSourceContent } from '../types.js'
import type { CardBundleArtifact } from './card-bundle-types.js'
import { normalizeLore, normalizeMacros, normalizeOpening, normalizeOptionalString, normalizePreset } from './card.js'

// Identity, media, State and extension adoption have separate ownership and validation.
type CardEditableFields = Pick<CardSourceContent,
  'name' | 'userName' | 'description' | 'tags' | 'authorNote' | 'cardVersion' | 'preset' | 'opening' | 'lore' | 'macros' | 'macroOptions' | 'macroDefaultLabels'
>

export function readCardEditableFields(card: CardEditableFields): CardEditableFields {
  return {
    name: card.name,
    userName: card.userName,
    description: card.description,
    ...(card.tags !== undefined ? { tags: [...card.tags] } : {}),
    ...(card.authorNote !== undefined ? { authorNote: card.authorNote } : {}),
    ...(card.cardVersion !== undefined ? { cardVersion: card.cardVersion } : {}),
    preset: card.preset,
    opening: card.opening,
    lore: card.lore,
    macros: card.macros,
    macroOptions: card.macroOptions,
    ...(card.macroDefaultLabels !== undefined ? { macroDefaultLabels: card.macroDefaultLabels } : {}),
  }
}

type CardEditableInput = Pick<CardBundleArtifact['card'], keyof CardEditableFields>

export function normalizeCardEditableFields(card: CardEditableInput): CardEditableFields {
  return readCardEditableFields({
    ...card,
    userName: normalizeOptionalString(card.userName),
    ...(Array.isArray(card.tags) ? { tags: card.tags.filter((tag): tag is string => typeof tag === 'string' && tag.trim().length > 0) } : {}),
    authorNote: normalizeOptionalString(card.authorNote),
    cardVersion: normalizeOptionalString(card.cardVersion),
    preset: normalizePreset(card.preset),
    opening: normalizeOpening(card.opening),
    lore: normalizeLore(card.lore),
    macros: card.macros === undefined ? undefined : normalizeMacros(card.macros, 'Card'),
    macroOptions: card.macroOptions === undefined ? undefined : normalizeMacroOptions(card.macroOptions),
    macroDefaultLabels: card.macroDefaultLabels === undefined ? undefined : normalizeMacroDefaultLabels(card.macroDefaultLabels),
  })
}
