import { describe, it, expect } from 'vitest'
import { isCinematicStory, withCinematicRules } from './mode'

const on = { cinematicMode: true, imageGenerationMode: 'agentic' as const }

describe('isCinematicStory', () => {
  it('is off for a flag it cannot honour', () => {
    expect(isCinematicStory(on)).toBe(true)
    expect(isCinematicStory({ ...on, imageGenerationMode: undefined })).toBe(false)
    expect(isCinematicStory({ ...on, visualProseMode: true })).toBe(false)
  })
})

describe('withCinematicRules', () => {
  it('turns background images off when a choice makes a latent flag take effect', () => {
    // A legacy Text Only story with the flag and backgrounds both on.
    const legacy = { cinematicMode: true, backgroundImagesEnabled: true }
    expect(withCinematicRules(legacy, { imageGenerationMode: 'agentic' })).toEqual({
      imageGenerationMode: 'agentic',
      backgroundImagesEnabled: false,
    })
  })

  it('clears a flag the result cannot honour, leaving the rest of the patch alone', () => {
    expect(withCinematicRules(on, { imageGenerationMode: 'none' })).toEqual({
      imageGenerationMode: 'none',
      cinematicMode: false,
    })
    expect(withCinematicRules(undefined, { ...on, visualProseMode: true })).toMatchObject({
      cinematicMode: false,
      visualProseMode: true,
    })
  })
})
