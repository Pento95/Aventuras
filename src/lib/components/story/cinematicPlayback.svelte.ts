import { aiTTSService } from '#lib/services/ai/utils/TTSService.ts'
import type { Slide } from '#lib/services/cinematic/index.ts'
import { settings } from '#lib/stores/settings.svelte.ts'
import { ui } from '#lib/stores/ui.svelte.ts'
import { slideSpeech } from './cinematicSpeech.ts'

/** Auto-run pace without TTS: reading time per character, with a floor per slide. */
const AUTO_MS_PER_CHAR = 60
const AUTO_MIN_MS = 2500

/** TTS for one Cinematic slide at a time, and the auto run that reads slide after slide. */
export class CinematicPlayback {
  generating = $state(false)
  playing = $state(false)
  auto = $state(false)
  #ticket = 0
  #timer: ReturnType<typeof setTimeout> | null = null

  get busy(): boolean {
    return this.generating || this.playing
  }

  stop(): void {
    this.#ticket++
    if (this.busy) aiTTSService.stopPlayback()
    this.playing = false
    this.generating = false
  }

  /** Reads `slide` aloud. Resolves `true` when it was read to the end. */
  async play(slide: Slide): Promise<boolean> {
    const ttsSettings = settings.systemServicesSettings.tts
    if (!ttsSettings.enabled) return false

    this.stop()
    const ticket = this.#ticket
    this.generating = true
    try {
      await aiTTSService.initialize(ttsSettings)
      const segments = slideSpeech(slide, ttsSettings)
      if (ticket !== this.#ticket) return false
      if (segments.length === 0) return true
      this.generating = false
      this.playing = true
      await aiTTSService.generateAndPlay(segments)
      return ticket === this.#ticket
    } catch (error) {
      // Stopping cancels the speech, which some providers report as an error.
      if (ticket !== this.#ticket) return false
      console.error('[CinematicPlayback] TTS failed:', error)
      ui.showToast(error instanceof Error ? error.message : 'Failed to play narration', 'error')
      return false
    } finally {
      if (ticket === this.#ticket) {
        this.playing = false
        this.generating = false
      }
    }
  }

  /** Stops what is playing, which also ends the auto run it was pacing; else reads `slide`. */
  toggle(slide: Slide): void {
    if (this.busy) {
      this.auto = false
      this.stop()
    } else {
      void this.play(slide)
    }
  }

  toggleAuto(): void {
    this.auto = !this.auto
    if (!this.auto) this.stop()
  }

  /**
   * One step of the auto run: reads `slide` — aloud when TTS is on, by the clock otherwise —
   * then advances, or ends the run on the last slide or a failed read. Returns its cancel.
   */
  pace(slide: Slide, isLast: () => boolean, advance: () => void): () => void {
    let cancelled = false
    if (settings.systemServicesSettings.tts.enabled) {
      void this.play(slide).then((finished) => {
        if (cancelled || !this.auto) return
        if (!finished || isLast()) this.auto = false
        else advance()
      })
    } else {
      const wait = Math.max(AUTO_MIN_MS, slide.text.length * AUTO_MS_PER_CHAR)
      this.#timer = setTimeout(() => {
        if (isLast()) this.auto = false
        else advance()
      }, wait)
    }
    return () => {
      cancelled = true
      this.#clearTimer()
      this.stop()
    }
  }

  dispose(): void {
    this.#clearTimer()
    this.stop()
  }

  #clearTimer(): void {
    if (this.#timer !== null) clearTimeout(this.#timer)
    this.#timer = null
  }
}
