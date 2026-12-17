import { create } from 'zustand'
import { SELECTION_LIMITS, parseSelections, selectionKey, type GeniSelection } from '#/genius/selection'

/**
 * What the person pointed at in the Studio preview and added to the next message: the chips above the composer, plus whether
 * select mode is on. Held in memory only (a selection is about the preview in front of you, not something to keep), and cleared
 * when the message is sent or the project changes.
 */
interface State {
  chips: GeniSelection[]
  selectMode: boolean
  /** bumps every time a chip is added, so the composer can focus itself */
  addedAt: number
  setSelectMode: (on: boolean) => void
  /** add a chip; false when it was a duplicate or the limit is reached */
  add: (s: GeniSelection) => boolean
  remove: (key: string) => void
  clear: () => void
}

export const useStudioSelection = create<State>((set, get) => ({
  chips: [],
  selectMode: false,
  addedAt: 0,
  setSelectMode: (selectMode) => set({ selectMode }),
  add: (s) => {
    const [ok] = parseSelections([s])
    if (!ok) return false
    const key = selectionKey(ok)
    const { chips } = get()
    if (chips.some((c) => selectionKey(c) === key) || chips.length >= SELECTION_LIMITS.count) return false
    set({ chips: [...chips, ok], addedAt: Date.now() })
    return true
  },
  remove: (key) => set((st) => ({ chips: st.chips.filter((c) => selectionKey(c) !== key) })),
  clear: () => set({ chips: [] }),
}))

/** The chips of the message being sent, taken out of the store (they belong to that message from now on). */
export function takeSelections(): GeniSelection[] {
  const { chips } = useStudioSelection.getState()
  if (chips.length) useStudioSelection.getState().clear()
  return chips
}

/** A short human label for a chip: "Field: Email", "Module: Tenants", "Data: Ahmed · Email". */
export function chipLabel(s: GeniSelection): string {
  const name = s.label.length > 28 ? `${s.label.slice(0, 27)}…` : s.label
  switch (s.kind) {
    case 'module':
      return `Module: ${name}`
    case 'form':
      return `Form: ${name.replace(/^form:\s*/i, '')}`
    case 'field':
      return `Field: ${name}`
    case 'data':
      return `Data: ${name}`
  }
}
