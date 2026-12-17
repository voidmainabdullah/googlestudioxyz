/**
 * The live workspace inside Genius Studio's preview panel: the real app (spaces, modules, pages, records) in a same-origin iframe,
 * next to the chat. The frame is the same app running with the same signed-in session and the same data, only with the app's own
 * outer chrome (icon rail, top bar, Genius launcher) left out. It is recognised by its window name, which stays the same while the
 * person navigates inside it (a query string would be lost on the first link).
 */
export const EMBED_NAME = 'zedue-workspace-embed'
export const EMBED_START = '/overview'

export const isEmbedded = (): boolean => {
  try {
    return typeof window !== 'undefined' && window.parent !== window && window.name === EMBED_NAME
  } catch {
    return false
  }
}

/** a page of this app: an absolute path, never another site, never Genius itself (the chat is already next to the frame) */
export function embedPathOk(to: unknown): to is string {
  return typeof to === 'string' && to.length <= 300 && /^\/(?!\/)[^\s\\]*$/.test(to) && !/^\/(genius|login|signup|api)(\/|\?|#|$)/.test(to)
}
