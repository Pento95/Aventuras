import type { Slide } from '#lib/services/cinematic/index.ts'
import {
  prepareTTSSegments,
  resolveDialogueVoice,
  resolveTTSSanitizeOptions,
  type TTSTextSettings,
} from '#lib/services/ai/utils/ttsText.ts'
import type { TTSSegment } from '#lib/services/ai/utils/TTSService.ts'
import { sanitizeTextForTTS } from '#lib/utils/htmlSanitize.ts'

export interface SlideSpeechSettings extends TTSTextSettings {
  voice: string
  provider: string
  dialogueVoiceEnabled: boolean
  dialogueVoice: string
}

/**
 * What to say for one slide. A player action is the player speaking, so the whole of it takes
 * the dialogue voice when there is one; narration splits its quotes off as usual.
 */
export function slideSpeech(
  slide: Pick<Slide, 'text' | 'entryType'>,
  settings: SlideSpeechSettings,
): TTSSegment[] {
  const text = sanitizeTextForTTS(slide.text, resolveTTSSanitizeOptions(settings, false))
  const dialogueVoice = resolveDialogueVoice(settings)
  if (slide.entryType === 'user_action') {
    return prepareTTSSegments(text, {
      narratorVoice: dialogueVoice ?? settings.voice,
      excludedCharacters: settings.excludedCharacters,
    })
  }
  return prepareTTSSegments(text, {
    narratorVoice: settings.voice,
    dialogueVoice,
    excludedCharacters: settings.excludedCharacters,
  })
}
