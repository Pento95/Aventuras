export type CinematicMove = 'next' | 'prev' | 'nextEntry' | 'prevEntry' | 'first' | 'last'

const KEY_MOVES = new Map<string, CinematicMove>([
  ['ArrowRight', 'next'],
  [' ', 'next'],
  ['Enter', 'next'],
  ['ArrowLeft', 'prev'],
  ['Backspace', 'prev'],
  ['ArrowDown', 'nextEntry'],
  ['PageDown', 'nextEntry'],
  ['ArrowUp', 'prevEntry'],
  ['PageUp', 'prevEntry'],
  ['Home', 'first'],
  ['End', 'last'],
])

export const keyMove = (key: string): CinematicMove | undefined => KEY_MOVES.get(key)

/** Controls and widgets that handle the arrows, Enter and Space themselves. */
const OWNS_KEYS = [
  'select, button, a, summary',
  '[role="dialog"], [role="alertdialog"]',
  '[role="menu"], [role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"]',
  '[role="listbox"], [role="option"], [role="combobox"], [role="button"]',
  '[role="switch"], [role="checkbox"], [role="radio"], [role="slider"], [role="tab"]',
].join(', ')

/**
 * Whether a key belongs to what has focus rather than to the reader: any control, an open
 * dialog, or a field — except the left and right arrows in an empty field, which still page.
 */
export function keyIsTaken(target: EventTarget | null, key: string): boolean {
  const el = target as HTMLElement | null
  if (!el?.closest) return false
  if (el.isContentEditable || el.closest(OWNS_KEYS)) return true
  const field = el.closest('textarea, input') as HTMLTextAreaElement | HTMLInputElement | null
  if (!field) return false
  return !((key === 'ArrowLeft' || key === 'ArrowRight') && field.value === '')
}
