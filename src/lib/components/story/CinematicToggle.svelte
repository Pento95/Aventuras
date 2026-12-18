<script lang="ts">
  import { ui } from '#lib/stores/ui.svelte.ts'
  import { Button } from '#lib/components/ui/button/index.ts'
  import { Clapperboard } from '@lucide/svelte'

  /** Sits in the same corner of both views: lit in Cinematic, plain in the classic view. */
  const active = $derived(!ui.cinematicClassicView)
</script>

<Button
  variant={active ? 'default' : 'secondary'}
  size="sm"
  class="h-8 w-8 rounded-full shadow-lg sm:h-9 sm:w-9"
  onclick={() => ui.toggleCinematicClassicView()}
  title={active ? 'Classic view — edit, delete and branch entries' : 'Back to Cinematic view'}
  aria-label={active ? 'Switch to classic view' : 'Switch to Cinematic view'}
>
  <Clapperboard class="h-4 w-4 sm:h-5 sm:w-5" />
</Button>
