import { toCanonical, detectLanguage } from '#/genius/ai/multilingual'
import { ROSTER, agentById, type AgentId } from './roster'

/**
 * One request in, a small dependency graph of agent tasks out. Deterministic (no model call): the same words always give the same
 * tasks, so what Genius delegates can be tested and explained. A clause belongs to the agent(s) whose job it describes; a clause that
 * names no job continues the previous one (\"Create Accounts, Deals and Contacts modules\" is one job, not three).
 */
export interface CoreTask {
  id: string
  agent: AgentId
  /** the clauses of the request that are this agent's part, in the person's words */
  instruction: string
  /** tasks that must finish first: the nearest earlier group of agents (their output is what this one builds on) */
  dependsOn: string[]
}

const INTEGRATION = /\b(stripe|whatsapp|zendesk|gmail|google calendar|outlook|slack|mailchimp|twilio|quickbooks|xero|shopify|zoom|teams)\b/i
const TESTING = /\b(dry[- ]?run|simulate|simulation|test (the |this |my |a |those |these )?(data )?(flows?|mappings?|automations?|sync)|test mode)\b/i
const VERIFICATION = /\b(verify|validate|audit|health[- ]?check|double[- ]?check|make sure (it|they|everything) (was|were|is|are) (saved|created|applied))\b|\bcheck\b[^.?!]*\b(flows?|mappings?|schema|integrity|sync|catalog(ue)?)\b/i
const REPORTING = /\b(reports?|write[- ]?up|full (audit|review))\b/i
const ANALYTICS = /\b(analytics|metrics?|kpis?|trends?|conversion|growth|churn|breakdown|analy[sz]e|insights?|how many|how much)\b/i
const DATAFLOW = /\b(data ?flows?|keep\b[^.?!]*\bin sync|in sync with|\bsync\b|field mapping|mapping|roll ?up|mirror|copy\b[^.?!]*\b(to|into)\b)/i
const AUTOMATION = /\b(automations?|workflows?|remind(er)?s?|notify|notification|trigger|whenever|every (day|week|month)|when\b[^.?!]*\b(is|are|changes?|created|updated|moves?)\b)/i
const DATA = /\b(add|import|insert|enter|load|seed)\b[^.?!]*\b(records?|rows?|entries|the following|these (contacts|leads|customers|accounts|deals))\b/i
const STRUCT = /\b(add|remove|delete|rename|drop|change)\b[^.?!]*\b(fields?|columns?|properties|links?|relationships?)\b[^.?!]*\b(to|from|in|on|of)\b/i
const SCHEMA = /\b(create|build|set ?up|design|generate|make|add|new)\b[^.?!]*\b(crm|modules?|tables?|dashboards?|forms?|pipelines?|objects?|system|app)\b|\b(modules?|dashboards?)\b/i
const BUILD_VERB = /\b(create|build|set ?up|design|generate|make|add|new)\b/i

// Roman Urdu, Urdu and Hinglish put the verb last ("records add kar do"); the rules below expect it first. After the shared
// lexicon (toCanonical) has made the instruction words English, the verbs are moved to the front. English is never touched.
const EXTRA: [RegExp, string][] = [
  [/\b(check|verify|test|validate) (kar ?do|karo|kardo|karen|kro|krdo)\b/g, '$1'],
  [/\b(report|dashboard|module|form|workflow|automation|pipeline|view) (bana ?do|banao|bnao|banayen|bana ?de)\b/g, 'create $1'],
  [/\b(sync|sink) (mein|me|main) (rakho|rakh ?do|rakhna|rakhen)\b/g, 'keep in sync'],
  [/\b(rakho|rakh ?do|rakhna|rakhen)\b/g, 'keep'],
  [/\b(shuru|start) (kar ?do|karo|kardo|karen)\b/g, 'start'],
  [/(سنک|ہم آہنگ)/g, ' sync '],
  [/(ورک ?فلو)/g, ' workflow '],
  [/(آٹومیشن)/g, ' automation '],
  [/(ریکارڈ)/g, ' records '],
]
const VERBS = /\b(create|add|delete|remove|rename|change|fix|undo|show me|send|remind|turn on|turn off|verify|check|test|import|keep|start)\b/g
const verbFirst = (canonical: string): string => {
  const verbs = canonical.match(VERBS) ?? []
  return verbs.length ? `${verbs.join(' ')} ${canonical.replace(VERBS, ' ').replace(/\s+/g, ' ').trim()}` : canonical
}
/** what the decomposition rules read: the person's words as English instruction words, verb first (English is returned unchanged) */
export function normalizeClause(clause: string): string {
  if (detectLanguage(clause) === 'en') return clause
  let t = toCanonical(clause)
  for (const [re, en] of EXTRA) t = t.replace(re, en)
  return verbFirst(t.replace(/\s+/g, ' ').trim())
}

/** the agents a single clause calls for */
export function agentsForClause(clause: string): AgentId[] {
  const c = normalizeClause(clause).trim()
  if (!c) return []
  const out = new Set<AgentId>()
  const building = BUILD_VERB.test(c)
  if (INTEGRATION.test(c)) out.add('integration')
  if (TESTING.test(c)) out.add('testing')
  else if (VERIFICATION.test(c)) out.add('verification')
  if (DATAFLOW.test(c)) out.add('dataflow')
  if (AUTOMATION.test(c) && !TESTING.test(c) && !VERIFICATION.test(c)) out.add('automation')
  if (DATA.test(c)) out.add('data')
  // a report or a metric that is itself being built is a dashboard (schema), not an analysis
  const buildsArtifact = building && /\b(dashboards?|widgets?|modules?|forms?|pipelines?)\b/i.test(c)
  if (REPORTING.test(c) && !buildsArtifact) out.add('reporting')
  else if (ANALYTICS.test(c) && !buildsArtifact && !out.has('reporting')) out.add('analytics')
  if (STRUCT.test(c) && !/\bmodules?\b[^.?!]*\bwith\b/i.test(c)) out.add('struct')
  if (SCHEMA.test(c) && building && !out.has('dataflow') && !out.has('automation')) out.add('schema')
  else if (/\b(dashboards?|modules?)\b/i.test(c) && building) out.add('schema')
  return [...out]
}

/** sentences, semicolons, lines and \"then\" / \"and then\" separate jobs; commas inside a list do not */
export function clausesOf(request: string): string[] {
  return request
    .split(/(?<=[.!?;])\s+|\n+|\s*,?\s+\b(?:and then|then|after that|afterwards|also|and finally|finally|aur phir|phir|fir|uske baad|iske baad|us ke baad|is ke baad|uske bad|iske bad|last mein|akhir mein)\b\s+|\s+(?:اس کے بعد|پھر)\s+/i)
    .map((s) => s?.trim())
    .filter((s): s is string => !!s)
}

export function decompose(request: string): CoreTask[] {
  const byAgent = new Map<AgentId, string[]>()
  let previous: AgentId[] = []
  for (const clause of clausesOf(request)) {
    // a comma list can hold several jobs: \"a dashboard of X, a workflow to Y\": judge each part and keep the clause whole when it names one job
    const parts = clause.split(/,\s+(?=(?:and\s+)?(?:an?|the|one|two|three|\d+)\s)/i)
    const units = parts.length > 1 && parts.some((p) => agentsForClause(p).length) ? parts : [clause]
    for (const u of units) {
      let agents = agentsForClause(u)
      if (!agents.length) agents = previous
      for (const a of agents) byAgent.set(a, [...(byAgent.get(a) ?? []), u])
      if (agents.length) previous = agents
    }
  }
  const ordered = [...byAgent.keys()].sort((a, b) => agentById(a).rank - agentById(b).rank)
  const ranks = [...new Set(ordered.map((a) => agentById(a).rank))]
  return ordered.map((agent) => {
    const rank = agentById(agent).rank
    const before = ranks[ranks.indexOf(rank) - 1]
    return {
      id: `task_${agent}`,
      agent,
      instruction: byAgent.get(agent)!.join(' '),
      dependsOn: before === undefined ? [] : ordered.filter((x) => agentById(x).rank === before).map((x) => `task_${x}`),
    }
  })
}

export const isPlanTask = (t: CoreTask) => agentById(t.agent).mode === 'plan'
export const isAfterTask = (t: CoreTask) => agentById(t.agent).phase === 'after'
export { ROSTER }
