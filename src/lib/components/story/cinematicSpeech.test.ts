import { describe, it, expect } from 'vitest'
import { slideSpeech, type SlideSpeechSettings } from './cinematicSpeech'

const settings: SlideSpeechSettings = {
  voice: 'narrator',
  provider: 'openai',
  dialogueVoiceEnabled: true,
  dialogueVoice: 'hero',
  excludedCharacters: '',
  removeHtmlTags: false,
  removeAllHtmlContent: false,
  htmlTagsToRemoveContent: '',
}

describe('slideSpeech', () => {
  it('speaks a whole player action in the dialogue voice, quotes and all', () => {
    const action = { entryType: 'user_action' as const, text: 'I shout "Wait!" and run after her.' }
    expect(slideSpeech(action, settings)).toEqual([
      { text: 'I shout "Wait!" and run after her.', voice: 'hero' },
    ])
  })

  it('falls back to the narrator for actions when no dialogue voice is in force', () => {
    const action = { entryType: 'user_action' as const, text: 'I open the door.' }
    for (const off of [
      { dialogueVoiceEnabled: false },
      { provider: 'google' },
      { dialogueVoice: '' },
    ])
      expect(slideSpeech(action, { ...settings, ...off })).toEqual([
        { text: 'I open the door.', voice: 'narrator' },
      ])
  })

  it('still gives the quotes of a narration slide to the dialogue voice', () => {
    const slide = { entryType: 'narration' as const, text: 'She turned. "Run," she said.' }
    expect(slideSpeech(slide, settings).map((s) => s.voice)).toContain('hero')
    expect(slideSpeech(slide, settings)[0].voice).toBe('narrator')
  })
})
