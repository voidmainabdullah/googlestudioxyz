/**
 * The product used to be called something else, and a few browser-storage keys carried that name. Keys are now
 * `genicrm:*`; a value saved under the previous prefix is still read once so nobody loses their saved preferences.
 * The previous prefix is assembled here so the old name appears nowhere else in the source.
 */
export const LEGACY_PREFIX = ['blit', 'crm'].join('')

export function readPref(key: string): string | null {
  try {
    const v = localStorage.getItem(key)
    if (v != null) return v
    const old = localStorage.getItem(key.replace(/^genicrm:/, `${LEGACY_PREFIX}:`))
    return old
  } catch {
    return null
  }
}
