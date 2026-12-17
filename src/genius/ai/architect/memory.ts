import type { OpLogEntry } from './oplog'
import { fuzzyRank, nameKey } from './text-utils'
import type { Decision, DecisionRecord, LastAction, ResolvedReference, SpecItem, WorkspaceView } from './types'

/**
 * Workspace-scoped architect memory (pure core). It remembers what was decided, which suggestions the person accepted or
 * turned down, what the previous request did (so "the same for modules" means something) and the operation log. The
 * thin store (`useGeniusStore.architectOf / patchArchitect`) keeps one of these per workspace inside the existing
 * `ProjectMemory`, so it is saved, namespaced per signed-in user and backed up exactly like the rest of the builder state.
 *
 * Everything the person typed that ends up here is clipped; nothing from record data is ever stored.
 */
export interface StoredDecision {
  id: string
  subject: string
  decision: Decision
  justification: string
  at: string
  request?: string
}

export interface SuggestionRecord {
  key: string
  label: string
  status: 'offered' | 'approved' | 'rejected'
  at: string
}

export interface ArchitectMemory {
  v: 1
  decisions: StoredDecision[]
  suggestions: SuggestionRecord[]
  lastAction?: LastAction
  oplog: OpLogEntry[]
}

export const MAX_DECISIONS = 60
export const MAX_SUGGESTIONS = 60

export const emptyArchitectMemory = (): ArchitectMemory => ({ v: 1, decisions: [], suggestions: [], oplog: [] })

/** Accept whatever was persisted and return a usable memory (unknown or damaged data becomes empty, never an error). */
export function normalizeArchitectMemory(raw: unknown): ArchitectMemory {
  const base = emptyArchitectMemory()
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return base
  const r = raw as Partial<ArchitectMemory>
  return {
    v: 1,
    decisions: Array.isArray(r.decisions) ? r.decisions.slice(-MAX_DECISIONS) : base.decisions,
    suggestions: Array.isArray(r.suggestions) ? r.suggestions.slice(-MAX_SUGGESTIONS) : base.suggestions,
    lastAction: r.lastAction && typeof r.lastAction === 'object' ? r.lastAction : undefined,
    oplog: Array.isArray(r.oplog) ? r.oplog : base.oplog,
  }
}

const clipText = (s: string, n: number) => (s.length > n ? s.slice(0, n) : s)

/** Remember decisions. A newer decision on the same subject replaces the older one, so memory never contradicts itself. */
export function rememberDecisions(mem: ArchitectMemory, records: readonly DecisionRecord[], at: string, request?: string): ArchitectMemory {
  const keep = mem.decisions.filter((d) => !records.some((r) => nameKey(r.subject) === nameKey(d.subject)))
  const next = [...keep, ...records.map((r) => ({ id: r.id, subject: clipText(r.subject, 120), decision: r.decision, justification: clipText(r.justification, 240), at, request: request ? clipText(request, 160) : undefined }))]
  return { ...mem, decisions: next.slice(-MAX_DECISIONS) }
}

export const suggestionKey = (item: Pick<SpecItem, 'category' | 'name' | 'module'>) => `${item.category}:${nameKey(item.module ?? '')}:${nameKey(item.name)}`

export function recordSuggestion(mem: ArchitectMemory, key: string, label: string, status: SuggestionRecord['status'], at: string): ArchitectMemory {
  const rest = mem.suggestions.filter((s) => s.key !== key)
  return { ...mem, suggestions: [...rest, { key, label: clipText(label, 120), status, at }].slice(-MAX_SUGGESTIONS) }
}

export const suggestionStatus = (mem: Pick<ArchitectMemory, 'suggestions'> | Partial<ArchitectMemory> | undefined, key: string): SuggestionRecord['status'] | undefined => mem?.suggestions?.find((s) => s.key === key)?.status

/** Items the person already turned down are not offered again. */
export const withoutRejected = <T extends Pick<SpecItem, 'category' | 'name' | 'module'>>(items: T[], mem: Partial<ArchitectMemory> | undefined): T[] => items.filter((i) => suggestionStatus(mem, suggestionKey(i)) !== 'rejected')

export const rememberAction = (mem: ArchitectMemory, a: LastAction): ArchitectMemory => ({ ...mem, lastAction: a })

// ---- resolving references to what already exists -----------------------------------------------------------------

const STOPWORDS = new Set(['the', 'a', 'an', 'my', 'our', 'existing', 'current', 'old', 'same', 'this', 'that', 'new', 'all', 'every', 'each', 'of'])
const cleanPhrase = (s: string) => s.toLowerCase().split(/\s+/).filter((w) => w && !STOPWORDS.has(w)).join(' ')

/** "tenant form" -> "tenant": the name part of a form reference. */
const stripKind = (s: string) => cleanPhrase(s).replace(/\b(form|forms|module|modules|table|page|field)\b/g, '').trim()

const PLURAL_ALL = /^(all |every |each )?(module|modules|table|tables|form|forms|page|pages|record type|record types)$/

/**
 * Find what a phrase such as "the existing tenant form" or "the same for modules" points at in the workspace, by fuzzy
 * name match. A reference that matches several things equally is returned as `ambiguous`; nothing is guessed.
 */
export function resolveReferences(text: string, workspace: WorkspaceView | undefined, mem?: Pick<ArchitectMemory, 'lastAction'>): ResolvedReference[] {
  const out: ResolvedReference[] = []
  const t = ` ${text.toLowerCase().replace(/\s+/g, ' ')} `
  const modules = (workspace?.modules ?? []).filter((m) => !m.archived && !m.system)
  const forms = workspace?.forms ?? []

  // "... to the existing tenant form", "in the Fee Charges module", "on the students page"
  const re = /\b(?:to|in|on|into|for|of|from|inside)\s+(?:the\s+)?(?:existing\s+|current\s+|old\s+)?((?:[a-z][a-z-]*\s+){0,2}?[a-z][a-z-]*?)\s+(form|module|table|page)\b/g
  for (const m of t.matchAll(re)) {
    const phrase = `${m[1]} ${m[2]}`.trim()
    const name = stripKind(m[1])
    if (!name || name.split(' ').length > 3) continue
    const kind = m[2] === 'form' ? 'form' : 'module'
    if (kind === 'form') {
      const hits = fuzzyRank(name, forms, (f) => f.name.replace(/\bform\b/i, ''))
      if (hits.length) {
        const top = hits[0]
        const tied = hits.filter((h) => top.score - h.score < 0.05)
        out.push({ phrase, kind: 'form', id: top.item.id, name: top.item.name, moduleId: top.item.moduleId, score: top.score, ambiguous: tied.length > 1 ? tied.map((h) => h.item.name) : undefined })
        continue
      }
    }
    const mh = fuzzyRank(name, modules, (x) => x.name)
    const alt = mh.length ? mh : fuzzyRank(name, modules, (x) => x.singularName ?? x.name)
    if (alt.length) {
      const top = alt[0]
      const tied = alt.filter((h) => top.score - h.score < 0.05)
      out.push({ phrase, kind: 'module', id: top.item.id, name: top.item.name, score: top.score, ambiguous: tied.length > 1 ? tied.map((h) => h.item.name) : undefined })
    } else out.push({ phrase, kind, name, score: 0 })
  }

  // "the same for modules", "same thing on tenants too"
  const same = /\bsame(?:\s+thing)?\s+(?:for|on|to|in)\s+(?:all\s+|every\s+|each\s+|the\s+)?([a-z][a-z -]{1,30}?)(?=[.,;!?]|\s*$|\s+(?:too|as well|also|please))/.exec(t)
  if (same) {
    const target = cleanPhrase(same[1])
    const previous = mem?.lastAction
    const base: ResolvedReference = { phrase: `same for ${target}`, kind: 'previous', name: target, score: 0, previous }
    if (PLURAL_ALL.test(same[1].trim()) || /^(modules?|tables?|everything|everywhere)$/.test(target)) out.push({ ...base, score: 1, ambiguous: modules.map((x) => x.name) })
    else {
      const hits = fuzzyRank(target, modules, (x) => x.name)
      if (hits.length) out.push({ ...base, id: hits[0].item.id, name: hits[0].item.name, score: hits[0].score })
      else out.push(base)
    }
  }
  return out
}

// ---- dedupe on modification -----------------------------------------------------------------------------------------

/** What already exists under the same normalised name, if anything. */
export function findExisting(item: Pick<SpecItem, 'category' | 'name' | 'module'>, ws: WorkspaceView | undefined): SpecItem['existing'] | undefined {
  if (!ws) return undefined
  const key = nameKey(item.name)
  if (item.category === 'module') {
    const hit = ws.modules.find((m) => !m.archived && (nameKey(m.name) === key || nameKey(m.singularName ?? '') === key))
    return hit ? { id: hit.id, kind: 'module' } : undefined
  }
  if (item.category === 'field') {
    const mod = item.module ? ws.modules.find((m) => nameKey(m.name) === nameKey(item.module!) || nameKey(m.singularName ?? '') === nameKey(item.module!)) : undefined
    const pool = mod ? [mod] : item.module ? [] : ws.modules
    for (const m of pool) {
      const f = m.fields.find((x) => nameKey(x.label) === key || nameKey(x.name ?? '') === key || nameKey(x.id) === key)
      if (f) return { id: `${m.id}.${f.id}`, kind: 'field' }
    }
    return undefined
  }
  if (item.category === 'form') {
    const hit = (ws.forms ?? []).find((f) => nameKey(f.name) === key)
    return hit ? { id: hit.id, kind: 'form' } : undefined
  }
  return undefined
}

/** Split items into those that are new and those the workspace already has (matched by normalised name). */
export function dedupeItems<T extends SpecItem>(items: T[], ws: WorkspaceView | undefined): { fresh: T[]; duplicates: (T & { existing: NonNullable<SpecItem['existing']> })[] } {
  const fresh: T[] = []
  const duplicates: (T & { existing: NonNullable<SpecItem['existing']> })[] = []
  const seen = new Set<string>()
  for (const i of items) {
    const k = `${i.category}:${nameKey(i.module ?? '')}:${nameKey(i.name)}`
    if (seen.has(k)) continue
    seen.add(k)
    const existing = findExisting(i, ws)
    if (existing) duplicates.push({ ...i, existing })
    else fresh.push(i)
  }
  return { fresh, duplicates }
}

/** Convenience for tests and prompts: best fuzzy module for a free-text name. */
export function findModuleByName(name: string, ws: WorkspaceView | undefined) {
  const modules = (ws?.modules ?? []).filter((m) => !m.archived && !m.system)
  const hits = fuzzyRank(name, modules, (m) => m.name).concat(fuzzyRank(name, modules, (m) => m.singularName ?? m.name))
  hits.sort((a, b) => b.score - a.score)
  return hits[0]?.item
}
