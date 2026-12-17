import type { ID, Module } from '#/types'
import type { GenerateWire, GenerateResponse, Transport, TransportFailure } from '../ai/wire'
import { draftBulk, splitRecords, type BulkDraft } from './bulkDraft'
import { pickModules } from '../ai/user-memory'
import { memoryForRequest } from '../state/aiMemoryStore'

/**
 * Free text in any language (Roman Urdu paragraphs, mixed Hinglish, sentences instead of rows) cannot be read by rules. The model
 * reads it; this file turns what it found back into the same "Field: value" lines the deterministic mapper already handles, so every
 * value is still matched to a real field, validated, and any missing field is asked about. The model never writes anything.
 */
export type Extracted = { module: string; records: { values: { field: string; value: string }[] }[]; ignored: string[] }

const isFailure = (r: GenerateResponse | TransportFailure): r is TransportFailure => !('calls' in r)

/** Text that rules can read on their own: every line is a record with separators or pairs. Anything else (sentences) goes to the model. */
export function looksStructured(data: string): boolean {
  const { lines } = splitRecords(data)
  if (!lines.length) return false
  const long = lines.filter((l) => l.split(/\s+/).length > 22).length
  if (long > 0) return false
  const structured = lines.filter((l) => /\|/.test(l) || /\t/.test(l) || (l.match(/[:=]/g) ?? []).length >= 1 || (l.match(/,/g) ?? []).length >= 1 || /@/.test(l)).length
  return structured / lines.length >= 0.8
}

const safe = (s: string) => s.replace(/[|\n\r]+/g, '/').replace(/\s+/g, ' ').trim()

/** The model's records as "Label: value | Label: value" lines, one per record. */
export function extractedToText(x: Extracted): string {
  return x.records
    .map((r) => r.values.filter((v) => v.field.trim() && v.value.trim()).map((v) => `${safe(v.field).replace(/[:=]/g, ' ')}: ${safe(v.value)}`).join(' | '))
    .filter(Boolean)
    .join('\n')
}

export interface ExtractContext {
  workspaceId: ID
  correlationId: string
  modules: Module[]
  target: Module
  request: string
  data: string
  transport: Transport
  today?: string
  signal?: AbortSignal
}

export type ExtractOutcome =
  | { kind: 'draft'; draft: BulkDraft; module: Module; notes: string[] }
  | { kind: 'none'; message: string }
  | { kind: 'unavailable'; why: string }

const lite = (m: Module) => ({ name: m.name, fields: m.fields.filter((f) => f.type !== 'formula' && f.type !== 'autoId').slice(0, 40).map((f) => ({ label: f.label, type: f.type, ...(f.options?.length ? { options: f.options.slice(0, 30).map((o) => o.label) } : {}), ...(f.required ? { required: true } : {}) })) })

export async function extractWithModel(c: ExtractContext): Promise<ExtractOutcome> {
  if (c.signal?.aborted) return { kind: 'unavailable', why: 'cancelled' }
  const today = c.today ?? new Date().toISOString().slice(0, 10)
  const live = c.modules.filter((m) => !m.archived && !m.system)
  const memory = memoryForRequest(c.workspaceId, `${c.request} ${c.data.slice(0, 2000)}`)
  // the target and the modules the text names in detail, every other one by name (the model may still say it belongs there)
  const picked = pickModules(live.slice(0, 30), `${c.request} ${c.data.slice(0, 4000)}`, { target: c.target, names: memory?.modules.map((m) => m.name) })
  const others = live.filter((m) => !picked.includes(m)).slice(0, 60).map((m) => m.name)
  const wire: GenerateWire = {
    workspaceId: c.workspaceId,
    correlationId: c.correlationId,
    operation: 'modify',
    kind: 'extract',
    mode: 'generate',
    // reading names, dates and departments out of text is simple work: the fast model answers in seconds, the strong one thinks for over a minute
    tier: 'fast',
    variable: {
      request: c.data.slice(0, 38_000),
      context: { modules: picked.map(lite), ...(others.length ? { others } : {}) },
      ...(memory ? { memory } : {}),
      meta: { projectId: c.workspaceId.slice(0, 80), revisionId: 'n/a', today, hint: c.target.name } as never,
    },
  }
  let res: GenerateResponse | TransportFailure
  try {
    res = await c.transport(wire)
  } catch {
    return { kind: 'unavailable', why: 'network' }
  }
  if (isFailure(res)) return { kind: 'unavailable', why: res.code }
  if (!res.ok) return { kind: 'unavailable', why: res.code }
  const env = res.envelope
  const x = env.extract as Extracted | undefined
  if (env.status !== 'ok' || !x || !x.records?.length) return { kind: 'none', message: env.summary ?? 'I could not find any records in that text.' }
  // the model may say the data belongs in another module than the one named; the review says so plainly and the person confirms it
  const named = c.modules.find((m) => m.name.toLowerCase() === x.module.trim().toLowerCase())
  const module = named ?? c.target
  const notes: string[] = [...(env.assumptions ?? [])]
  if (module.id !== c.target.id) notes.unshift(`You named /${c.target.name.replace(/[^A-Za-z0-9]+/g, '_')}, but this data reads like ${module.name} records, so the draft is for ${module.name}. Cancel if that is wrong.`)
  else if (named === undefined) notes.unshift(`The AI named a module that does not exist (“${x.module}”), so the draft is for ${c.target.name}.`)
  const text = extractedToText(x)
  const d = draftBulk(c.workspaceId, module, c.request, text)
  if ('empty' in d) return { kind: 'none', message: 'I could not find any records in that text.' }
  if (x.ignored?.length) notes.push(`Left out because it is an instruction, not data: ${x.ignored.map((s) => `“${s.slice(0, 80)}”`).join('; ')}.`)
  return { kind: 'draft', draft: { ...d, notes: [...notes, ...d.notes.filter((n) => !/^Left out because it reads as an instruction/.test(n))] }, module, notes }
}
