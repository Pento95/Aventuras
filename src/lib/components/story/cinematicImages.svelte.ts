import { SvelteMap } from 'svelte/reactivity'
import { database } from '#lib/services/database.ts'
import { normalizeImageDataUrl } from '#lib/utils/image.ts'

/**
 * Scene pixels for the Cinematic backdrop, a few images at a time: the metadata the view
 * holds carries none, which keeps a long story's images off the WebView heap. Most recently
 * used last; a fetch already on its way is shared.
 */
export class CinematicImages {
  #urls = new SvelteMap<string, string>()
  // eslint-disable-next-line svelte/prefer-svelte-reactivity -- bookkeeping, never rendered
  #inFlight = new Map<string, { promise: Promise<void>; token: symbol }>()
  #limit: number

  constructor(limit: number) {
    this.#limit = limit
  }

  /** The image as a data URL, once loaded. Reactive. */
  get(id: string): string | null {
    return this.#urls.get(id) ?? null
  }

  load(id: string): Promise<void> {
    const hit = this.#urls.get(id)
    if (hit !== undefined) {
      this.#urls.delete(id)
      this.#urls.set(id, hit)
      return Promise.resolve()
    }
    const pending = this.#inFlight.get(id)
    if (pending) return pending.promise

    const token = Symbol(id)
    const promise = this.#fetch(id, token).finally(() => {
      if (this.#inFlight.get(id)?.token === token) this.#inFlight.delete(id)
    })
    this.#inFlight.set(id, { promise, token })
    return promise
  }

  /** Drops `id`, and a fetch of it still on its way: a regenerated image keeps its id. */
  forget(id: string): void {
    this.#urls.delete(id)
    this.#inFlight.delete(id)
  }

  clear(): void {
    this.#urls.clear()
    this.#inFlight.clear()
  }

  async #fetch(id: string, token: symbol): Promise<void> {
    try {
      const url = normalizeImageDataUrl((await database.getEmbeddedImage(id))?.imageData)
      // Forgotten or cleared meanwhile: the bytes may be the old image.
      if (!url || this.#inFlight.get(id)?.token !== token) return
      this.#urls.set(id, url)
      if (this.#urls.size > this.#limit) {
        const oldest = this.#urls.keys().next().value
        if (oldest !== undefined && oldest !== id) this.#urls.delete(oldest)
      }
    } catch (err) {
      console.error('[CinematicImages] Failed to load image:', err)
    }
  }
}
