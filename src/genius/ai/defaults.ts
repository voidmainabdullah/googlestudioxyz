/**
 * Completing what a model reliably leaves out or writes loosely, BEFORE validation, so the design is not sent back for repair over
 * things the application knows the answer to. Every change is meaning-preserving and is written to `notes` (shown to the person,
 * never hidden). Nothing here invents content: ids are respelled, missing required keys get their documented default.
 *
 *  - option and stage ids: "New Lead" -> new_lead (the label is kept as it was)
 *  - relationship deletePolicy missing -> restrict (the safe choice: it blocks the delete)
 *  - dashboard component: definition (what it measures, built from its own title and aggregate), refresh, size, aggregate
 *  - meta: name, domain, locale, timezone, currency from what the request and the workspace say
 */
type Obj = Record<string, any>

export const snake = (v: unknown, fallback: string): string => {
  const s = String(v ?? '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '')
  const withLetter = /^[a-z]/.test(s) ? s : s ? `o_${s}` : fallback
  return withLetter.slice(0, 64).replace(/_+$/, '') || fallback
}
const ID = /^[a-z][a-z0-9_]{0,63}$/

/** respell the ids of a list of {id, label} so they are valid and unique; returns the old -> new map */
function fixIds(list: Obj[], fallbackPrefix: string, where: string, notes: string[]): Map<string, string> {
  const map = new Map<string, string>()
  const used = new Set<string>(list.filter((x) => x && typeof x.id === 'string' && ID.test(x.id)).map((x) => x.id))
  list.forEach((x, i) => {
    if (!x || typeof x !== 'object') return
    const old = x.id
    if (typeof old === 'string' && ID.test(old)) return
    let next = snake(old ?? x.label, `${fallbackPrefix}_${i + 1}`)
    for (let n = 2; used.has(next); n++) next = `${next.slice(0, 60)}_${n}`
    used.add(next)
    map.set(String(old ?? ''), next)
    x.id = next
    notes.push(`${where}: id \"${String(old ?? '').slice(0, 40)}\" respelled as \"${next}\"`)
  })
  return map
}

const AGG_WORDS: Record<string, string> = { count: 'Number of records', sum: 'Total', avg: 'Average', min: 'Lowest value', max: 'Highest value' }
const SMALL = new Set(['stat', 'metric', 'progress'])

export interface MetaHints { name?: string; domain?: string; currency?: string; locale?: string; timezone?: string }

export function completeBlueprintDefaults(bp: Obj, notes: string[], hints: MetaHints = {}): void {
  if (!bp || typeof bp !== 'object') return

  // meta
  if (bp.meta === undefined || bp.meta === null || typeof bp.meta !== 'object') bp.meta = {}
  const m = bp.meta as Obj
  const fill = (k: string, v: string | undefined) => {
    if ((typeof m[k] !== 'string' || !m[k].trim()) && v) { m[k] = v; notes.push(`meta.${k}: missing, set to \"${v.slice(0, 60)}\"`) }
  }
  const named = (hints.name ?? '').replace(/\s+/g, ' ').trim().replace(/[\s.!?]+$/, '').slice(0, 78)
  fill('name', named || (Array.isArray(bp.modules) && bp.modules.length ? `${String(bp.modules[0]?.plural ?? bp.modules[0]?.id ?? 'My')} CRM`.slice(0, 78) : 'My CRM'))
  fill('domain', hints.domain || 'general business')
  fill('locale', hints.locale || 'en-GB')
  fill('timezone', hints.timezone || 'UTC')
  if (typeof m.currency !== 'string' || !/^[A-Z]{3}$/.test(m.currency)) fill('currency', hints.currency && /^[A-Z]{3}$/.test(hints.currency) ? hints.currency : 'GBP')

  // option ids (dropdowns, radios, multi-selects) and the defaults that point at them
  for (const mod of (Array.isArray(bp.modules) ? bp.modules : []) as Obj[]) {
    for (const f of (Array.isArray(mod?.fields) ? mod.fields : []) as Obj[]) {
      if (!f || !Array.isArray(f.options)) continue
      const map = fixIds(f.options, 'option', `modules.${String(mod.id)}.fields.${String(f.id)}.options`, notes)
      if (map.size && f.defaultValue && f.defaultValue.kind === 'value') {
        const dv = f.defaultValue.value
        if (typeof dv === 'string' && map.has(dv)) f.defaultValue.value = map.get(dv)
        else if (Array.isArray(dv)) f.defaultValue.value = dv.map((x: unknown) => (typeof x === 'string' && map.has(x) ? map.get(x) : x))
        else if (typeof dv === 'string') {
          // a default written as the label ("New Lead") of an option whose id was respelled
          const byLabel = f.options.find((o: Obj) => typeof o.label === 'string' && o.label === dv)
          if (byLabel) f.defaultValue.value = byLabel.id
        }
      }
    }
  }
  // pipeline stage ids
  for (const p of (Array.isArray(bp.pipelines) ? bp.pipelines : []) as Obj[]) {
    if (!p || !Array.isArray(p.stages)) continue
    const map = fixIds(p.stages, 'stage', `pipelines.${String(p.id ?? p.moduleId)}.stages`, notes)
    if (map.size && p.transitions && typeof p.transitions === 'object' && !Array.isArray(p.transitions)) {
      p.transitions = Object.fromEntries(Object.entries(p.transitions as Obj).map(([k, v]) => [map.get(k) ?? k, Array.isArray(v) ? v.map((x) => (typeof x === 'string' ? map.get(x) ?? x : x)) : v]))
    }
  }

  // relationships
  for (const r of (Array.isArray(bp.relationships) ? bp.relationships : []) as Obj[]) {
    if (r && typeof r === 'object' && (r.deletePolicy === undefined || r.deletePolicy === null)) {
      r.deletePolicy = 'restrict'
      notes.push(`relationships.${String(r.id)}.deletePolicy: missing, set to \"restrict\" (blocks deleting a record that others point at)`)
    }
  }

  // dashboards
  const modName = (id: unknown) => {
    const mm = (Array.isArray(bp.modules) ? bp.modules : []).find((x: Obj) => x?.id === id)
    return String(mm?.plural ?? mm?.singular ?? id ?? 'records')
  }
  for (const d of (Array.isArray(bp.dashboards) ? bp.dashboards : []) as Obj[]) {
    for (const c of (Array.isArray(d?.components) ? d.components : []) as Obj[]) {
      if (!c || typeof c !== 'object') continue
      const where = `dashboards.${String(d.id)}.${String(c.id)}`
      if (c.agg === undefined || c.agg === null) { c.agg = 'count'; notes.push(`${where}.agg: missing, set to \"count\"`) }
      if (typeof c.definition !== 'string' || c.definition.trim().length < 5) {
        c.definition = `${AGG_WORDS[String(c.agg)] ?? 'Value'} of ${modName(c.moduleId)}${c.fieldId ? ` (${String(c.fieldId).replace(/_/g, ' ')})` : ''}`.slice(0, 300)
        notes.push(`${where}.definition: missing, written from the widget's own settings`)
      }
      if (c.refresh !== 'live' && c.refresh !== 'on_load') { c.refresh = 'live'; notes.push(`${where}.refresh: missing, set to \"live\"`) }
      const num = (v: unknown) => (typeof v === 'string' && /^\d+$/.test(v.trim()) ? Number(v) : v)
      const w = num(c.w), h = num(c.h)
      if (![1, 2, 3, 4].includes(w as number)) { c.w = typeof w === 'number' && w > 4 ? 4 : SMALL.has(String(c.type)) ? 1 : 2; notes.push(`${where}.w: set to ${c.w}`) } else c.w = w
      if (![1, 2, 3].includes(h as number)) { c.h = typeof h === 'number' && h > 3 ? 3 : SMALL.has(String(c.type)) ? 1 : 2; notes.push(`${where}.h: set to ${c.h}`) } else c.h = h
    }
  }
}
