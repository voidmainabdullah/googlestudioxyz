/**
 * Capabilities of the one Genius orchestrator (src/genius/plan/graph.ts). Deterministic routing, no model call:
 *   read-only:  analyze, test (dry run), verify, summary, analytics, report, full_report  -> capability_read node, never mutates
 *   write:      update (data / data flows), struct (schema)                                  -> make_plan -> approval -> execute
 *   external:   integration                                                                   -> integration_check -> make_plan -> approval
 */
export type Capability = 'analyze' | 'update' | 'struct' | 'test' | 'verify' | 'summary' | 'analytics' | 'report' | 'full_report' | 'integration'
export type ReadCapability = Extract<Capability, 'analyze' | 'test' | 'verify' | 'summary' | 'analytics' | 'report' | 'full_report'>

export const READ_ONLY_CAPABILITIES: ReadonlySet<Capability> = new Set<Capability>(['analyze', 'test', 'verify', 'summary', 'analytics', 'report', 'full_report'])
export const isReadCapability = (c: Capability | undefined): c is ReadCapability => !!c && READ_ONLY_CAPABILITIES.has(c)

export interface IntegrationNeed {
  provider: string
  scopes: string[]
}

export interface IntegrationStatus {
  connected: boolean
  status: string
  missingScopes: string[]
}

/** a read agent's answer; `steps` are the tool outputs it used, the only source of figures in presentations */
export type CapabilityReadResult = string | { text: string; steps?: { tool: string; args?: Record<string, unknown>; result?: unknown; status?: string; summary?: string }[] }

export interface CapabilityAgents {
  /** read-only agents (summary, analytics, report, full report, analyze, test = dry run, verify); must not change anything */
  read: (capability: ReadCapability, request: string) => Promise<CapabilityReadResult>
  integration?: {
    /** which integration the request needs, and the scopes the action requires */
    detect: (request: string) => IntegrationNeed | null
    /** connection state and granted scopes, checked before anything is planned or executed */
    check: (need: IntegrationNeed) => Promise<IntegrationStatus>
  }
}

const INTEGRATIONS = /\b(stripe|whatsapp|zendesk|gmail|google calendar|outlook|slack|mailchimp|twilio|quickbooks|xero|shopify|zoom|teams)\b/i
const EXPLICIT_DRY_RUN = /\b(dry[- ]?run|simulate|simulation|test (the |this |my |a )?(data )?(flow|mapping|automation|sync)s?|test mode)\b/i
const VERIFY = /\b(verify|validate|check|audit|health[- ]?check)\b[^.?!]*\b(flows?|mappings?|automations?|schema|integrity|sync|catalog(ue)?|fields?)\b/i
const FULL_REPORT = /\b(full|complete|comprehensive|detailed|entire|whole)\b[^.?!]{0,30}\b(report|audit|review)\b/i
const REPORT = /\breports?\b/i
const ANALYTICS = /\b(analytics|metrics?|kpis?|trends?|conversion|growth|churn|breakdown)\b/i
const SUMMARY = /\b(summary|summari[sz]e|overview|recap|tl;?dr|at a glance)\b/i
const ANALYZE = /\b(analy[sz]e|analysis|diagnose|investigate|why did|why is|why are|root cause)\b/i
const STRUCT = /\b(add|create|delete|remove|rename|drop|change the type of)\b[^.?!]*\b(fields?|columns?|modules?|objects?|relationships?|links?|properties)\b/i
const UPDATE = /\b(sync|map|mapping|data ?flow|flow|copy|mirror|roll ?up|keep [^.?!]* in sync|activate|turn on|enable|update|set)\b/i
const QUESTION = /^(how|what|why|when|where|which|who|can|could|should|would|is|are|do|does|did)\b|\?\s*$/i
const INTEGRATION_ACTION = /^(please\s+)?(send|post|push|sync|import|export|create|schedule|book|message|email|text|notify)\b/i
const EXPLICIT_FLOW = /^(please\s+)?(keep\b[^.?!]*\bin sync\b|sync\b|map\b[^.?!]*\bto\b|mirror\b|copy\b[^.?!]*\b(to|into)\b|roll ?up\b|(create|add|set up|build) (a |an )?(data ?flow|field mapping|sync))/i
const BUILD_WORDS = /\b(create|add|build|make|new)\b[^.?!]*\b(dashboard|widget|module|field|form|automation|workflow|pipeline)\b/i

/**
 * Picks the capability for a request, or undefined to keep the orchestrator's default routing. `mutating` is the conversation
 * gate's verdict: a reporting word inside a build request ("create a report dashboard") never makes the turn read-only.
 */
export function classifyCapability(request: string, o: { mutating: boolean; kind?: string }): Capability | undefined {
  const t = request.trim()
  if (!t) return undefined
  if (EXPLICIT_DRY_RUN.test(t)) return 'test'
  if (VERIFY.test(t) && !/\b(fix|repair|change|update)\b/i.test(t)) return 'verify'
  // explicit imperative requests the conversation gate reads as chat; planning still needs approval before anything runs
  const imperative = !QUESTION.test(t)
  if (o.kind === 'external' || (INTEGRATIONS.test(t) && (o.mutating || (imperative && INTEGRATION_ACTION.test(t))))) return 'integration'
  if (!o.mutating && imperative && EXPLICIT_FLOW.test(t)) return 'update'
  if (!o.mutating || !BUILD_WORDS.test(t)) {
    if (FULL_REPORT.test(t)) return o.mutating && BUILD_WORDS.test(t) ? undefined : 'full_report'
    if (!o.mutating) {
      if (REPORT.test(t)) return 'report'
      if (ANALYTICS.test(t)) return 'analytics'
      if (SUMMARY.test(t)) return 'summary'
      if (ANALYZE.test(t)) return 'analyze'
      return undefined
    }
  }
  if (STRUCT.test(t)) return 'struct'
  if (UPDATE.test(t)) return 'update'
  return undefined
}
