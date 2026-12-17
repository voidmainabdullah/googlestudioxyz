import { GENIUS_TOOLS, toolByName, type GeniusTool } from '#/genius/tools/registry'
import { toGeminiSchema, type FunctionDeclaration } from './gemini'
import { neutralise } from './injection'

/**
 * The safe-tool gate in front of Genius's registry (src/genius/tools/registry.ts). A model's tool call runs only when:
 *   1. the tool is on the whitelist (the registry, nothing else);
 *   2. the arguments are a JSON object with ONLY the declared keys (unknown keys are rejected, not dropped);
 *   3. limits are clamped (list sizes) and the strict zod schema accepts them;
 *   4. the caller holds the tool's workspace permission (the list the database returned for this member; none = nothing).
 * Tool output is sanitised before it can reach the model again: instruction-like text is neutralised (and reported), strings,
 * arrays and depth are capped.
 */
export const TOOL_PERMISSION: Record<string, string> = Object.fromEntries(GENIUS_TOOLS.map((t) => [t.name, t.permission]))

export const SAFE_TOOL_NAMES: ReadonlySet<string> = new Set(GENIUS_TOOLS.map((t) => t.name))

export interface Caller {
  /** verified user id (never from the request) */
  tenantId: string
  /** the caller's workspace permissions, as the database reported them for this workspace */
  permissions: readonly string[]
}

export type ToolCheck =
  | { ok: true; tool: GeniusTool; args: Record<string, unknown> }
  | { ok: false; reason: 'unknown_tool' | 'bad_args' | 'unknown_args' | 'forbidden' | 'no_tenant'; message: string; tool?: GeniusTool }

const LIMITS: Record<string, (a: Record<string, unknown>) => void> = {
  find_records: (a) => {
    if (typeof a.limit === 'number' && Number.isFinite(a.limit)) a.limit = Math.min(25, Math.max(1, Math.trunc(a.limit)))
  },
}

export function authorizeToolCall(call: { name: string; arguments: string | Record<string, unknown> }, caller: Caller): ToolCheck {
  if (!caller.tenantId) return { ok: false, reason: 'no_tenant', message: 'No verified user for this call.' }
  const tool = SAFE_TOOL_NAMES.has(call.name) ? toolByName(call.name) : undefined
  if (!tool) return { ok: false, reason: 'unknown_tool', message: 'Genius does not have that ability.' }
  let raw: unknown
  try {
    raw = typeof call.arguments === 'string' ? JSON.parse(call.arguments || '{}') : call.arguments
  } catch {
    return { ok: false, reason: 'bad_args', message: 'The request for this step was incomplete.', tool }
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, reason: 'bad_args', message: 'The request for this step was incomplete.', tool }
  const allowed = new Set(Object.keys((tool.parameters as { properties?: Record<string, unknown> }).properties ?? {}))
  const extra = Object.keys(raw).filter((k) => !allowed.has(k))
  if (extra.length) return { ok: false, reason: 'unknown_args', message: `This step asked for something Genius cannot do (${extra.slice(0, 3).join(', ')}).`, tool }
  const args = structuredClone(raw) as Record<string, unknown>
  LIMITS[tool.name]?.(args)
  const parsed = tool.schema.safeParse(args)
  if (!parsed.success) return { ok: false, reason: 'bad_args', message: 'The request for this step was incomplete.', tool }
  if (!caller.permissions.includes(tool.permission)) return { ok: false, reason: 'forbidden', message: 'Your role does not allow this action.', tool }
  return { ok: true, tool, args: parsed.data as Record<string, unknown> }
}

/** The registry as Gemini function declarations; `only` limits it to the tools this turn may use. */
export function geminiFunctionDeclarations(only?: readonly string[]): FunctionDeclaration[] {
  return GENIUS_TOOLS.filter((t) => !only || only.includes(t.name)).map((t) => ({ name: t.name, description: t.description, parametersJsonSchema: toGeminiSchema(t.parameters) }))
}

export interface Sanitised {
  value: unknown
  flags: string[]
}

/** Deep copy of a tool result that is safe to show the model: neutralised strings, bounded size and depth. */
export function sanitizeToolOutput(value: unknown, o: { maxString?: number; maxItems?: number; maxDepth?: number } = {}): Sanitised {
  const flags = new Set<string>()
  const maxString = o.maxString ?? 2000
  const maxItems = o.maxItems ?? 50
  const maxDepth = o.maxDepth ?? 6
  const walk = (v: unknown, depth: number): unknown => {
    if (typeof v === 'string') {
      const n = neutralise(v.length > maxString ? `${v.slice(0, maxString)}…` : v)
      n.patterns.forEach((p) => flags.add(p))
      return n.text
    }
    if (v === null || typeof v === 'number' || typeof v === 'boolean') return v
    if (depth >= maxDepth) return '[nested data omitted]'
    if (Array.isArray(v)) return v.slice(0, maxItems).map((x) => walk(x, depth + 1))
    if (typeof v === 'object') {
      const out: Record<string, unknown> = {}
      for (const [k, x] of Object.entries(v as Record<string, unknown>).slice(0, maxItems)) out[neutralise(k.slice(0, 120)).text] = walk(x, depth + 1)
      return out
    }
    return undefined
  }
  return { value: walk(value, 0), flags: [...flags] }
}
