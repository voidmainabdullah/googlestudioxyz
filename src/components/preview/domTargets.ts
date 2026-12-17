import type { PreviewTarget } from '#/genius/preview/world'

/**
 * What can be pointed at in the preview, found from the DOM. Only four kinds of thing can be selected, because only these mean
 * something precise to the AI: a MODULE (a module page), a FORM, a FIELD (a form field or a table column header) and DATA (a
 * record's value in a table cell or a record row). The components carry `data-geni-*` markers; text, buttons, headings and the
 * rest of the page are not selectable, so a click on them selects the nearest enclosing marked thing (or nothing).
 * `chainAt` returns the innermost target first and every enclosing one after it, so the person can step outwards ("select
 * parent") from a value to its field, or from a field to its form or module.
 */
export interface ChainItem {
  target: PreviewTarget
  el: Element
  /** what the hover tag and the action bar say: "Module: Tenants", "Text: Heading" */
  display: string
}

const MARKED = '[data-geni-kind]'
const UI = '[data-geni-ui]'

const squash = (s: string) => s.replace(/\s+/g, ' ').trim()

const attrOf = (el: Element, name: string) => el.closest(`[${name}]`)?.getAttribute(name) ?? undefined

function context(el: Element) {
  return {
    moduleId: attrOf(el, 'data-geni-module') || undefined,
    formId: attrOf(el, 'data-geni-form') || undefined,
    recordId: attrOf(el, 'data-geni-record') || undefined,
  }
}

function markedItem(el: Element): ChainItem | null {
  const kind = el.getAttribute('data-geni-kind') as PreviewTarget['kind'] | null
  if (!kind || !['module', 'form', 'field', 'data'].includes(kind)) return null
  const raw = el.getAttribute('data-geni-label') ?? kind
  const cut = raw.indexOf(': ')
  const role = cut > 0 ? raw.slice(0, cut) : kind[0].toUpperCase() + kind.slice(1)
  const label = cut > 0 ? raw.slice(cut + 2) : raw
  const ctx = context(el)
  const target: PreviewTarget = { kind, label, role, moduleId: el.getAttribute('data-geni-module') || ctx.moduleId }
  if (kind === 'form') target.formId = el.getAttribute('data-geni-form') || undefined
  else target.formId = ctx.formId
  if (kind === 'field') target.fieldId = el.getAttribute('data-geni-field') || undefined
  if (kind === 'data') {
    target.fieldId = el.getAttribute('data-geni-field') || undefined
    target.recordId = el.getAttribute('data-geni-record') || ctx.recordId
    target.text = squash(el.textContent ?? '').slice(0, 300) || undefined
  }
  return { target, el, display: `${role}: ${label}` }
}

export const targetKey = (t: PreviewTarget) => [t.kind, t.moduleId ?? '', t.formId ?? '', t.fieldId ?? '', t.recordId ?? ''].join('|')

/** Every target under a point, innermost first. Empty for the preview's own overlay. */
export function chainAt(start: Element | null): ChainItem[] {
  if (!start || start.closest(UI)) return []
  const out: ChainItem[] = []
  const seen = new Set<string>()
  const add = (i: ChainItem | null) => {
    if (!i) return
    const k = targetKey(i.target)
    if (seen.has(k)) return
    seen.add(k)
    out.push(i)
  }
  for (let n: Element | null = start; n; n = n.parentElement) if (n.matches(MARKED)) add(markedItem(n))
  return out
}

/** The label a target is shown with once it is only data (no element at hand). */
export function displayOf(t: PreviewTarget): string {
  return `${t.role ?? t.kind[0].toUpperCase() + t.kind.slice(1)}: ${t.label}`
}

const esc = (v: string) => (typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(v) : v.replace(/["\\]/g, '\\$&'))

const visible = (el: Element) => {
  const r = el.getBoundingClientRect()
  return r.width > 0 && r.height > 0
}

/** Find the element a target is drawn as right now (a refresh re-renders everything, so elements are looked up again). Null when it is not on screen. */
export function locateTarget(t: PreviewTarget, root: ParentNode = document): Element | null {
  const all = (sel: string) => [...root.querySelectorAll(sel)].filter(visible)
  // a modal is rendered last and sits on top: prefer the last match
  const best = (list: Element[], ok?: (e: Element) => boolean) => {
    const scoped = ok ? list.filter(ok) : list
    return (scoped.length ? scoped : list).at(-1) ?? null
  }
  switch (t.kind) {
    case 'module':
      return t.moduleId ? best(all(`[data-geni-kind="module"][data-geni-module="${esc(t.moduleId)}"]`)) : null
    case 'form': {
      if (t.formId) {
        const hit = best(all(`[data-geni-kind="form"][data-geni-form="${esc(t.formId)}"]`))
        if (hit) return hit
      }
      return t.moduleId ? best(all(`[data-geni-kind="form"][data-geni-module="${esc(t.moduleId)}"]`)) : best(all('[data-geni-kind="form"]'))
    }
    case 'field': {
      if (!t.fieldId) return null
      const list = all(`[data-geni-kind="field"][data-geni-field="${esc(t.fieldId)}"]`)
      return best(list, (e) => !t.moduleId || attrOf(e, 'data-geni-module') === t.moduleId)
    }
    case 'data': {
      if (!t.recordId) return null
      const f = t.fieldId ? `[data-geni-field="${esc(t.fieldId)}"]` : ''
      return best(all(`[data-geni-kind="data"][data-geni-record="${esc(t.recordId)}"]${f}`))
    }
  }
}
