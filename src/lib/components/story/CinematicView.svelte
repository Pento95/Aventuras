<script lang="ts">
  import { story } from '#lib/stores/story.svelte.ts'
  import { ui } from '#lib/stores/ui.svelte.ts'
  import { settings, STORY_WIDTH_OPTIONS } from '#lib/stores/settings.svelte.ts'
  import { database } from '#lib/services/database.ts'
  import type { EmbeddedImageMeta } from '#lib/types/index.ts'
  import {
    buildSlides,
    findSlideIndex,
    relocateKey,
    backdropImageId,
    clearSlideCache,
  } from '#lib/services/cinematic/index.ts'
  import { parseStoryMarkdown } from '#lib/utils/markdown.ts'
  import { swipe, swipeEdge } from '#lib/utils/swipe.ts'
  import { regenerateOption } from '#lib/utils/storyEntries.ts'
  import { retryImageGeneration, regenerationPrompt } from '#lib/services/ai/image/index.ts'
  import {
    eventBus,
    type ImageQueuedEvent,
    type ImageReadyEvent,
    type TTSQueuedEvent,
  } from '#lib/services/events.ts'
  import { fade } from 'svelte/transition'
  import { untrack } from 'svelte'
  import {
    BookOpen,
    Loader2,
    Volume2,
    Play,
    Pause,
    X,
    ChevronLeft,
    ChevronRight,
    RefreshCw,
    RotateCcw,
    ChevronUp,
    TriangleAlert,
  } from '@lucide/svelte'
  import { Button } from '#lib/components/ui/button/index.ts'
  import EmptyState from '#lib/components/ui/empty-state/empty-state.svelte'
  import ActionInput from './ActionInput.svelte'
  import ActionChoices from './ActionChoices.svelte'
  import CinematicToggle from './CinematicToggle.svelte'
  import RegenerateEntryModal from './RegenerateEntryModal.svelte'
  import { CinematicPlayback } from './cinematicPlayback.svelte.ts'
  import { CinematicImages } from './cinematicImages.svelte.ts'
  import { keyIsTaken, keyMove } from './cinematicKeys.ts'

  /** The left strip of the stage that goes back; the rest goes forward. */
  const BACK_ZONE_RATIO = 0.25
  const LONG_PRESS_MS = 500
  const NAV_FLASH_MS = 450
  const IMAGE_CACHE_LIMIT = 4
  const BACKDROP_FADE_MS = 800

  const storyMaxWidthStyle = $derived.by(() => {
    const maxWidth =
      STORY_WIDTH_OPTIONS.find((o) => o.key === settings.uiSettings.storyMaxWidth)?.maxWidth ??
      '48rem'
    return `max-width: ${maxWidth}`
  })

  const storyId = $derived(story.currentStory?.id ?? null)
  const ttsEnabled = $derived(settings.systemServicesSettings.tts.enabled)

  // ===== Slides =====

  // `null` until the metadata is in: slides cut without it would be rebuilt a moment later.
  let imagesMeta = $state<EmbeddedImageMeta[] | null>(null)
  let metaTicket = 0

  async function loadImagesMeta() {
    const ticket = ++metaTicket
    if (!storyId) return
    try {
      const meta = await database.getEmbeddedImageMetaForStory(storyId)
      if (ticket === metaTicket) imagesMeta = meta
    } catch (err) {
      console.error('[CinematicView] Failed to load image metadata:', err)
      // Without it the story is still readable, only without backdrops.
      if (ticket === metaTicket) imagesMeta ??= []
    }
  }

  // Opening a story mounts this view before its entries replace the previous story's.
  const entriesLoaded = $derived(story.entries.length === 0 || story.entries[0].storyId === storyId)
  const slides = $derived(
    imagesMeta && entriesLoaded
      ? buildSlides(story.entries, imagesMeta, {
          maxChars: settings.uiSettings.cinematicMaxChars,
          minChars: settings.uiSettings.cinematicMinChars,
        })
      : [],
  )

  // ADR(cinematic-mode-is-a-view): the reader's place is a slide key, not an index, so an image
  // re-cutting its entry leaves the reader on the same passage.
  let positionKey = $state<string | null>(null)
  let lastSpokenKey: string | null = null
  const index = $derived(findSlideIndex(slides, positionKey))
  const current = $derived(index >= 0 ? slides[index] : null)
  // A primitive, so an effect reading it does not re-run when a re-cut hands out a new slide.
  const currentKey = $derived(current?.key ?? null)
  const branchId = $derived(story.currentStory?.currentBranchId ?? null)
  const isLast = $derived(slides.length > 0 && index === slides.length - 1)
  const renderedText = $derived(current ? parseStoryMarkdown(current.text) : '')

  let lastStoryId: string | null = null
  $effect(() => {
    if (storyId === lastStoryId) return
    lastStoryId = storyId
    clearSlideCache()
    images.clear()
    imagesMeta = null
    prevSlides = []
    lastBranchId = untrack(() => branchId)
    playback.auto = false
    playback.stop()
    textHidden = false
    positionKey = storyId ? (untrack(() => ui.cinematicPositions[storyId]) ?? null) : null
    // Landing where the reader left off is not a slide change to read aloud.
    lastSpokenKey = positionKey
    void loadImagesMeta()
  })

  // A branch switch lands at the end of the branch, as the classic view does. Otherwise a
  // position whose entry is gone moves back to where the old and new slides diverge, and slides
  // of entries that were not there before move the reader to the first of them when the reader
  // was at the end — as auto-scroll would — or when they carry the action just sent. An entry
  // that was only re-cut (an image arriving) is not new.
  let prevSlides: typeof slides = []
  let lastBranchId: string | null = null
  $effect(() => {
    const next = slides
    const prev = prevSlides
    prevSlides = next
    if (prev.length === 0) return
    const branch = untrack(() => branchId)
    if (branch !== lastBranchId) {
      lastBranchId = branch
      positionKey = null
      return
    }
    const key = untrack(() => positionKey)
    const relocated = relocateKey(prev, next, key)
    if (relocated !== key) positionKey = relocated
    const known = new Set(prev.map((s) => s.entryId))
    const firstNew = next.findIndex((s) => !known.has(s.entryId))
    if (firstNew === -1) return
    const wasAtEnd = findSlideIndex(prev, key) === prev.length - 1
    const sentAction = next.slice(firstNew).some((s) => s.entryType === 'user_action')
    if (wasAtEnd || sentAction) positionKey = next[firstNew].key
  })

  $effect(() => {
    if (storyId && currentKey) ui.setCinematicPosition(storyId, currentKey)
  })

  // ===== Navigation =====

  /** A chevron on the side the reader just moved towards, gone after `NAV_FLASH_MS`. */
  let navFlash = $state<{ dir: 'back' | 'forward'; n: number } | null>(null)
  let navFlashTimer: ReturnType<typeof setTimeout> | null = null

  function flashNav(dir: 'back' | 'forward') {
    navFlash = { dir, n: (navFlash?.n ?? 0) + 1 }
    if (navFlashTimer !== null) clearTimeout(navFlashTimer)
    navFlashTimer = setTimeout(() => (navFlash = null), NAV_FLASH_MS)
  }

  function goTo(nextIndex: number): boolean {
    if (nextIndex < 0 || nextIndex >= slides.length || nextIndex === index) return false
    positionKey = slides[nextIndex].key
    return true
  }
  const next = () => goTo(index + 1)
  const prev = () => goTo(index - 1)

  /** The first slide of the next entry, or of the previous one — of this one if not on it. */
  function nextEntry(): boolean {
    const i = slides.findIndex((s, j) => j > index && s.entryId !== current?.entryId)
    return i !== -1 && goTo(i)
  }
  function prevEntry(): boolean {
    if (!current) return false
    const first = slides.findIndex((s) => s.entryId === current.entryId)
    if (first < index) return goTo(first)
    if (first === 0) return false
    const before = slides[first - 1].entryId
    return goTo(slides.findIndex((s) => s.entryId === before))
  }

  function navigate(move: () => boolean, dir: 'back' | 'forward') {
    if (move()) flashNav(dir)
  }

  // ===== Backdrop =====

  const completeIds = $derived(
    new Set((imagesMeta ?? []).filter((img) => img.status === 'complete').map((img) => img.id)),
  )
  const backdropId = $derived(backdropImageId(slides, index, (id) => completeIds.has(id)))

  const images = new CinematicImages(IMAGE_CACHE_LIMIT)

  $effect(() => {
    const wanted = [backdropId]
    // The next slide's image is on its way before the tap that asks for it.
    const upcoming = slides[index + 1]?.imageId
    if (upcoming && completeIds.has(upcoming)) wanted.push(upcoming)
    untrack(() => {
      for (const id of wanted) if (id) void images.load(id)
    })
  })

  const backdropUrl = $derived.by(() => {
    const url = backdropId ? images.get(backdropId) : null
    return url ? `url(${url})` : null
  })
  // The scene on screen: the previous one stays up while the next is still being fetched.
  let shownBackdrop = $state<string | null>(null)
  $effect(() => {
    if (!backdropId) shownBackdrop = null
    else if (backdropUrl) shownBackdrop = backdropUrl
  })

  const imagePending = $derived(
    !!current?.imageId &&
      !completeIds.has(current.imageId) &&
      !!imagesMeta?.some((img) => img.id === current?.imageId && img.status !== 'failed'),
  )

  let regeneratingBackdrop = $state(false)

  async function regenerateBackdrop() {
    const meta = imagesMeta?.find((img) => img.id === backdropId)
    if (!meta || regeneratingBackdrop) return
    regeneratingBackdrop = true
    try {
      await retryImageGeneration(meta.id, await regenerationPrompt(meta))
    } catch (err) {
      console.error('[CinematicView] Regeneration failed:', err)
      ui.showToast(err instanceof Error ? err.message : 'Image regeneration failed', 'error')
    } finally {
      regeneratingBackdrop = false
    }
  }

  // ===== Retry of the last narration =====

  const lastNarration = $derived(story.entries.findLast((e) => e.type === 'narration') ?? null)
  const entriesLocked = $derived(
    ui.isGenerating ||
      ui.regeneratePending ||
      story.isRetryInProgress ||
      story.isGenerationLeaseHeld,
  )
  const errorPending = $derived(
    !!ui.lastGenerationError && story.entries.at(-1)?.id === ui.lastGenerationError.errorEntryId,
  )
  // Offered on the slides of the latest narration only.
  const regenerate = $derived(
    current && current.entryId === lastNarration?.id
      ? regenerateOption(story.entries, current.entryId, {
          retryScope: ui.retryBackup,
          currentScope: story.currentScope,
          locked: entriesLocked,
          errorEntryId: ui.lastGenerationError?.errorEntryId ?? null,
        })
      : null,
  )

  // No move here: the narration goes, the reader falls back to the action before it, which is
  // the end, and the replacement is then landed on like any new entry.
  function retryNarration() {
    if (!lastNarration || !regenerate) return
    ui.requestRegenerate({ entryId: lastNarration.id, retry: regenerate === 'retry' })
  }

  /** The first slide of the entry being read. */
  const entryStart = $derived(current ? slides.findIndex((s) => s.entryId === current.entryId) : -1)

  // ===== Events =====

  $effect(() => {
    const unsubQueued = eventBus.subscribe<ImageQueuedEvent>('ImageQueued', () => {
      void loadImagesMeta()
    })
    const unsubReady = eventBus.subscribe<ImageReadyEvent>('ImageReady', (event) => {
      // A regenerated image keeps its id; the cached pixels are the old ones.
      images.forget(event.imageId)
      void loadImagesMeta()
    })
    const unsubTTS = eventBus.subscribe<TTSQueuedEvent>('TTSQueued', (event) => {
      // Auto-play itself is the slide-change effect's job; this only lands the reader.
      const first = slides.findIndex((s) => s.entryId === event.entryId)
      if (first !== -1) goTo(first)
    })
    return () => {
      unsubQueued()
      unsubReady()
      unsubTTS()
    }
  })

  // ===== TTS and auto mode =====

  const playback = new CinematicPlayback()

  // On the key: a re-cut of the entry must not restart the reading.
  $effect(() => {
    const key = currentKey
    void ttsEnabled
    if (!playback.auto || !key) return
    // Untracked: playback flips state this effect must not re-run on.
    return untrack(() => playback.pace(current!, () => isLast, next))
  })

  // Outside the auto run, a new slide is read only when auto-play is on.
  $effect(() => {
    const key = positionKey
    if (key === lastSpokenKey) return
    lastSpokenKey = key
    untrack(() => {
      if (playback.auto) return
      playback.stop()
      if (current && ttsEnabled && settings.systemServicesSettings.tts.autoPlay)
        void playback.play(current)
    })
  })

  // ===== Input =====

  let textHidden = $state(false)
  let pressTimer: ReturnType<typeof setTimeout> | null = null
  let pressWasLong = false
  let pressStart: { x: number; y: number } | null = null
  /** A pointer that travelled further than this was scrolling or selecting, not tapping. */
  const TAP_SLOP_PX = 10
  let stage: HTMLDivElement

  function isControl(target: EventTarget | null): boolean {
    return !!(target as HTMLElement | null)?.closest('button, a')
  }

  function handlePointerDown(event: PointerEvent) {
    cancelPress()
    if (!event.isPrimary || event.button !== 0) return
    pressWasLong = false
    pressStart = { x: event.clientX, y: event.clientY }
    if (isControl(event.target)) return
    pressTimer = setTimeout(() => {
      pressWasLong = true
      textHidden = true
    }, LONG_PRESS_MS)
  }

  function cancelPress() {
    if (pressTimer !== null) clearTimeout(pressTimer)
    pressTimer = null
  }

  function handleStageClick(event: MouseEvent) {
    cancelPress()
    if (pressWasLong) {
      pressWasLong = false
      return
    }
    if (textHidden) {
      textHidden = false
      return
    }
    // Controls inside the text box handle their own clicks.
    if (isControl(event.target)) return
    if (
      pressStart &&
      Math.hypot(event.clientX - pressStart.x, event.clientY - pressStart.y) > TAP_SLOP_PX
    )
      return
    if (zoneAt(event.clientX) === 'back') navigate(prev, 'back')
    else navigate(next, 'forward')
  }

  function zoneAt(clientX: number): 'back' | 'forward' {
    const rect = stage.getBoundingClientRect()
    return clientX - rect.left < rect.width * BACK_ZONE_RATIO ? 'back' : 'forward'
  }

  /** With a mouse the zones are invisible, so the one under the pointer shows a faint chevron. */
  let hoverZone = $state<'back' | 'forward' | null>(null)

  function handlePointerMove(event: PointerEvent) {
    if (
      pressTimer !== null &&
      pressStart &&
      Math.hypot(event.clientX - pressStart.x, event.clientY - pressStart.y) > TAP_SLOP_PX
    )
      cancelPress()
    hoverZone =
      event.pointerType === 'mouse' && !isControl(event.target) ? zoneAt(event.clientX) : null
  }

  function handleKeydown(event: KeyboardEvent) {
    if (ui.activePanel !== 'story' || ui.settingsModalOpen) return
    if (event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return
    const move = keyMove(event.key)
    if (!move || keyIsTaken(event.target, event.key)) return
    event.preventDefault()
    if (move === 'next' && textHidden) textHidden = false
    else if (move === 'next') navigate(next, 'forward')
    else if (move === 'prev') navigate(prev, 'back')
    else if (move === 'nextEntry') navigate(nextEntry, 'forward')
    else if (move === 'prevEntry') navigate(prevEntry, 'back')
    else if (move === 'last') navigate(() => goTo(slides.length - 1), 'forward')
    else navigate(() => goTo(0), 'back')
  }

  $effect(() => {
    return () => {
      playback.dispose()
      cancelPress()
      if (navFlashTimer !== null) clearTimeout(navFlashTimer)
    }
  })
</script>

<svelte:window onkeydown={handleKeydown} />

<!-- The corner the classic view keeps its toggle in: start of this narration, the toggle, the backdrop's image -->
{#snippet cornerControls()}
  <div class="flex flex-col items-center gap-2">
    {#if current}
      <Button
        variant="secondary"
        size="sm"
        class="h-8 w-8 rounded-full shadow-lg sm:h-9 sm:w-9"
        disabled={entryStart === index}
        onclick={() => navigate(() => goTo(entryStart), 'back')}
        title="Start of this narration"
        aria-label="Go to the start of this narration"
      >
        <ChevronUp class="h-4 w-4 sm:h-5 sm:w-5" />
      </Button>
    {/if}
    <CinematicToggle />
    {#if backdropId}
      <Button
        variant="secondary"
        size="sm"
        class="h-8 w-8 rounded-full shadow-lg sm:h-9 sm:w-9"
        onclick={regenerateBackdrop}
        disabled={regeneratingBackdrop}
        title="Regenerate this scene image"
        aria-label="Regenerate this scene image"
      >
        <RefreshCw class="h-4 w-4 sm:h-5 sm:w-5 {regeneratingBackdrop ? 'animate-spin' : ''}" />
      </Button>
    {/if}
  </div>
{/snippet}

<div class="relative flex h-full flex-col overflow-hidden bg-black">
  <!-- Stage: backdrop, tap zones, text box -->
  <div
    bind:this={stage}
    class="relative flex flex-1 touch-manipulation flex-col justify-end overflow-hidden select-none"
    onclick={handleStageClick}
    oncontextmenu={(e) => e.preventDefault()}
    onpointerdown={handlePointerDown}
    onpointerup={cancelPress}
    onpointercancel={cancelPress}
    onpointermove={handlePointerMove}
    onpointerleave={() => {
      cancelPress()
      hoverZone = null
    }}
    use:swipe={{
      // A swipe from an edge opens a side panel instead (AppShell).
      onSwipeLeft: (e) => !swipeEdge(e) && navigate(next, 'forward'),
      onSwipeRight: (e) => !swipeEdge(e) && navigate(prev, 'back'),
      threshold: 40,
    }}
    role="presentation"
  >
    <!-- The new scene fades in on top; the old one stays opaque underneath until it has. -->
    {#key shownBackdrop}
      {#if shownBackdrop}
        <div
          class="absolute inset-0 bg-cover bg-center bg-no-repeat"
          style="background-image: {shownBackdrop}"
          in:fade|global={{ duration: BACKDROP_FADE_MS }}
          out:fade|global={{ duration: 0, delay: BACKDROP_FADE_MS }}
        ></div>
      {/if}
    {/key}
    <div
      class="pointer-events-none absolute inset-x-0 bottom-0 h-2/3 bg-gradient-to-t from-black/80 via-black/30 to-transparent transition-opacity"
      class:opacity-0={textHidden}
    ></div>

    {#if hoverZone && !navFlash}
      <div
        class="pointer-events-none absolute inset-y-0 z-20 flex w-1/4 items-center px-4 text-white/40"
        class:left-0={hoverZone === 'back'}
        class:right-0={hoverZone === 'forward'}
        class:justify-end={hoverZone === 'forward'}
        transition:fade={{ duration: 150 }}
      >
        {#if hoverZone === 'back'}
          <ChevronLeft class="h-10 w-10 drop-shadow" />
        {:else}
          <ChevronRight class="h-10 w-10 drop-shadow" />
        {/if}
      </div>
    {/if}

    {#if navFlash}
      {#key navFlash.n}
        <div
          class="nav-flash pointer-events-none absolute inset-y-0 z-20 flex w-1/4 items-center px-4 text-white"
          class:left-0={navFlash.dir === 'back'}
          class:right-0={navFlash.dir === 'forward'}
          class:justify-end={navFlash.dir === 'forward'}
          style="--nav-flash-shift: {navFlash.dir === 'back' ? '-12px' : '12px'}"
        >
          {#if navFlash.dir === 'back'}
            <ChevronLeft class="h-12 w-12 drop-shadow-lg" />
          {:else}
            <ChevronRight class="h-12 w-12 drop-shadow-lg" />
          {/if}
        </div>
      {/key}
    {/if}

    {#if imagesMeta && slides.length === 0 && !ui.isStreaming}
      <div class="absolute bottom-3 left-3 z-20 sm:left-6">
        {@render cornerControls()}
      </div>
      <div class="flex flex-1 items-center justify-center">
        <EmptyState
          icon={BookOpen}
          title="Your adventure begins here..."
          description="Type an action below to start your story."
          class="text-white"
        />
      </div>
    {:else if current && !textHidden}
      <div class="relative z-10 w-full px-3 pb-3 sm:px-6 sm:pb-5">
        <div class="absolute bottom-full left-3 mb-2 sm:left-6">
          {@render cornerControls()}
        </div>
        <div
          class="bg-background/85 border-border/50 sm:bg-background/75 mx-auto rounded-xl border p-4 shadow-lg backdrop-blur-sm sm:p-5 sm:backdrop-blur-md"
          style={storyMaxWidthStyle}
        >
          {#key current.key}
            <div in:fade={{ duration: 200 }}>
              {#if current.entryType === 'user_action'}
                <div class="text-primary mb-1 text-xs font-semibold tracking-wide uppercase">
                  You
                </div>
              {/if}
              <div
                class="story-text prose-content dialogue-highlight max-h-[35dvh] overflow-y-auto sm:max-h-[45vh]"
                class:text-primary={current.entryType === 'user_action'}
                class:border-l-2={current.entryType === 'user_action'}
                class:border-primary={current.entryType === 'user_action'}
                class:pl-3={current.entryType === 'user_action'}
              >
                {@html renderedText}
              </div>
            </div>
          {/key}

          <!-- The error entry is not a slide: without this a failed turn would leave no trace here. -->
          {#if errorPending && isLast && ui.lastGenerationError}
            <div
              class="border-destructive/40 bg-destructive/10 text-destructive mt-3 flex items-center gap-2 rounded-lg border px-3 py-2 text-xs"
              role="alert"
            >
              <TriangleAlert class="h-4 w-4 shrink-0" />
              <span class="flex-1">{ui.lastGenerationError.message}</span>
              <Button
                variant="outline"
                size="sm"
                class="h-7"
                disabled={entriesLocked}
                onclick={() => void ui.triggerRetry()}
              >
                Retry
              </Button>
            </div>
          {/if}

          <div class="text-muted-foreground mt-2 flex items-center gap-1 text-xs sm:mt-3">
            {#if ui.isGenerating}
              <Loader2 class="h-3.5 w-3.5 animate-spin" />
              <span>{ui.generationStatus || 'Narrating…'}</span>
            {:else}
              <span class="tabular-nums">{index + 1} / {slides.length}</span>
              {#if imagePending}
                <Loader2 class="ml-1 h-3.5 w-3.5 animate-spin" />
                <span>image on the way…</span>
              {/if}
            {/if}
            <span class="flex-1"></span>
            {#if regenerate}
              <Button
                variant="ghost"
                size="icon"
                class="h-9 w-9 text-amber-500 hover:text-amber-600 sm:h-7 sm:w-7"
                onclick={retryNarration}
                title="Generate a different response"
                aria-label="Generate a different response"
              >
                <RotateCcw class="h-4 w-4" />
              </Button>
            {/if}
            <Button
              variant="ghost"
              size="icon"
              class="h-9 w-9 sm:h-7 sm:w-7"
              onclick={() => playback.toggleAuto()}
              title={playback.auto ? 'Stop auto-advance' : 'Auto-advance'}
              aria-label={playback.auto ? 'Stop auto-advance' : 'Auto-advance'}
              aria-pressed={playback.auto}
            >
              {#if playback.auto}<Pause class="h-4 w-4" />{:else}<Play class="h-4 w-4" />{/if}
            </Button>
            {#if ttsEnabled}
              <Button
                variant="ghost"
                size="icon"
                class="h-9 w-9 sm:h-7 sm:w-7"
                onclick={() => current && playback.toggle(current)}
                title={playback.busy ? 'Stop narration' : 'Narrate this slide'}
                aria-label={playback.busy ? 'Stop narration' : 'Narrate this slide'}
              >
                {#if playback.generating}
                  <Loader2 class="h-4 w-4 animate-spin" />
                {:else if playback.playing}
                  <X class="h-4 w-4" />
                {:else}
                  <Volume2 class="h-4 w-4" />
                {/if}
              </Button>
            {/if}
          </div>
        </div>
      </div>
    {:else if ui.isStreaming || ui.isGenerating}
      <div class="relative z-10 w-full px-3 pb-3 sm:px-6 sm:pb-5">
        <div class="absolute bottom-full left-3 mb-2 sm:left-6">
          {@render cornerControls()}
        </div>
        <div
          class="bg-background/75 text-muted-foreground mx-auto flex items-center gap-2 rounded-xl p-4 text-sm backdrop-blur-md"
          style={storyMaxWidthStyle}
        >
          <Loader2 class="h-4 w-4 animate-spin" />
          <span>{ui.generationStatus || 'Narrating…'}</span>
        </div>
      </div>
    {/if}
  </div>

  <!-- Action area -->
  <div
    class="border-border bg-background/70 sm:bg-background/60 relative z-10 border-t px-3 pt-2 pb-1 backdrop-blur-sm sm:pt-3 sm:pr-8 sm:pb-2 sm:pl-6 sm:backdrop-blur-md"
  >
    <div class="mx-auto" style={storyMaxWidthStyle}>
      {#if isLast && !ui.isStreaming && !ui.isGenerating && story.storyMode === 'adventure' && !settings.uiSettings.disableSuggestions}
        <div class="max-h-[25dvh] overflow-y-auto pb-2 sm:max-h-[30vh]">
          <ActionChoices />
        </div>
      {/if}
      <ActionInput />
    </div>
  </div>
</div>

<RegenerateEntryModal />

<style>
  .nav-flash {
    animation: nav-flash 450ms ease-out forwards;
  }
  @keyframes nav-flash {
    from {
      opacity: 0.85;
      transform: translateX(0);
    }
    to {
      opacity: 0;
      transform: translateX(var(--nav-flash-shift));
    }
  }
</style>
