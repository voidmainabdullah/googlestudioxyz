import { z } from 'zod'
import type { GenerateOutcome } from './generate'

export const MAX_REQUEST_CHARS = 40_000
export const MAX_BRIEF_CHARS = 24_000
export const MAX_DESIGN_CHARS = 60_000

/** The contract between the browser and the `geniusGenerate` server function. Shared so both sides validate the same shape. */
const SafeId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/)

export const GenerateWire = z.object({
  workspaceId: SafeId,
  correlationId: z.string().min(4).max(60),
  operation: z.enum(['new_build', 'modify', 'repair', 'question']),
  kind: z.enum(['blueprint', 'patch', 'answer', 'queryspec', 'fragment', 'config', 'extract', 'operate', 'extend', 'route']),
  mode: z.enum(['generate', 'repair']),
  tier: z.enum(['fast', 'strong']),
  /** discuss-only mode: the server answers questions and refuses anything that would design or change the CRM */
  discussOnly: z.boolean().optional(),
  variable: z.object({
    request: z.string().min(1).max(MAX_REQUEST_CHARS),
    /** the architect's brief (master prompt sections 5-23), built in the browser from the live workspace; optional, the server rebuilds a workspace-free one when absent */
    architect: z.string().max(MAX_BRIEF_CHARS).optional(),
    /** what the person pointed at in the preview (validated by `parseSelection`; anything invalid is dropped, never an error) */
    selection: z.unknown().optional(),
    /** everything the person pointed at (a list; validated by `parseSelections`, invalid entries are dropped) */
    selections: z.unknown().optional(),
    /** the unpublished blueprint being refined in the preview (JSON text, at most MAX_DESIGN_CHARS) */
    currentDesign: z.string().max(MAX_DESIGN_CHARS).optional(),
    project: z.unknown().optional(),
    context: z.unknown().optional(),
    memory: z.unknown().optional(),
    /** read-only digest of the user's own records, only for questions about their data */
    data: z.unknown().optional(),
    meta: z
      .object({ projectId: z.string().max(80), revisionId: z.string().max(80), currency: z.string().max(3).optional(), locale: z.string().max(12).optional(), timezone: z.string().max(60).optional(), today: z.string().max(40), hint: z.string().max(120).optional() })
      .optional(),
    previous: z.unknown().optional(),
    errors: z.unknown().optional(),
    /** fragment repair: only the invalid parts */
    fragments: z.unknown().optional(),
  }),
})
export type GenerateWire = z.infer<typeof GenerateWire>

/** Upper bound for the variable part of one request (characters of JSON). Larger input is rejected, never silently cut. */
export const MAX_VARIABLE_CHARS = 150_000

/** `preservedRequest` echoes the user's text back on failure so the UI can restore the prompt box. */
export type GenerateResponse = GenerateOutcome & { provider: 'gemini' | 'mock'; preservedRequest?: string }
export type TransportFailure = { ok: false; code: 'auth_required' | 'rate_limited' | 'too_large' | 'unavailable' | 'bad_request' | 'setup_required' | 'feature_unavailable' | 'insufficient_credits' | 'limit_reached'; message: string; retryable: boolean; preservedRequest?: string }
export type Transport = (req: GenerateWire) => Promise<GenerateResponse | TransportFailure>
