import type { StoryEntry } from '#lib/types/index.ts'
import { sameBranchScope, type BranchScope } from '#lib/utils/branchScope.ts'

/** `metadata.source` of the system entry a failed generation leaves in place of its narration. */
export const GENERATION_ERROR_SOURCE = 'generation-error'

/** `metadata.source` of the entries a story starts from: a wizard's opening, an imported chat. */
export const OPENING_SOURCE = 'wizard'
export const IMPORTED_CHAT_SOURCE = 'sillytavern_import'

/** Whether story creation or a chat import wrote the entry, rather than a turn. */
export function isStoryStartEntry(entry: Pick<StoryEntry, 'metadata'>): boolean {
  const source = entry.metadata?.source
  return source === OPENING_SOURCE || source === IMPORTED_CHAT_SOURCE
}

/** Whether a system entry records a failed generation, which offers Retry and Dismiss. */
export function isGenerationErrorEntry(entry: StoryEntry): boolean {
  return entry.type === 'system' && entry.metadata?.source === GENERATION_ERROR_SOURCE
}

/** The action ending the story with nothing answering it, if there is one. */
export function trailingAction(entries: StoryEntry[]): StoryEntry | null {
  const last = entries.at(-1)
  return last?.type === 'user_action' ? last : null
}

/**
 * Walks backward from the entry with the given ID and returns the nearest
 * preceding `user_action` entry, or null if none is found (or the entry
 * itself isn't in the list).
 */
export function findPrecedingUserAction(entries: StoryEntry[], entryId: string): StoryEntry | null {
  const entryIndex = entries.findIndex((e) => e.id === entryId)
  if (entryIndex <= 0) return null

  for (let i = entryIndex - 1; i >= 0; i--) {
    if (entries[i].type === 'user_action') return entries[i]
  }
  return null
}

export interface RegenerateContext {
  /** Branch the in-memory retry backup was taken on; `null` when there is none. */
  retryScope: BranchScope | null
  currentScope: BranchScope | null
  /** A generation, a retry restore or another regenerate holds the entries. */
  locked: boolean
  /** The tracked failure's error entry, if there is one. */
  errorEntryId: string | null
}

/**
 * How the narration `entryId` can be generated again, if at all: only the latest narration can.
 * `retry` restores the snapshot taken before its turn, which must be from this branch and not
 * answer a trailing action. `regenerate` has no snapshot, so the narration must end the story
 * outright: with an action after it, the replacement would land below that action. A tracked
 * failure ending the story blocks both, since its own Retry is the way forward.
 */
export function regenerateOption(
  entries: StoryEntry[],
  entryId: string,
  ctx: RegenerateContext,
): 'retry' | 'regenerate' | null {
  if (ctx.locked) return null
  const last = entries.at(-1)
  if (ctx.errorEntryId !== null && last?.id === ctx.errorEntryId) return null
  if (entries.findLast((e) => e.type === 'narration')?.id !== entryId) return null
  if (
    last?.type !== 'user_action' &&
    ctx.retryScope &&
    ctx.currentScope &&
    sameBranchScope(ctx.retryScope, ctx.currentScope)
  )
    return 'retry'
  if (last?.id === entryId && findPrecedingUserAction(entries, entryId)) return 'regenerate'
  return null
}
