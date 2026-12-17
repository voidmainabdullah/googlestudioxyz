import type { CrmRecord, Module } from '#/types'

/** The first filled email, phone and website of a record (by field type). Pure. */
export function contactChannels(m: Module, r: CrmRecord): { email?: string; phone?: string; website?: string } {
  const first = (type: string) => {
    for (const f of m.fields) {
      if (f.type !== type) continue
      const v = r.data[f.id]
      if (typeof v === 'string' && v.trim()) return v.trim()
    }
    return undefined
  }
  return { email: first('email'), phone: first('phone'), website: first('website') }
}

/** Opens a tel:, mailto:, sms: or web link the way the browser expects (new tab for web links). */
export function openExternal(url: string) {
  if (typeof window === 'undefined') return
  if (/^https?:/i.test(url)) {
    window.open(url, '_blank', 'noopener,noreferrer')
    return
  }
  const a = document.createElement('a')
  a.href = url
  a.rel = 'noopener'
  document.body.appendChild(a)
  a.click()
  a.remove()
}
