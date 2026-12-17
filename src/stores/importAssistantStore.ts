import { create } from 'zustand'
import type { ImportSource } from '#/imports/mapping'

/** One import waiting for review: where the rows came from, and (when known) which module they are for. */
export interface ImportRequest {
  source: ImportSource
  moduleId?: string
  /** how the rows were obtained, shown in the assistant */
  origin: 'file' | 'geni'
}

interface State {
  request: ImportRequest | null
  open: (r: ImportRequest) => void
  close: () => void
}

export const useImportAssistant = create<State>((set) => ({
  request: null,
  open: (request) => set({ request }),
  close: () => set({ request: null }),
}))
