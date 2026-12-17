import { create } from 'zustand'
import { uid } from '#/utils/id'

export interface Toast {
  id: string
  kind: 'success' | 'error' | 'info' | 'warning'
  title: string
  message?: string
  /** one button on the toast (e.g. Undo); pressing it runs the callback and dismisses the toast */
  action?: { label: string; onClick: () => void }
  /** how long it stays, in ms */
  duration?: number
}

export interface ConfirmOptions {
  title: string
  message?: string
  confirmLabel?: string
  danger?: boolean
  /** if set the user must type this text to confirm */
  requireText?: string
  /** an alert: one button (the confirm label, "OK" by default) and no cancel */
  hideCancel?: boolean
}

interface ConfirmState extends ConfirmOptions {
  resolve: (v: boolean) => void
}

/** A question with a typed answer (what window.prompt did). Resolves to the text, or null when cancelled. */
export interface PromptOptions {
  title: string
  message?: string
  label?: string
  initial?: string
  placeholder?: string
  confirmLabel?: string
  multiline?: boolean
  /** return a message to refuse the answer and keep the dialog open */
  validate?: (value: string) => string | undefined
  /** an empty answer is allowed (default: it is not) */
  allowEmpty?: boolean
}

interface PromptState extends PromptOptions {
  resolve: (v: string | null) => void
}

interface UiState {
  toasts: Toast[]
  confirmState: ConfirmState | null
  promptState: PromptState | null
  mobileNavOpen: boolean
  commandOpen: boolean
  /** the Account settings popup: null when closed, otherwise the section on show */
  settingsSection: string | null
  /** the Advanced data search popup, with the text it starts with */
  advancedSearch: { text: string } | null
  newProjectOpen: boolean
  openRecord: { moduleId: string; recordId: string } | null
  newRecordModuleId: string | null
  newRecordInitial: Record<string, unknown> | undefined
  pushToast: (t: Omit<Toast, 'id'>) => string
  dismissToast: (id: string) => void
  askConfirm: (o: ConfirmOptions) => Promise<boolean>
  closeConfirm: (v: boolean) => void
  askPrompt: (o: PromptOptions) => Promise<string | null>
  closePrompt: (v: string | null) => void
  setMobileNav: (v: boolean) => void
  setCommandOpen: (v: boolean) => void
  openSettings: (section?: string) => void
  setSettingsSection: (section: string) => void
  closeSettings: () => void
  openAdvancedSearch: (text?: string) => void
  closeAdvancedSearch: () => void
  setNewProjectOpen: (v: boolean) => void
  showRecord: (moduleId: string, recordId: string) => void
  closeRecord: () => void
  startNewRecord: (moduleId: string | null, initial?: Record<string, unknown>) => void
}

export const useUiStore = create<UiState>((set, get) => ({
  toasts: [],
  confirmState: null,
  promptState: null,
  mobileNavOpen: false,
  commandOpen: false,
  settingsSection: null,
  advancedSearch: null,
  newProjectOpen: false,
  openRecord: null,
  newRecordModuleId: null,
  newRecordInitial: undefined,
  pushToast: (t) => {
    const id = uid('toast')
    set((s) => ({ toasts: [...s.toasts.slice(-4), { ...t, id }] }))
    setTimeout(() => get().dismissToast(id), t.duration ?? (t.kind === 'error' ? 7000 : 3800))
    return id
  },
  dismissToast: (id) => set((s) => ({ toasts: s.toasts.filter((x) => x.id !== id) })),
  askConfirm: (o) =>
    new Promise<boolean>((resolve) => {
      get().confirmState?.resolve(false)
      set({ confirmState: { ...o, resolve } })
    }),
  closeConfirm: (v) => {
    const c = get().confirmState
    if (c) c.resolve(v)
    set({ confirmState: null })
  },
  askPrompt: (o) =>
    new Promise<string | null>((resolve) => {
      get().promptState?.resolve(null)
      set({ promptState: { ...o, resolve } })
    }),
  closePrompt: (v) => {
    const p = get().promptState
    if (p) p.resolve(v)
    set({ promptState: null })
  },
  setMobileNav: (v) => set({ mobileNavOpen: v }),
  setCommandOpen: (v) => set({ commandOpen: v }),
  openSettings: (section = 'account') => set({ settingsSection: section, mobileNavOpen: false }),
  setSettingsSection: (section) => set({ settingsSection: section }),
  closeSettings: () => set({ settingsSection: null }),
  openAdvancedSearch: (text = '') => set({ advancedSearch: { text }, commandOpen: false }),
  closeAdvancedSearch: () => set({ advancedSearch: null }),
  setNewProjectOpen: (v) => set({ newProjectOpen: v }),
  showRecord: (moduleId, recordId) => set({ openRecord: { moduleId, recordId } }),
  closeRecord: () => set({ openRecord: null }),
  startNewRecord: (moduleId, initial) => set({ newRecordModuleId: moduleId, newRecordInitial: initial }),
}))
