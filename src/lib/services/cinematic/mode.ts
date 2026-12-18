import type { StorySettings } from '#lib/types/index.ts'
import { storyImageMode } from '#lib/utils/image.ts'

type CinematicFields = Pick<
  StorySettings,
  'cinematicMode' | 'visualProseMode' | 'imageGenerationMode' | 'backgroundImagesEnabled'
>

/** Cinematic reads plain text over the story's images: Visual Prose or Text Only rule it out. */
export function isCinematicStory(settings: CinematicFields | null | undefined): boolean {
  return (
    !!settings?.cinematicMode && !settings.visualProseMode && storyImageMode(settings) !== 'none'
  )
}

/**
 * `patch` plus what keeps the Cinematic exclusions true once it is applied to `current`: a
 * flag Cinematic cannot honour is cleared, and background images go while it is on.
 */
export function withCinematicRules<T extends Partial<StorySettings>>(
  current: CinematicFields | null | undefined,
  patch: T,
): T {
  const next = { ...current, ...patch }
  if (!next.cinematicMode) return patch
  if (!isCinematicStory(next)) return { ...patch, cinematicMode: false }
  return next.backgroundImagesEnabled ? { ...patch, backgroundImagesEnabled: false } : patch
}
