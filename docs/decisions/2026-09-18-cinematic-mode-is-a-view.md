---
summary:
  "Keep Cinematic mode a view: cut slides from entries and image metadata on every render, persist
  only the story's flag, and hold the reader's place as a slide key, never an index."
scope: [src/lib/services/cinematic]
---

# Cinematic mode is a view over the story, not a second copy of it

## Context and Problem Statement

Cinematic mode reads a story one slide at a time — a paragraph, or a piece of one — over the most
recent scene image, visual-novel style. A slide is not something the story stores, and images keep
arriving after the text they belong to. What does the mode own, and how do a slide and the reader's
place in it stay valid while the story changes underneath?

## Considered Options

- A view: slides recomputed from entries and image metadata, the place kept as a slide key
- Slides stored per entry, cut once when the narration lands
- The place kept as an index into the slide list

## Decision Outcome

Chosen option: "A view", because nothing has to be migrated, synced or exported, and the story can
switch between Cinematic and the classic view at any point for free. Its only persisted effect is
`StorySettings.cinematicMode`.

- **Cutting** (`slides.ts`). Every paragraph is at least one slide. A paragraph is cut after each
  image anchor `findImageAnchors` returns, the positions the renderer lifts out, so the two agree. A
  piece over `cinematicMaxChars` is cut at a sentence end, greedily, never inside a quote: either
  half would read as an unterminated quote, losing its colour on screen and its voice in TTS. A
  single sentence over the limit stays whole. Above `cinematicMinChars`, a short slide pulls in the
  next whole paragraph of its entry, never past the maximum and never joining two slides that both
  carry an image.
- **Images.** An agentic image goes with the piece its passage starts in; the match is tightened
  first, since it starts on the separator before its first word and stops short of the full stop. A
  `<pic>` tag has no text: its image goes with the text before it, and a tag on its own line with
  the previous slide, or waits, in reading order, for the next slide without one. A slide holds one
  image, so one left waiting when its entry ends is dropped.
- **Place.** A slide's key is `entryId:offset`. An image arriving re-cuts its entry, so a key that
  is gone lands on the nearest earlier slide of the same entry; one whose entry is gone (a deleted
  narration) lands where the old and new slides diverge. A branch switch lands at the branch's end,
  as the classic view does. New entries move the reader only when they were at the end, or when they
  carry the action just sent.
- **Backdrop**: the nearest complete image at or before the slide. One still generating is skipped
  so the previous scene stays up. Pixels are fetched per image and a few are kept: the metadata
  carries none, which keeps a long story off the WebView heap.
- **Exclusions.** Visual Prose is HTML with no paragraphs to cut, a Text Only story has no backdrop,
  and generated backgrounds would fight it. `withCinematicRules` keeps these true in every settings
  write that can break them (story settings, a cloned template, story creation): it clears a flag
  Cinematic cannot honour and turns backgrounds off while it is on, in the same write, because two
  writes in a row race on `currentStory.settings`. `isCinematicStory` shows any other combination
  (older data, sync) in the classic view.
- **What stays classic.** Editing, deleting, branching and image regeneration by prompt live only in
  the classic view, a toggle away. Retrying the last narration goes through the same
  `RegenerateEntryModal` and rules (`regenerateOption`). A failed turn's error entry is not a slide,
  so the view shows the tracked error with its Retry instead.

### Consequences

- Good, because the mode adds no schema, sync or export surface.
- Good, because the same story reads the same in both views at any moment.
- Bad, because every content or image change re-cuts its entry; `buildSlides` memoises per entry on
  content, image signature and limits to keep that cheap.
- Bad, because a reader's place lives only in memory (`ui.cinematicPositions`) and is lost on
  restart; the view then opens at the end.

## More Information

Slides stored per entry would need re-cutting on every image arrival and every limit change anyway,
and a stored cut goes stale. An index shifts whenever an earlier entry is re-cut, moving the reader
to a different passage without any input.
