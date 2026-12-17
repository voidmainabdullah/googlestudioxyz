import type { CrmRecord, Module } from '#/types'
import { recordTitle } from '#/utils/records'
import { clip, fuzzyRank, nameKey, singularWord } from './architect/text-utils'

/**
 * The AI's per-user memory of one workspace, kept in the browser so a prompt does not have to re-read every module and record:
 *
 *  - entries: short facts and preferences learned from the conversation (module names and aliases, default meeting provider,
 *    timezone, email tone, frequent contacts, anything the person asked to remember);
 *  - index: a compact outline of the workspace (module names, field labels, record counts, a few recent titles), refreshed
 *    incrementally: a module is re-read only when it or its records changed.
 *
 * Before a request only the few entries and modules that match it are retrieved (`retrieveMemory`) and the result is capped
 * (`memoryDigest`). Nothing secret-looking is ever stored, every text is clipped, and record contents are never stored.
 * Pure functions: the zustand store (src/genius/state/aiMemoryStore.ts) persists the result.
 */
export type MemoryKind = 'module' | 'alias' | 'meeting' | 'timezone' | 'tone' | 'contact' | 'preference' | 'fact'

export interface MemoryEntry {
  id: string
  kind: MemoryKind
  /** what the entry is about ("provider", a module name, an email address); entries of one kind with the same key are merged */
  key: string
  text: string
  at: string
  /** how often it was learned again or used in a prompt; the least used entries are dropped first */
  hits: number
  /** written or edited by the person: never dropped to make room */
  pinned?: boolean
}

export interface IndexedModule {
  id: string
  name: string
  fields: string[]
  count: number
  recent: string[]
  /** what the module looked like when it was indexed; the module is re-read only when this changes */
  stamp: string
}

export interface WorkspaceIndex {
  modules: IndexedModule[]
  at: string
}

export interface UserMemory {
  entries: MemoryEntry[]
  index: WorkspaceIndex
}

export const MEMORY_LIMITS = {
  entries: 60,
  key: 60,
  text: 160,
  modules: 40,
  fields: 24,
  recent: 3,
  title: 48,
  /** retrieved per request */
  pickEntries: 6,
  pickModules: 4,
  /** characters of JSON the digest may take in a prompt */
  digestChars: 1800,
} as const

export const emptyUserMemory = (): UserMemory => ({ entries: [], index: { modules: [], at: '' } })

const SECRET: RegExp[] = [
  /\b(api[\s_-]?key|secret|token|password|passwd|passcode|pwd|bearer|otp|cvv|cvc|iban|ssn|private key)\b/i,
  /\b(sk|pk|rk|whsec|ghp|gho|xox[abp])[-_][A-Za-z0-9_-]{8,}/,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/,
  /\b(?:\d[ -]?){13,19}\b/,
  /[A-Za-z0-9+/_-]{32,}={0,2}/,
]

/** keys, tokens, passwords, card numbers: never written to memory */
export const looksSecret = (s: string): boolean => SECRET.some((re) => re.test(s))

const tidy = (s: string, n: number) => clip(String(s ?? '').replace(/\s+/g, ' ').trim(), n)

const STOP = new Set(['the', 'a', 'an', 'to', 'of', 'for', 'and', 'or', 'in', 'on', 'my', 'our', 'with', 'by', 'is', 'it', 'be', 'that', 'this', 'when', 'if', 'all', 'from', 'into', 'as', 'at', 'can', 'i', 'we', 'you', 'please', 'me', 'them', 'they', 'are', 'was', 'were', 'do', 'does', 'did', 'will', 'just', 'also', 'so', 'not', 'any', 'some'])

/** the meaningful lower-case words of a text, singular */
export const memoryWords = (s: string): string[] => s.toLowerCase().split(/[^a-z0-9@._-]+/).map((w) => w.replace(/^[._-]+|[._-]+$/g, '')).filter((w) => w.length > 1 && !STOP.has(w)).map(singularWord)

let seq = 0
const newId = () => `mem_${Date.now().toString(36)}${(seq++).toString(36)}`

const rank = (e: MemoryEntry) => (e.pinned ? Number.MAX_SAFE_INTEGER : e.hits * 1e13 + Date.parse(e.at || '0'))

/** keep at most `MEMORY_LIMITS.entries`: pinned entries stay, then the most used, then the newest */
export function capEntries(entries: MemoryEntry[], max: number = MEMORY_LIMITS.entries): MemoryEntry[] {
  if (entries.length <= max) return entries
  const keep = new Set([...entries].sort((a, b) => rank(b) - rank(a)).slice(0, max).map((e) => e.id))
  return entries.filter((e) => keep.has(e.id))
}

export interface MemoryInput {
  kind: MemoryKind
  key: string
  text: string
  pinned?: boolean
}

/** Add or refresh one entry. Secret-looking or empty input is ignored (the memory is returned unchanged). */
export function remember(mem: UserMemory, input: MemoryInput, now = new Date()): UserMemory {
  const key = tidy(input.key, MEMORY_LIMITS.key)
  const text = tidy(input.text, MEMORY_LIMITS.text)
  if (!text || !key || looksSecret(`${key} ${text}`)) return mem
  const k = nameKey(key) || key.toLowerCase()
  const at = now.toISOString()
  const same = mem.entries.find((e) => e.kind === input.kind && (nameKey(e.key) || e.key.toLowerCase()) === k)
  if (same) {
    // a person's own wording is not overwritten by something learned later
    if (same.pinned && !input.pinned) return { ...mem, entries: mem.entries.map((e) => (e.id === same.id ? { ...e, hits: e.hits + 1, at } : e)) }
    return { ...mem, entries: mem.entries.map((e) => (e.id === same.id ? { ...e, text, at, hits: e.hits + 1, pinned: e.pinned || input.pinned } : e)) }
  }
  const entry: MemoryEntry = { id: newId(), kind: input.kind, key, text, at, hits: 1, ...(input.pinned ? { pinned: true } : {}) }
  return { ...mem, entries: capEntries([...mem.entries, entry]) }
}

export function rememberAll(mem: UserMemory, inputs: MemoryInput[], now = new Date()): UserMemory {
  return inputs.reduce((m, i) => remember(m, i, now), mem)
}

/** The person's own edit: clipped, refused when it looks secret or is empty, and pinned so it is never dropped for room. */
export function editEntry(mem: UserMemory, id: string, text: string): UserMemory {
  const t = tidy(text, MEMORY_LIMITS.text)
  if (!t || looksSecret(t)) return mem
  return { ...mem, entries: mem.entries.map((e) => (e.id === id ? { ...e, text: t, pinned: true, at: new Date().toISOString() } : e)) }
}

export const forgetEntry = (mem: UserMemory, id: string): UserMemory => ({ ...mem, entries: mem.entries.filter((e) => e.id !== id) })

// ---- the workspace index ---------------------------------------------------------------------------------------------------

const HIDDEN_TYPES = new Set(['password', 'signature'])

/**
 * Refresh the index from the live modules and records. Incremental: a module whose stamp (its own `updatedAt`, its live record
 * count and its newest record change) is unchanged keeps its entry as is. Returns `prev` itself when nothing changed.
 */
export function indexWorkspace(prev: WorkspaceIndex, modules: Module[], records: CrmRecord[], now = new Date()): WorkspaceIndex {
  const live = modules.filter((m) => !m.archived && !m.system).slice(0, MEMORY_LIMITS.modules)
  const byModule = new Map<string, CrmRecord[]>()
  for (const r of records) {
    if (r.deletedAt || r.archived) continue
    const list = byModule.get(r.moduleId)
    if (list) list.push(r)
    else byModule.set(r.moduleId, [r])
  }
  const old = new Map(prev.modules.map((m) => [m.id, m]))
  let changed = live.length !== prev.modules.length
  const next = live.map((m, i) => {
    const rs = byModule.get(m.id) ?? []
    let newest = ''
    for (const r of rs) if (r.updatedAt > newest) newest = r.updatedAt
    const stamp = `${m.updatedAt ?? ''}|${rs.length}|${newest}`
    const was = old.get(m.id)
    if (was && was.stamp === stamp && prev.modules[i]?.id === m.id) return was
    changed = true
    const recent = [...rs]
      .sort((a, b) => (b.updatedAt > a.updatedAt ? 1 : b.updatedAt < a.updatedAt ? -1 : 0))
      .slice(0, MEMORY_LIMITS.recent * 2)
      .map((r) => tidy(recordTitle(m, r), MEMORY_LIMITS.title))
      .filter((t) => t && !looksSecret(t))
      .slice(0, MEMORY_LIMITS.recent)
    return {
      id: m.id,
      name: tidy(m.name, MEMORY_LIMITS.key),
      fields: m.fields.filter((f) => !HIDDEN_TYPES.has(f.type)).slice(0, MEMORY_LIMITS.fields).map((f) => tidy(f.label, 40)),
      count: rs.length,
      recent,
      stamp,
    }
  })
  return changed ? { modules: next, at: now.toISOString() } : prev
}

// ---- retrieval -------------------------------------------------------------------------------------------------------------

const TOPIC: { kinds: MemoryKind[]; re: RegExp }[] = [
  { kinds: ['meeting', 'timezone', 'contact'], re: /\b(meet|meeting|zoom|google meet|call|schedule|book|invite|calendar|tomorrow|today|am|pm)\b/i },
  { kinds: ['tone', 'contact'], re: /\b(e-?mail|mail|write|reply|send|message|tell|notify|newsletter)\b/i },
  { kinds: ['timezone'], re: /\b(time ?zone|o'?clock|\d{1,2}(:\d{2})?\s?(am|pm))\b/i },
]

const scoreText = (q: string[], qs: Set<string>, text: string): number => {
  const ws = memoryWords(text)
  let s = 0
  for (const w of ws) if (qs.has(w)) s += 2
  // a close spelling ("custmer" for "customer") counts a little
  for (const w of q) if (w.length >= 4 && !ws.includes(w) && fuzzyRank(w, ws, (x) => x, 0.8).length) s += 1
  return s
}

export interface Retrieved {
  entries: MemoryEntry[]
  modules: IndexedModule[]
}

/** Only the entries and indexed modules that match the request (by word, close spelling or topic), strongest first. */
export function retrieveMemory(mem: UserMemory, request: string, opts: { maxEntries?: number; maxModules?: number } = {}): Retrieved {
  const q = memoryWords(request)
  const qs = new Set(q)
  const topical = new Set(TOPIC.filter((t) => t.re.test(request)).flatMap((t) => t.kinds))
  const entries = mem.entries
    .map((e) => ({ e, s: scoreText(q, qs, `${e.key} ${e.text}`) * 2 + (topical.has(e.kind) ? 3 : 0) + (e.pinned && e.kind === 'preference' ? 1 : 0) }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s || b.e.hits - a.e.hits)
    .slice(0, opts.maxEntries ?? MEMORY_LIMITS.pickEntries)
    .map((x) => x.e)
  // an alias ("clients" means Customers) pulls in the module it names
  const aliased = new Set(entries.filter((e) => e.kind === 'alias' || e.kind === 'module').flatMap((e) => mem.index.modules.filter((m) => e.text.includes(m.name)).map((m) => m.id)))
  const modules = mem.index.modules
    .map((m) => {
      const names = memoryWords(m.name)
      let s = names.some((w) => qs.has(w)) ? 10 : 0
      if (!s && q.some((w) => w.length >= 4 && fuzzyRank(w, names, (x) => x, 0.8).length)) s = 6
      for (const f of m.fields) if (memoryWords(f).length && memoryWords(f).every((w) => qs.has(w))) s += 2
      for (const t of m.recent) if (memoryWords(t).some((w) => w.length >= 3 && qs.has(w))) s += 3
      if (aliased.has(m.id)) s += 8
      return { m, s }
    })
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s)
    .slice(0, opts.maxModules ?? MEMORY_LIMITS.pickModules)
    .map((x) => x.m)
  return { entries, modules }
}

/**
 * The modules a request is about: the target, those it names (any word of the name, or a close spelling of it) and those the
 * memory retrieved (`names`). When nothing matches, the first few modules stand in so the model still has something to choose from.
 */
export function pickModules<M extends { id: string; name: string }>(modules: M[], request: string, opts: { target?: { id: string }; names?: string[]; max?: number } = {}): M[] {
  const max = opts.max ?? 8
  const q = memoryWords(request).filter((w) => w.length >= 3)
  const qs = new Set(q)
  const low = request.toLowerCase()
  const wanted = new Set((opts.names ?? []).map((n) => n.toLowerCase()))
  const scored = modules
    .map((m, i) => {
      const names = memoryWords(m.name)
      let s = m.id === opts.target?.id ? 100 : 0
      if (low.includes(m.name.toLowerCase())) s += 20
      else if (names.some((w) => qs.has(w))) s += 10
      else if (q.some((w) => w.length >= 4 && fuzzyRank(w, names, (x) => x, 0.8).length)) s += 6
      if (wanted.has(m.name.toLowerCase())) s += 5
      return { m, i, s }
    })
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s || a.i - b.i)
  return (scored.length ? scored.map((x) => x.m) : modules).slice(0, max)
}

export interface MemoryDigest {
  facts: string[]
  modules: { name: string; records: number; fields: string[]; recent?: string[] }[]
}

/** What goes into the prompt: the retrieved slice, trimmed until it fits `maxChars`. Undefined when there is nothing to say. */
export function memoryDigest(r: Retrieved, maxChars: number = MEMORY_LIMITS.digestChars): MemoryDigest | undefined {
  if (!r.entries.length && !r.modules.length) return undefined
  const d: MemoryDigest = {
    facts: r.entries.map((e) => e.text),
    modules: r.modules.map((m) => ({ name: m.name, records: m.count, fields: m.fields.slice(0, 12), ...(m.recent.length ? { recent: m.recent } : {}) })),
  }
  const size = () => JSON.stringify(d).length
  // cheapest losses first: recent titles, then long field lists, then the weakest modules and facts
  for (const m of d.modules) if (size() > maxChars) delete m.recent
  for (const m of d.modules) if (size() > maxChars) m.fields = m.fields.slice(0, 5)
  while (size() > maxChars && d.modules.length) d.modules.pop()
  while (size() > maxChars && d.facts.length) d.facts.pop()
  return d.facts.length || d.modules.length ? d : undefined
}

// ---- learning from a successful action ---------------------------------------------------------------------------------------

export interface LearnInput {
  request: string
  /** modules the action used */
  modules?: { name: string }[]
  /** every module of the workspace, to recognise the person's own word for one */
  allModules?: { name: string }[]
  meeting?: { provider?: string; timezone?: string; attendee?: string }
  emails?: { to: string }[]
}

const PROVIDER: Record<string, string> = { zoom: 'Zoom', google_meet: 'Google Meet', 'google meet': 'Google Meet', meet: 'Google Meet' }
const TONES = 'formal|friendly|casual|warm|short|brief|concise|professional|polite|cheerful|direct'

/** Facts worth keeping from a request that worked. Never record values: only names, preferences and addresses used. */
export function learnFacts(x: LearnInput): MemoryInput[] {
  const out: MemoryInput[] = []
  const req = x.request.slice(0, 2000)
  const said = /\b(?:remember|note|keep in mind)(?: that)?[:,]?\s+(.{4,200}?)(?:[.!?\n]|$)/i.exec(req)
  if (said) out.push({ kind: 'fact', key: tidy(said[1], 40), text: said[1] })
  const pref = /\b(?:always|by default|default to|prefer(?:ably)?|i prefer|usually)\s+(?:use\s+|on\s+|with\s+)?(zoom|google meet)\b/i.exec(req)
  if (pref) out.push({ kind: 'meeting', key: 'provider', text: `Default meeting provider: ${PROVIDER[pref[1].toLowerCase()]}` })
  else if (x.meeting?.provider && PROVIDER[x.meeting.provider]) out.push({ kind: 'meeting', key: 'provider', text: `Default meeting provider: ${PROVIDER[x.meeting.provider]}` })
  const tz = /\b(?:my )?time ?zone (?:is|=|:)?\s*([A-Za-z]+\/[A-Za-z_]+|[A-Z]{2,5}(?:[+-]\d{1,2})?|UTC[+-]?\d{0,2})\b/i.exec(req)
  if (tz) out.push({ kind: 'timezone', key: 'timezone', text: `Timezone: ${tz[1]}` })
  else if (x.meeting?.timezone) out.push({ kind: 'timezone', key: 'timezone', text: `Timezone: ${x.meeting.timezone}` })
  const tone = new RegExp(`\\b(${TONES})\\s+(?:tone|emails?|style|wording)\\b|\\btone\\s*(?:is|:|should be)?\\s*(${TONES})\\b`, 'i').exec(req)
  if (tone) out.push({ kind: 'tone', key: 'email tone', text: `Email tone: ${(tone[1] ?? tone[2]).toLowerCase()}` })
  for (const to of [x.meeting?.attendee, ...(x.emails ?? []).map((e) => e.to)]) if (to && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) out.push({ kind: 'contact', key: to.toLowerCase(), text: `Frequent contact: ${to.toLowerCase()}` })
  for (const m of x.modules ?? []) out.push({ kind: 'module', key: m.name, text: `Works with the ${m.name} module` })
  // the person's own word for a module ("clients" for Customers): a request word close to, but not, the module's name
  const words = memoryWords(req).filter((w) => w.length >= 4)
  for (const m of x.modules ?? []) {
    const key = nameKey(m.name)
    if (words.some((w) => nameKey(w) === key)) continue
    const other = (x.allModules ?? []).filter((o) => o.name !== m.name)
    const near = words.find((w) => fuzzyRank(w, [m.name], (n) => n, 0.6).length && !fuzzyRank(w, other, (o) => o.name, 0.6).length)
    if (near) out.push({ kind: 'alias', key: near, text: `“${near}” means the ${m.name} module` })
  }
  return out
}
