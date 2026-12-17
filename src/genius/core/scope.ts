import type { WorkspaceShape } from '#/server/genius/propose'

/**
 * What the model is shown of a workspace. A small workspace is shown whole. A large one (hundreds of modules) cannot be pasted into a
 * prompt, and does not need to be: the modules the request names and the ones linked to them are shown in full, every other module
 * by name only, and the count of what was left out is said. Validation never uses this view: it always checks the whole workspace.
 */
export function scopeShape(shape: WorkspaceShape, text: string, budgetChars = 24_000): { shape: WorkspaceShape; omitted: number } {
  if (JSON.stringify(shape).length <= budgetChars) return { shape, omitted: 0 }
  const t = text.toLowerCase()
  const named = new Set(shape.modules.filter((m) => t.includes(m.id.toLowerCase()) || t.includes(m.name.toLowerCase())).map((m) => m.id))
  const linked = new Set<string>()
  for (const m of shape.modules) for (const f of m.fields as { relation?: { moduleId?: string } }[]) {
    const to = f.relation?.moduleId
    if (!to) continue
    if (named.has(m.id) && to) linked.add(to)
    if (to && named.has(to)) linked.add(m.id)
  }
  const full = new Set([...named, ...linked])
  let used = 0
  const modules: WorkspaceShape['modules'] = []
  let omitted = 0
  for (const m of shape.modules) {
    const entry = full.has(m.id) ? m : { id: m.id, name: m.name, fields: [] }
    const size = JSON.stringify(entry).length
    if (used + size > budgetChars && !full.has(m.id)) { omitted++; continue }
    used += size
    modules.push(entry)
  }
  return { shape: { modules }, omitted }
}
