import type { GeniSelection } from '#/genius/selection'
import type { PreviewWorld } from '#/genius/preview/world'

/**
 * The messages between Studio (the parent page) and the preview frame (`/preview-frame`, a same-origin iframe that holds the
 * generated CRM in its own in-memory stores). Everything is validated on arrival: only messages from the page's own origin
 * and from the expected window are accepted, and a selection is re-parsed with `parseSelections` before it is used.
 */
export const FRAME_PATH = '/preview-frame'
export const OVERVIEW_PAGE = '__overview'

export type ToFrame =
  | { t: 'geni:world'; world: PreviewWorld; page?: string }
  | { t: 'geni:page'; page: string }
  | { t: 'geni:select-mode'; on: boolean }
  /** the targets held as chips in the composer (AI ids): outlined softly; the frame keeps the latest as its current one */
  | { t: 'geni:selection'; selections: GeniSelection[] }
  | { t: 'geni:clear' }
  /** the live workspace frame only: open this page of the app inside the frame */
  | { t: 'geni:navigate'; to: string }

export type FromFrame =
  | { t: 'geni:ready' }
  | { t: 'geni:page'; page: string }
  /** "Ask Geni about this" was pressed */
  | { t: 'geni:ask'; selection: GeniSelection }
  /** the current selection changed (null: cleared, for example with Esc) */
  | { t: 'geni:select'; selection: GeniSelection | null }
  | { t: 'geni:error'; message: string }
  /** the live workspace frame only: the page it is showing now (it changes whenever the person navigates inside it) */
  | { t: 'geni:location'; path: string }

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object'

export function isToFrame(v: unknown): v is ToFrame {
  return isObj(v) && typeof v.t === 'string' && v.t.startsWith('geni:') && ['geni:world', 'geni:page', 'geni:select-mode', 'geni:selection', 'geni:clear', 'geni:navigate'].includes(v.t)
}

export function isFromFrame(v: unknown): v is FromFrame {
  return isObj(v) && typeof v.t === 'string' && ['geni:ready', 'geni:page', 'geni:ask', 'geni:select', 'geni:error', 'geni:location'].includes(v.t)
}
