import { describe, it, expect, beforeEach } from 'vitest'
import type { EmbeddedImageMeta, StoryEntry } from '#lib/types/index.ts'
import {
  buildEntrySlides,
  buildSlides,
  splitAtSentences,
  findSlideIndex,
  relocateKey,
  backdropImageId,
  clearSlideCache,
} from './slides'

function entry(content: string, overrides: Partial<StoryEntry> = {}): StoryEntry {
  return {
    id: 'e1',
    storyId: 's1',
    type: 'narration',
    content,
    parentId: null,
    position: 0,
    createdAt: 0,
    metadata: null,
    branchId: null,
    ...overrides,
  }
}

function image(sourceText: string, id: string, mode: 'inline' | 'analyzed'): EmbeddedImageMeta {
  return {
    id,
    storyId: 's1',
    entryId: 'e1',
    sourceText,
    prompt: '',
    styleId: '',
    model: '',
    status: 'complete',
    createdAt: 0,
    generationMode: mode,
  }
}

const opts = { maxChars: 150 }
const PIC_A = '<pic prompt="a tower at dusk, crows circling" />'
const PIC_B = '<pic prompt="a lantern-lit corridor of stone" />'

describe('splitAtSentences', () => {
  it('cuts at the last sentence end that fits', () => {
    const text = 'The door creaked open. Dust hung in the air. Nobody had come here in years.'
    const pieces = splitAtSentences(text, 50)
    expect(pieces.map((p) => p.text)).toEqual([
      'The door creaked open. Dust hung in the air.',
      'Nobody had come here in years.',
    ])
    expect(pieces[1].offset).toBe(text.indexOf('Nobody'))
  })

  it('keeps a sentence longer than the limit whole', () => {
    const long = 'A'.repeat(80) + ' and on it went without a pause.'
    const pieces = splitAtSentences(`Short one. ${long} Last.`, 40)
    expect(pieces.map((p) => p.text)).toEqual(['Short one.', long, 'Last.'])
  })

  it('never cuts inside a quote', () => {
    const text = '"Wait. Listen. Do you hear it, out there in the dark?" she whispered. Nothing.'
    const pieces = splitAtSentences(text, 30)
    expect(pieces.map((p) => p.text)).toEqual([
      '"Wait. Listen. Do you hear it, out there in the dark?"',
      'she whispered. Nothing.',
    ])
  })

  it('cuts after a closing quote that ends a sentence', () => {
    const text =
      '"Run!" he shouted. The others scattered into the trees, one by one, until none were left.'
    const pieces = splitAtSentences(text, 12)
    expect(pieces[0].text).toBe('"Run!"')
  })

  it('cuts after a CJK full stop, but not inside corner brackets', () => {
    const text =
      '雨が降っていた。「待って。聞いて。あの音が聞こえる？」と彼女は言った。誰も答えなかった。'
    expect(splitAtSentences(text, 30).map((p) => p.text)).toEqual([
      '雨が降っていた。「待って。聞いて。あの音が聞こえる？」',
      'と彼女は言った。誰も答えなかった。',
    ])
  })

  it('drops pieces with nothing to read', () => {
    expect(splitAtSentences('* * *', 150)).toEqual([])
  })
})

describe('buildEntrySlides', () => {
  it('makes one slide per paragraph and skips system entries', () => {
    const slides = buildEntrySlides(entry('First.\n\nSecond.\n\n\nThird.'), [], opts)
    expect(slides.map((s) => s.text)).toEqual(['First.', 'Second.', 'Third.'])
    expect(slides.map((s) => s.key)).toEqual(['e1:0', 'e1:8', 'e1:18'])
    expect(buildEntrySlides(entry('error', { type: 'system' }), [], opts)).toEqual([])
  })

  it('prefers the translation for narration and the original input for actions', () => {
    expect(
      buildEntrySlides(entry('Hello.', { translatedContent: 'Ciao.' }), [], opts)[0].text,
    ).toBe('Ciao.')
    const action = entry('I open the door.', {
      type: 'user_action',
      originalInput: 'Apro la porta.',
    })
    expect(buildEntrySlides(action, [], opts)[0]).toMatchObject({
      text: 'Apro la porta.',
      entryType: 'user_action',
    })
  })

  it('splits a paragraph after each agentic anchor, image on the anchored piece', () => {
    const a = 'The tower rose black against the dusk, crows wheeling about its crown.'
    const b = 'Below, a lantern-lit corridor of stone swallowed the last of the light.'
    const c = 'She stepped inside.'
    const slides = buildEntrySlides(
      entry(`${a} ${b} ${c}`),
      [image(a, 'img-a', 'analyzed'), image(b, 'img-b', 'analyzed')],
      { maxChars: 500 },
    )
    expect(slides).toMatchObject([
      { text: a, imageId: 'img-a' },
      { text: b, imageId: 'img-b' },
      { text: c, imageId: undefined },
    ])
  })

  it('puts an agentic image on the length-split piece its passage starts in', () => {
    const lead = 'Nothing moved on the road. The wind had dropped.'
    const anchored = 'Then the tower rose black against the dusk, crows wheeling about its crown.'
    const slides = buildEntrySlides(
      entry(`${lead} ${anchored}`),
      [image(anchored, 'img-a', 'analyzed')],
      {
        maxChars: 60,
      },
    )
    expect(slides).toMatchObject([
      { text: lead, imageId: undefined },
      { text: anchored, imageId: 'img-a' },
    ])
  })

  it('strips an inline tag and gives its image to the text before it', () => {
    const slides = buildEntrySlides(
      entry(`The tower rose black. ${PIC_A} She went in.`),
      [image(PIC_A, 'img-a', 'inline')],
      opts,
    )
    expect(slides).toMatchObject([
      { text: 'The tower rose black.', imageId: 'img-a' },
      { text: 'She went in.', imageId: undefined },
    ])
  })

  it('attaches a tag on its own line to the previous slide, or the next when there is none', () => {
    const own = buildEntrySlides(
      entry(`The tower rose black.\n\n${PIC_A}\n\nShe went in.`),
      [image(PIC_A, 'img-a', 'inline')],
      opts,
    )
    expect(own).toMatchObject([
      { text: 'The tower rose black.', imageId: 'img-a' },
      { text: 'She went in.', imageId: undefined },
    ])

    const leading = buildEntrySlides(
      entry(`${PIC_A}\n\nThe tower rose black.`),
      [image(PIC_A, 'img-a', 'inline')],
      opts,
    )
    expect(leading).toMatchObject([{ text: 'The tower rose black.', imageId: 'img-a' }])
  })

  it('carries a second consecutive tag forward instead of overwriting', () => {
    const slides = buildEntrySlides(
      entry(`The tower rose black.\n\n${PIC_A}\n\n${PIC_B}\n\nShe went in.`),
      [image(PIC_A, 'img-a', 'inline'), image(PIC_B, 'img-b', 'inline')],
      opts,
    )
    expect(slides).toMatchObject([
      { text: 'The tower rose black.', imageId: 'img-a' },
      { text: 'She went in.', imageId: 'img-b' },
    ])
  })

  it('keeps waiting images in reading order ahead of a later anchor', () => {
    const slides = buildEntrySlides(
      entry(`${PIC_A}\n\nThe tower rose black. ${PIC_B}\n\nShe walked away.`),
      [image(PIC_A, 'img-a', 'inline'), image(PIC_B, 'img-b', 'inline')],
      opts,
    )
    expect(slides).toMatchObject([
      { text: 'The tower rose black.', imageId: 'img-a' },
      { text: 'She walked away.', imageId: 'img-b' },
    ])
  })

  it('splits paragraphs written with CRLF line ends', () => {
    const slides = buildEntrySlides(entry('First.\r\n\r\nSecond.'), [], opts)
    expect(slides.map((s) => s.text)).toEqual(['First.', 'Second.'])
  })

  it('strips a tag that has no record yet without an image', () => {
    const slides = buildEntrySlides(entry(`The tower rose black. ${PIC_A}`), [], opts)
    expect(slides).toEqual([
      {
        key: 'e1:0',
        entryId: 'e1',
        entryType: 'narration',
        text: 'The tower rose black.',
        imageId: undefined,
      },
    ])
  })
})

describe('buildSlides', () => {
  beforeEach(() => clearSlideCache())

  it('concatenates entries in order and reuses an entry that did not change', () => {
    const e1 = entry('One.', { id: 'e1' })
    const e2 = entry('Two.', { id: 'e2' })
    const first = buildSlides([e1, e2], [], opts)
    const second = buildSlides([e1, { ...e2, content: 'Two, again.' }], [], opts)
    expect(first.map((s) => s.text)).toEqual(['One.', 'Two.'])
    expect(second.map((s) => s.text)).toEqual(['One.', 'Two, again.'])
    expect(second[0]).toBe(first[0])
  })

  it('rebuilds when the limit or the images change', () => {
    const e = entry('The tower rose black. She went in.')
    const a = buildSlides([e], [], { maxChars: 500 })
    const b = buildSlides([e], [], { maxChars: 30 })
    expect(a).toHaveLength(1)
    expect(b).toHaveLength(2)
    const c = buildSlides([e], [image('The tower rose black.', 'img-a', 'analyzed')], {
      maxChars: 30,
    })
    expect(c[0].imageId).toBe('img-a')
  })
})

describe('position and backdrop', () => {
  const slides = [
    { key: 'e1:0', entryId: 'e1', entryType: 'narration' as const, text: 'a', imageId: 'img-1' },
    { key: 'e1:40', entryId: 'e1', entryType: 'narration' as const, text: 'b' },
    { key: 'e2:0', entryId: 'e2', entryType: 'narration' as const, text: 'c', imageId: 'img-2' },
    { key: 'e2:30', entryId: 'e2', entryType: 'narration' as const, text: 'd' },
  ]

  it('lands on the exact key, else the nearest earlier slide of the same entry', () => {
    expect(findSlideIndex(slides, 'e2:0')).toBe(2)
    expect(findSlideIndex(slides, 'e1:55')).toBe(1)
    expect(findSlideIndex(slides, 'e1:10')).toBe(0)
    expect(findSlideIndex(slides, 'gone:0')).toBe(3)
    expect(findSlideIndex(slides, null)).toBe(3)
    expect(findSlideIndex([], 'e1:0')).toBe(-1)
  })

  it('moves a position whose entry is gone back to where old and new diverge', () => {
    // A branch switch: e2 is replaced by e3 after the shared e1.
    const next = [slides[0], slides[1], { ...slides[2], key: 'e3:0', entryId: 'e3' }]
    expect(relocateKey(slides, next, 'e2:30')).toBe('e1:40')
    expect(relocateKey(slides, next, 'e1:0')).toBe('e1:0')
    expect(relocateKey(slides, [next[2]], 'e2:30')).toBeNull()
  })

  it('takes the nearest usable image at or before the slide', () => {
    expect(backdropImageId(slides, 3)).toBe('img-2')
    expect(backdropImageId(slides, 1)).toBe('img-1')
    expect(backdropImageId(slides, 3, (id) => id !== 'img-2')).toBe('img-1')
    expect(backdropImageId(slides, 0, () => false)).toBeNull()
  })
})

describe('minChars joining', () => {
  beforeEach(() => clearSlideCache())

  // Fails if merge uses the second slide's key instead of the first, or joins with the wrong separator
  it('merges two short paragraphs with double newline and keeps first key', () => {
    const slides = buildEntrySlides(entry('Short one.\n\nShort two.'), [], {
      maxChars: 100,
      minChars: 30,
    })
    expect(slides).toEqual([
      {
        key: 'e1:0',
        entryId: 'e1',
        entryType: 'narration',
        text: 'Short one.\n\nShort two.',
        imageId: undefined,
      },
    ])
  })

  // Fails if merge checks original slide length instead of accumulated length against minChars
  it('continues merging a third paragraph while accumulated length remains below minChars', () => {
    const e = entry('First short.\n\nSecond one.\n\nThird piece.')
    const slides = buildEntrySlides(e, [], { maxChars: 40, minChars: 30 })
    expect(slides.map((s) => s.text)).toEqual(['First short.\n\nSecond one.\n\nThird piece.'])
    expect(slides[0].key).toBe('e1:0')
  })

  // Fails if merge exceeds maxChars when pulling in a third paragraph whose combined length overflows
  it('stops merging a third paragraph when the combined length would exceed maxChars', () => {
    const e = entry('First short.\n\nSecond one.\n\nThird piece.')
    const slides = buildEntrySlides(e, [], { maxChars: 35, minChars: 30 })
    expect(slides.map((s) => s.text)).toEqual(['First short.\n\nSecond one.', 'Third piece.'])
    expect(slides[0].key).toBe('e1:0')
    expect(slides[1].key).toBe('e1:27')
  })

  // Fails if merge ignores the whole-paragraph flag and joins cut pieces with adjacent slides
  it('does not merge length-cut pieces neither upstream nor downstream', () => {
    const text = 'Short intro.\n\nFirst cut sentence. Second cut sentence.\n\nShort outro.'
    const slides = buildEntrySlides(entry(text), [], { maxChars: 30, minChars: 25 })
    expect(slides.map((s) => s.text)).toEqual([
      'Short intro.',
      'First cut sentence.',
      'Second cut sentence.',
      'Short outro.',
    ])
    expect(slides.map((s) => s.key)).toEqual(['e1:0', 'e1:14', 'e1:34', 'e1:56'])
  })

  // Fails if two slides each carrying an imageId are merged, losing one of the backdrop images
  it('refuses to merge two slides that both carry an imageId', () => {
    const text = `First with pic. ${PIC_A}\n\nSecond with pic. ${PIC_B}`
    const slides = buildEntrySlides(
      entry(text),
      [image(PIC_A, 'img-a', 'inline'), image(PIC_B, 'img-b', 'inline')],
      { maxChars: 150, minChars: 50 },
    )
    expect(slides).toMatchObject([
      { text: 'First with pic.', imageId: 'img-a' },
      { text: 'Second with pic.', imageId: 'img-b' },
    ])
    expect(slides).toHaveLength(2)
  })

  // Fails if an imageless slide cannot merge with an imaged slide or does not inherit its imageId
  it('merges an imageless slide with an imaged slide and inherits the imageId', () => {
    const text = `Plain text here.\n\nSecond with pic. ${PIC_A}`
    const slides = buildEntrySlides(entry(text), [image(PIC_A, 'img-a', 'inline')], {
      maxChars: 150,
      minChars: 50,
    })
    expect(slides).toMatchObject([
      {
        key: 'e1:0',
        text: 'Plain text here.\n\nSecond with pic.',
        imageId: 'img-a',
      },
    ])
    expect(slides).toHaveLength(1)
  })

  // Fails if a piece cut by an image anchor counts as a whole paragraph and gets a fake break
  it('does not join the pieces an agentic anchor cut a paragraph into', () => {
    const text = 'The knight raised his shield. Blue fire lit the cave. He did not flinch.'
    const slides = buildEntrySlides(
      entry(text),
      [image('Blue fire lit the cave.', 'img-a', 'analyzed')],
      { maxChars: 150, minChars: 60 },
    )
    expect(slides.map((s) => s.text)).toEqual([
      'The knight raised his shield. Blue fire lit the cave.',
      'He did not flinch.',
    ])
    expect(slides[0].imageId).toBe('img-a')
  })

  // Fails if findSlideIndex cannot resolve an absorbed paragraph key to its merged predecessor
  it('maps the key of a merged paragraph back to the merged slide', () => {
    const e1 = entry('First paragraph.\n\nSecond absorbed.\n\nThird paragraph.', { id: 'e1' })
    const e2 = entry('Another entry.', { id: 'e2' })
    const slides = buildSlides([e1, e2], [], { maxChars: 40, minChars: 30 })
    expect(slides.map((s) => s.key)).toEqual(['e1:0', 'e1:36', 'e2:0'])
    expect(findSlideIndex(slides, 'e1:18')).toBe(0)
    expect(findSlideIndex(slides, 'e1:0')).toBe(0)
    expect(findSlideIndex(slides, 'e1:36')).toBe(1)
  })

  // Fails if buildSlides cache omits minChars from the cache key, returning stale unmerged slides
  it('rebuilds slides when minChars changes rather than returning stale cached slides', () => {
    const e = entry('First short.\n\nSecond short.')
    const unmerged = buildSlides([e], [], { maxChars: 150, minChars: 0 })
    const merged = buildSlides([e], [], { maxChars: 150, minChars: 100 })
    expect(unmerged.map((s) => s.text)).toEqual(['First short.', 'Second short.'])
    expect(merged.map((s) => s.text)).toEqual(['First short.\n\nSecond short.'])
    expect(merged).not.toEqual(unmerged)
  })
})
