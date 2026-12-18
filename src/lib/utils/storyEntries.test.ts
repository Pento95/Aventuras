import { describe, it, expect } from 'vitest'
import type { StoryEntry } from '#lib/types/index.ts'
import {
  findPrecedingUserAction,
  GENERATION_ERROR_SOURCE,
  isGenerationErrorEntry,
  regenerateOption,
  trailingAction,
} from './storyEntries'

function entry(id: string, type: StoryEntry['type'], position: number): StoryEntry {
  return {
    id,
    storyId: 's1',
    type,
    content: id,
    parentId: null,
    position,
    createdAt: position,
    metadata: null,
    branchId: null,
  }
}

describe('findPrecedingUserAction', () => {
  it('finds the action immediately above a narration', () => {
    const entries = [entry('a1', 'user_action', 0), entry('n1', 'narration', 1)]
    expect(findPrecedingUserAction(entries, 'n1')?.id).toBe('a1')
  })

  it('skips back over intervening non-action entries', () => {
    // A system note between the action and the narration must not hide it --
    // this is what the regenerate button uses to decide it has a prompt to re-answer.
    const entries = [
      entry('a1', 'user_action', 0),
      entry('sys', 'system', 1),
      entry('n1', 'narration', 2),
    ]
    expect(findPrecedingUserAction(entries, 'n1')?.id).toBe('a1')
  })

  it('returns the nearest action, not the first one', () => {
    const entries = [
      entry('a1', 'user_action', 0),
      entry('n1', 'narration', 1),
      entry('a2', 'user_action', 2),
      entry('n2', 'narration', 3),
    ]
    expect(findPrecedingUserAction(entries, 'n2')?.id).toBe('a2')
  })

  it('returns null when nothing precedes the entry', () => {
    const entries = [entry('n1', 'narration', 0), entry('a1', 'user_action', 1)]
    expect(findPrecedingUserAction(entries, 'n1')).toBeNull()
  })

  it('returns null when only non-action entries precede', () => {
    const entries = [entry('sys', 'system', 0), entry('n1', 'narration', 1)]
    expect(findPrecedingUserAction(entries, 'n1')).toBeNull()
  })

  it('returns null for an id that is not in the list', () => {
    expect(findPrecedingUserAction([entry('a1', 'user_action', 0)], 'missing')).toBeNull()
  })

  it('returns null for an empty list', () => {
    expect(findPrecedingUserAction([], 'anything')).toBeNull()
  })

  it('searches by array order, not by the position field', () => {
    // Callers pass `story.entries`, which is the ordered list; position is metadata and
    // is not consulted. Documented so a caller that hands over an unsorted list knows
    // what it will get.
    const entries = [entry('a1', 'user_action', 99), entry('n1', 'narration', 0)]
    expect(findPrecedingUserAction(entries, 'n1')?.id).toBe('a1')
  })
})

describe('isGenerationErrorEntry', () => {
  it('recognises a system entry by its marker, whatever it says', () => {
    const marked = { ...entry('e', 'system', 3), metadata: { source: GENERATION_ERROR_SOURCE } }
    expect(isGenerationErrorEntry({ ...marked, content: 'Anything at all' })).toBe(true)
  })

  it('does not read the text: an unmarked system entry is not an error entry', () => {
    const plain = { ...entry('e', 'system', 3), content: 'Generation failed: empty response' }
    expect(isGenerationErrorEntry(plain)).toBe(false)
  })

  it('never treats another entry type as an error entry', () => {
    const narration = {
      ...entry('n', 'narration', 3),
      metadata: { source: GENERATION_ERROR_SOURCE },
    }
    expect(isGenerationErrorEntry(narration)).toBe(false)
  })
})

describe('trailingAction', () => {
  it('returns an action that ends the story', () => {
    const action = entry('a', 'user_action', 1)
    expect(trailingAction([entry('n', 'narration', 0), action])).toBe(action)
  })

  it('returns nothing when an entry follows the action', () => {
    expect(trailingAction([entry('a', 'user_action', 0), entry('n', 'narration', 1)])).toBeNull()
  })

  it('returns nothing for an empty story', () => {
    expect(trailingAction([])).toBeNull()
  })
})

describe('regenerateOption', () => {
  const main = { storyId: 's1', branchId: null }
  const ctx = { retryScope: main, currentScope: main, locked: false, errorEntryId: null }
  const story = [entry('a1', 'user_action', 0), entry('n1', 'narration', 1)]

  it('restores the snapshot only when it was taken on this branch', () => {
    expect(regenerateOption(story, 'n1', ctx)).toBe('retry')
    // A backup spread from a partial record carries `undefined` for the main branch.
    const spread = { storyId: 's1', branchId: undefined as unknown as null }
    expect(regenerateOption(story, 'n1', { ...ctx, retryScope: spread })).toBe('retry')
    const other = { ...ctx, retryScope: { storyId: 's1', branchId: 'b2' } }
    expect(regenerateOption(story, 'n1', other)).toBe('regenerate')
  })

  it('offers nothing for an older narration, or one an action now follows', () => {
    const longer = [...story, entry('a2', 'user_action', 2), entry('n2', 'narration', 3)]
    expect(regenerateOption(longer, 'n1', ctx)).toBeNull()
    // The backup answers the trailing action, and a plain regenerate would land below it.
    const trailing = [...story, entry('a2', 'user_action', 2)]
    expect(regenerateOption(trailing, 'n1', ctx)).toBeNull()
    expect(regenerateOption(trailing, 'n1', { ...ctx, retryScope: null })).toBeNull()
  })

  it('leaves a failed turn to its own Retry, but not one already moved past', () => {
    const failed = [...story, entry('a2', 'user_action', 2), entry('err', 'system', 3)]
    expect(regenerateOption(failed, 'n1', { ...ctx, errorEntryId: 'err' })).toBeNull()
    // The tracked error outlives a branch switch; elsewhere it must not block anything.
    expect(regenerateOption(story, 'n1', { ...ctx, errorEntryId: 'err' })).toBe('retry')
  })

  it('needs an action to answer when there is no snapshot', () => {
    const opening = [entry('n0', 'narration', 0)]
    expect(regenerateOption(opening, 'n0', { ...ctx, retryScope: null })).toBeNull()
  })
})
