/**
 * Cinematic slides: a paragraph, or a piece of one, cut from the entries and the image
 * metadata on every render. ADR(cinematic-mode-is-a-view).
 */

import type { EmbeddedImageMeta, StoryEntry } from '#lib/types/index.ts'
import { findImageAnchors, type ImageAnchor } from '#lib/services/image/index.ts'
import { dialogueSpans } from '#lib/utils/dialogue.ts'
import { stripPicTags } from '#lib/utils/inlineImageParser.ts'

export interface Slide {
  /** `entryId:offset` — stable across a re-segmentation of the same entry. */
  key: string
  entryId: string
  entryType: 'narration' | 'user_action'
  /** Story markdown, `<pic>` tags removed. */
  text: string
  /** The image whose anchor this slide carries; the backdrop from here on. */
  imageId?: string
}

export interface SlideOptions {
  /** Longest slide before it is cut at a sentence end. */
  maxChars: number
  /**
   * Shortest slide before the next paragraph of the same entry is pulled in. `0` keeps
   * every paragraph its own slide. A merge never exceeds `maxChars`, never joins two
   * slides that both carry an image, and only joins whole paragraphs — never a piece cut
   * by length or by an image anchor.
   */
  minChars?: number
}

export const MIN_SLIDE_CHARS = 30

const PARAGRAPH_BREAK = /\r?\n[ \t]*\r?\n/g
/**
 * A sentence end, closing quotes and brackets included: followed by whitespace, or a CJK full
 * stop, which takes none.
 */
const SENTENCE_END = /[.!?…]+["”»')\]]*\s+|[。！？…]+[」』"”）]*\s*/g
/** CJK quotes, which `dialogueSpans` does not read. */
const CJK_QUOTE = /「[^」]*」|『[^』]*』/g
const SPEAKABLE = /[\p{L}\p{N}]/u

function slideText(entry: StoryEntry): string {
  if (entry.type === 'user_action') return entry.originalInput ?? entry.content
  return entry.translatedContent ?? entry.content
}

/** `[start, end)` runs of text between blank lines. */
function paragraphRanges(content: string): Array<[number, number]> {
  const ranges: Array<[number, number]> = []
  let start = 0
  for (const match of content.matchAll(PARAGRAPH_BREAK)) {
    ranges.push([start, match.index])
    start = match.index + match[0].length
  }
  ranges.push([start, content.length])
  return ranges
}

/**
 * Cut `text` at sentence ends so no piece is longer than `maxChars`. A cut never lands
 * inside a quote: the halves would each read as an unterminated one, losing the dialogue
 * colour on screen and the dialogue voice in TTS. A single sentence longer than the limit
 * is left whole. Returns the pieces with their offsets into `text`.
 */
export function splitAtSentences(
  text: string,
  maxChars: number,
): Array<{ text: string; offset: number }> {
  const spans = [
    ...dialogueSpans(text),
    ...Array.from(text.matchAll(CJK_QUOTE), (m) => ({
      start: m.index,
      end: m.index + m[0].length,
    })),
  ]
  const cuts: number[] = []
  for (const match of text.matchAll(SENTENCE_END)) {
    const cut = match.index + match[0].length
    if (cut >= text.length) break
    if (spans.some((span) => cut > span.start && cut < span.end)) continue
    cuts.push(cut)
  }

  const pieces: Array<{ text: string; offset: number }> = []
  let start = 0
  while (text.length - start > maxChars) {
    const within = cuts.filter((c) => c > start && c - start <= maxChars)
    const cut = within.length > 0 ? within[within.length - 1] : cuts.find((c) => c > start)
    if (cut === undefined) break
    pieces.push({ text: text.slice(start, cut), offset: start })
    start = cut
  }
  pieces.push({ text: text.slice(start), offset: start })

  return pieces
    .map((p) => {
      const leading = p.text.length - p.text.trimStart().length
      return { text: p.text.trim(), offset: p.offset + leading }
    })
    .filter((p) => SPEAKABLE.test(p.text))
}

interface Segment {
  start: number
  end: number
  anchor?: ImageAnchor
}

/** Cut a paragraph after every image anchor that ends inside it. */
function segmentParagraph(start: number, end: number, anchors: ImageAnchor[]): Segment[] {
  const segments: Segment[] = []
  let cursor = start
  for (const anchor of anchors) {
    if (anchor.end <= cursor || anchor.end > end) continue
    segments.push({ start: cursor, end: anchor.end, anchor })
    cursor = anchor.end
  }
  if (cursor < end) segments.push({ start: cursor, end })
  return segments
}

const TRAILING_PUNCTUATION = /[.!?…,;:"”»')\]。！？、」』）]/

/**
 * A fuzzy agentic match can start on the separator before its first word and stops at
 * its last word, leaving the sentence's full stop outside. Tightened, the cut after it
 * takes the punctuation along and the image lands on the piece the words are in.
 */
function tightenAnchor(content: string, anchor: ImageAnchor): ImageAnchor {
  if (anchor.kind !== 'agentic') return anchor
  let start = anchor.start
  while (start < anchor.end && !SPEAKABLE.test(content[start])) start++
  let end = anchor.end
  while (end < content.length && TRAILING_PUNCTUATION.test(content[end])) end++
  return { ...anchor, start, end }
}

export function buildEntrySlides(
  entry: StoryEntry,
  images: EmbeddedImageMeta[],
  options: SlideOptions,
): Slide[] {
  if (entry.type !== 'narration' && entry.type !== 'user_action') return []
  const content = slideText(entry)
  const anchors =
    entry.type === 'narration'
      ? findImageAnchors(content, images).map((a) => tightenAnchor(content, a))
      : []
  const maxChars = Math.max(MIN_SLIDE_CHARS, options.maxChars)
  const slides: Slide[] = []
  const whole = new Set<string>()
  // A `<pic>` tag with no text of its own before it (one on its own line, say) describes
  // what was just read: it goes with the previous slide, or waits, in reading order, for the
  // next slide. One that finds no free slide before the entry ends is dropped.
  const waiting: string[] = []

  for (const [pStart, pEnd] of paragraphRanges(content)) {
    const segments = segmentParagraph(pStart, pEnd, anchors)
    for (const segment of segments) {
      const raw = content.slice(segment.start, segment.end)
      const pieces = splitAtSentences(stripPicTags(raw), maxChars)
      const anchor = segment.anchor

      if (pieces.length === 0) {
        if (!anchor?.imageId) continue
        const previous = slides.at(-1)
        if (previous && !previous.imageId && waiting.length === 0) previous.imageId = anchor.imageId
        else waiting.push(anchor.imageId)
        continue
      }

      // An agentic anchor is a passage in the text, so the image goes with the piece the
      // passage starts in; a `<pic>` tag has no text and its image goes with the first.
      let imagePiece = 0
      if (anchor?.kind === 'agentic') {
        const anchorOffset = anchor.start - segment.start
        imagePiece = Math.max(
          0,
          pieces.findLastIndex((p) => p.offset <= anchorOffset),
        )
      }

      pieces.forEach((piece, i) => {
        const offset = segment.start + piece.offset
        let imageId = i === imagePiece ? anchor?.imageId : undefined
        if (waiting.length > 0) {
          if (imageId) waiting.push(imageId)
          imageId = waiting.shift()
        }
        const key = `${entry.id}:${offset}`
        if (segments.length === 1 && pieces.length === 1) whole.add(key)
        slides.push({
          key,
          entryId: entry.id,
          entryType: entry.type as Slide['entryType'],
          text: piece.text,
          imageId,
        })
      })
    }
  }

  return mergeShortSlides(slides, whole, Math.min(options.minChars ?? 0, maxChars), maxChars)
}

/**
 * Pull the next slide into one shorter than `minChars`, paragraph break kept, so a big
 * screen is not left with a two-line slide. `whole` marks the slides that are a full
 * paragraph: a piece cut by length or by an image anchor is not joined to anything.
 */
function mergeShortSlides(
  slides: Slide[],
  whole: Set<string>,
  minChars: number,
  maxChars: number,
): Slide[] {
  if (minChars <= 0) return slides
  const merged: Slide[] = []
  for (const slide of slides) {
    const acc = merged[merged.length - 1]
    const joinable =
      acc &&
      acc.text.length < minChars &&
      whole.has(acc.key) &&
      whole.has(slide.key) &&
      !(acc.imageId && slide.imageId) &&
      acc.text.length + 2 + slide.text.length <= maxChars
    if (joinable) {
      acc.text = `${acc.text}\n\n${slide.text}`
      acc.imageId ??= slide.imageId
    } else {
      merged.push({ ...slide })
    }
  }
  return merged
}

const entryCache = new Map<
  string,
  {
    type: StoryEntry['type']
    content: string
    signature: string
    maxChars: number
    minChars: number
    slides: Slide[]
  }
>()

function imageSignature(images: EmbeddedImageMeta[]): string {
  return images
    .map((img) => [img.id, img.status, img.generationMode, img.sourceText].join('\u0001'))
    .join('\u0000')
}

/** The view clears it when its story changes; entry ids are unique across stories anyway. */
export function clearSlideCache(): void {
  entryCache.clear()
}

/** Slides for the whole branch view, in reading order. Memoised per entry. */
export function buildSlides(
  entries: StoryEntry[],
  images: EmbeddedImageMeta[],
  options: SlideOptions,
): Slide[] {
  const byEntry = new Map<string, EmbeddedImageMeta[]>()
  for (const img of images) {
    const list = byEntry.get(img.entryId)
    if (list) list.push(img)
    else byEntry.set(img.entryId, [img])
  }

  const seen = new Set<string>()
  const slides: Slide[] = []
  for (const entry of entries) {
    seen.add(entry.id)
    const entryImages = byEntry.get(entry.id) ?? []
    const content = slideText(entry)
    const signature = imageSignature(entryImages)
    const cached = entryCache.get(entry.id)
    if (
      cached &&
      cached.type === entry.type &&
      cached.content === content &&
      cached.signature === signature &&
      cached.maxChars === options.maxChars &&
      cached.minChars === (options.minChars ?? 0)
    ) {
      slides.push(...cached.slides)
      continue
    }
    const built = buildEntrySlides(entry, entryImages, options)
    entryCache.set(entry.id, {
      type: entry.type,
      content,
      signature,
      maxChars: options.maxChars,
      minChars: options.minChars ?? 0,
      slides: built,
    })
    slides.push(...built)
  }
  for (const id of entryCache.keys()) {
    if (!seen.has(id)) entryCache.delete(id)
  }
  return slides
}

/**
 * Where a remembered position lands after the slides were rebuilt: the same key if it
 * still exists, else the last slide of the same entry that starts at or before it — an
 * image arriving later can move the cuts without moving the reader.
 */
export function findSlideIndex(slides: Slide[], key: string | null): number {
  if (slides.length === 0) return -1
  if (!key) return slides.length - 1
  const exact = slides.findIndex((s) => s.key === key)
  if (exact !== -1) return exact

  const sep = key.lastIndexOf(':')
  if (sep === -1) return slides.length - 1
  const entryId = key.slice(0, sep)
  const offset = Number(key.slice(sep + 1))
  let best = -1
  slides.forEach((s, i) => {
    if (s.entryId !== entryId) return
    const sOffset = Number(s.key.slice(s.key.lastIndexOf(':') + 1))
    if (sOffset <= offset || best === -1) best = i
  })
  return best === -1 ? slides.length - 1 : best
}

/**
 * A position whose entry is gone from `next` (a branch switch, a deleted narration) moves to
 * the nearest slide before it in `prev` that `next` still has, so the reader stays at the
 * point the two diverge rather than jumping to the end. Any other key is returned as it is.
 */
export function relocateKey(prev: Slide[], next: Slide[], key: string | null): string | null {
  if (!key) return key
  const entryId = key.slice(0, key.lastIndexOf(':'))
  const surviving = new Set(next.map((s) => s.entryId))
  if (surviving.has(entryId)) return key
  for (let i = findSlideIndex(prev, key); i >= 0; i--) {
    if (surviving.has(prev[i].entryId)) return prev[i].key
  }
  return null
}

/**
 * The backdrop for `index`: the image of the nearest slide at or before it whose image
 * `usable` accepts — one still generating is skipped, so the previous scene stays up.
 */
export function backdropImageId(
  slides: Slide[],
  index: number,
  usable: (imageId: string) => boolean = () => true,
): string | null {
  for (let i = Math.min(index, slides.length - 1); i >= 0; i--) {
    const id = slides[i].imageId
    if (id && usable(id)) return id
  }
  return null
}
