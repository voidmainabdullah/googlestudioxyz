import { configureShape } from '#/engine/nlIntent'
import { classifyRequest, type Family, type OpClass } from './request-classifier'
import { toCanonical } from './multilingual'

/**
 * Deterministic intent classification: no model call, same input => same output.
 * Nine intents. The three read-only ones (question, explain_calculation, simulate_workflow) never mutate anything.
 * `configure` is a calculation, a rule or a dashboard built from plain words: it is only ever a draft until confirmed.
 */
export type Intent = 'new_build' | 'modify' | 'configure' | 'question' | 'explain_calculation' | 'simulate_workflow' | 'repair' | 'restore_version' | 'delete_or_deactivate'

export const INTENTS: Intent[] = ['new_build', 'modify', 'configure', 'question', 'explain_calculation', 'simulate_workflow', 'repair', 'restore_version', 'delete_or_deactivate']

export interface IntentContext {
  /** the workspace already has modules (so "create X" may be an addition, not a first build) */
  hasModules: boolean
  /** names of existing modules/fields/workflows used to tell "create a CRM" from "create a field" */
  knownNames?: string[]
  hasVersions?: boolean
}

export interface IntentResult {
  intent: Intent
  readOnly: boolean
  /** 0..1, how sure the rules are; low confidence routes to the strong model with a clarification allowed */
  confidence: number
  /** every rule that fired, for debugging and tests */
  signals: string[]
  /** a destructive request that must show a dependency report before anything is applied */
  destructive: boolean
  /** the operation classes (CREATE, UPDATE, ...) and CRM families the request contains; several of each for a multi-part request */
  classes: OpClass[]
  families: Family[]
  /** more than one step or family: the plan is split into ordered, separately verifiable operations */
  multi: boolean
  language: string
}

const norm = (s: string) => s.toLowerCase().replace(/[’']/g, "'").replace(/\s+/g, ' ').trim()

const RESTORE = /\b(undo|roll ?back|revert|restore)\b|\bgo back to (the )?(previous|last|earlier|old|version)|\b(previous|last|earlier|old) version\b/
const DELETE = /\b(delete|remove|drop|get rid of|deactivate|archive|turn off|switch off|disable|stop using|erase)\b/
const EXPLAIN = /\bhow (is|are|was|does|do) .{0,80}\b(calculated|computed|worked out|figured out|derived|worked)\b|\b(explain|show me how|walk me through|why is|why does|why are)\b.{0,80}\b(formula|calculation|calculated|total|balance|outstanding|amount|percentage|status|score|number|figure|value|showing|zero|negative|wrong)\b|\bwhat does .{0,60}\bformula\b/
const SIMULATE = /\b(simulate|dry[- ]?run|preview|test(?: run)?|what (would|will) happen|try out|trial run)\b.{0,80}\b(workflow|automation|reminder|rule|trigger|flow)\b|\b(workflow|automation|reminder|rule)\b.{0,60}\b(simulate|dry[- ]?run|preview|what would happen|what will happen)\b/
const REPAIR = /\b(fix|repair|broken|isn'?t working|not working|doesn'?t work|stopped working|keeps failing|error|wrong result|incorrect)\b/
const BUILD_VERB = /\b(create|build|set ?up|make|generate|design|start|need|want|i'?d like)\b/
const SYSTEM_NOUN = /\b(crm|system|app|application|tracker|database|workspace|platform|portal|management|manager)\b/
/** a thing that lives INSIDE a CRM: asking to build one of these is a change to what exists, not a new system */
const PART_NOUN = /\b(modules?|fields?|columns?|dashboards?|forms?|views?|workflows?|automations?|reports?|widgets?|pipelines?|stages?|roles?|tabs?|sections?|pages?|buttons?|filters?|relationships?|formulas?|rules?)\b/
/** words that point at the CRM that is already there */
const EXISTING = /\b(the|this|that|these|those|its|existing|current|same|already)\b/
const NEW_SYSTEM_VERB = /\b(create|build|set ?up|make|generate|design|develop|start|banao|bana do)\b/
const NEW_SYSTEM_NOUN = /\b(crm|system|app|application|platform|portal|tracker|database)\b/g
/**
 * "Build professional B2B Sales CRM", "make me a CRM for my agency": a whole system is asked for. It is decided by the SHAPE of the request
 * (a build verb, then the system itself as the thing to build, with no part of a CRM or reference to the existing one in between),
 * never by qualifier words such as "new", "complete" or "from scratch", so a request is the same whether the workspace is empty or not.
 */
export function asksForWholeSystem(t: string, knownNames: string[] = []): boolean {
  const known = knownNames.map((n) => n.toLowerCase()).filter((n) => n.length > 2)
  for (const v of t.matchAll(new RegExp(NEW_SYSTEM_VERB.source, 'g'))) {
    const rest = t.slice((v.index ?? 0) + v[0].length)
    NEW_SYSTEM_NOUN.lastIndex = 0
    const n = NEW_SYSTEM_NOUN.exec(rest)
    if (!n) continue
    const between = rest.slice(0, n.index)
    if (between.split(/\s+/).filter(Boolean).length > 8) continue
    if (PART_NOUN.test(between) || EXISTING.test(between) || known.some((k) => between.includes(k))) continue
    // "a CRM dashboard", "the crm field": the system noun only describes a part
    if (PART_NOUN.test(rest.slice(n.index + n[0].length, n.index + n[0].length + 14))) continue
    return true
  }
  // verb last (Roman Urdu / Hinglish word order: "mujhe ek sales CRM chahiye", "CRM bana do", canonically "crm create")
  const sov = /\b(crm|system|app|application|platform|portal|tracker|database)\b((?:\s+[\w&'-]+){0,6}?)\s+(create|build|chahiye|banao|bana do|bana dein|banaiye)\b/.exec(t)
  if (sov && !PART_NOUN.test(t.slice(0, sov.index)) && !PART_NOUN.test(sov[2]) && !EXISTING.test(t.slice(0, sov.index)) && !known.some((k) => t.slice(0, sov.index).includes(k))) return true
  return false
}

const MODIFY_VERB = /\b(add|change|rename|update|modify|edit|make|set|move|replace|include|extend|split|merge|reorder|link|connect|require|allow|let|hide|show|enable|turn on|schedule|remind|notify|assign|calculate|track|group|sort|filter)\b/
/** an explicit instruction not to change anything ("do not modify anything", "read only", "without changing") */
const NO_CHANGE = /\b(do not|don'?t|dont|never) (modify|change|edit|update|write|touch|create|delete|alter)\b|\bread[- ]?only\b|\bwithout (modifying|changing|editing|updating|writing)\b/
/** a leading analysis verb: the request is to look at data, not to build */
const ANALYSIS_START = /^(analy[sz]e|summari[sz]e|review|audit|report on|tell me|show me|how many|how much)\b/
const QUESTION_START = /^(what|which|who|whom|whose|where|when|why|how many|how much|how|is|are|do|does|did|can|could|should|would|will|show me|tell me|list|give me|count)\b/
const MUTATING_QUESTION = /^(can|could|would|will|should) (you|we|i|it)\b.*\b(add|create|make|build|change|rename|remove|delete|set|update|link|include|let)\b/

export function parseIntent(input: string, ctx: IntentContext): IntentResult {
  // Roman Urdu, Urdu and Hinglish instructions are rewritten into the English words the rules know; English passes through unchanged
  const t = norm(toCanonical(input))
  const signals: string[] = []
  const cls = classifyRequest(input)
  if (cls.language !== 'en') signals.push(`language-${cls.language}`)
  if (cls.multi) signals.push('multi-part')
  const done = (intent: Intent, confidence: number, destructive = false): IntentResult => ({ intent, readOnly: intent === 'question' || intent === 'explain_calculation' || intent === 'simulate_workflow', confidence, signals, destructive: destructive || (cls.destructive && intent !== 'question' && intent !== 'explain_calculation' && intent !== 'simulate_workflow'), classes: cls.classes, families: cls.families, multi: cls.multi, language: cls.language })

  if (!t) return done('question', 0.2)

  // An explicit "do not modify anything" (or a pure analysis request) is read-only unless a mutating verb remains once the negations are removed.
  const stripped = t.replace(new RegExp(NO_CHANGE.source, 'g'), ' ')
  if ((NO_CHANGE.test(t) || ANALYSIS_START.test(t)) && !MODIFY_VERB.test(stripped.replace(/\b(set|show|make|track|group|sort|filter|include)\b/g, ' ')) && !BUILD_VERB.test(stripped.replace(/\b(need|want|start|make)\b/g, ' ')) && !DELETE.test(stripped)) {
    signals.push('explicit-read-only')
    return done('question', 0.9)
  }

  // a whole new system is asked for: a build in any workspace, empty or not (decided before the words that also occur inside such requests: remove, fix, add...)
  if (asksForWholeSystem(t, ctx.knownNames) && !RESTORE.test(t) && !SIMULATE.test(t) && !EXPLAIN.test(t)) {
    signals.push(ctx.hasModules ? 'whole-system-build' : 'empty-workspace')
    return done('new_build', 0.9)
  }
  // A long brief that STARTS by asking for a whole system is a build, whatever words appear later in its specification: a "Final
  // Testing" section that says "test the data flow", or a list that says "restore previous values", describes the system being built.
  // Only the opening decides; the later words are judged only when the opening is not itself a build.
  const head = t.slice(0, 260)
  if (t.length > 400 && asksForWholeSystem(head, ctx.knownNames) && !RESTORE.test(head) && !SIMULATE.test(head) && !EXPLAIN.test(head)) {
    signals.push('long-brief-opens-with-build')
    return done('new_build', 0.9)
  }
  if (RESTORE.test(t) && ctx.hasModules) {
    signals.push('restore-words')
    return done('restore_version', ctx.hasVersions === false ? 0.6 : 0.9)
  }
  if (SIMULATE.test(t)) {
    signals.push('simulate-words')
    return done('simulate_workflow', 0.9)
  }
  if (EXPLAIN.test(t) && !MUTATING_QUESTION.test(t)) {
    signals.push('explain-words')
    return done('explain_calculation', 0.85)
  }
  if (DELETE.test(t) && ctx.hasModules) {
    // "remove the late fee field" is destructive; "remove duplicates" in a question is not, so require a component noun
    if (/\b(module|field|column|workflow|automation|form|view|dashboard|widget|role|pipeline|stage|relationship|formula|table|section|tab|rule|reminder|option)\b/.test(t) || (ctx.knownNames ?? []).some((n) => n && t.includes(n.toLowerCase()))) {
      signals.push('delete-words')
      return done('delete_or_deactivate', 0.85, true)
    }
  }
  if (REPAIR.test(t) && ctx.hasModules && !QUESTION_START.test(t)) {
    signals.push('repair-words')
    return done('repair', 0.7)
  }
  // "calculate X by subtracting A from B", "if … then set …", "create a dashboard showing …": a configuration of what exists
  if (ctx.hasModules && (!QUESTION_START.test(t) || MUTATING_QUESTION.test(t))) {
    const shape = configureShape(t)
    if (shape) {
      signals.push(`configure-${shape}`)
      return done('configure', 0.85)
    }
  }

  const isQuestion = QUESTION_START.test(t) || t.endsWith('?')
  if (isQuestion && !MUTATING_QUESTION.test(t) && !(BUILD_VERB.test(t) && SYSTEM_NOUN.test(t))) {
    signals.push('question-form')
    return done('question', 0.8)
  }

  if (!ctx.hasModules) {
    signals.push('empty-workspace')
    const explicit = BUILD_VERB.test(t) && SYSTEM_NOUN.test(t)
    return done('new_build', explicit ? 0.9 : 0.65)
  }
  if (BUILD_VERB.test(t) && SYSTEM_NOUN.test(t) && /\b(new|another|separate|whole|entire|complete|full|from scratch)\b/.test(t)) {
    signals.push('explicit-new-system')
    return done('new_build', 0.7)
  }
  if (MODIFY_VERB.test(t)) {
    signals.push('modify-verb')
    return done('modify', 0.8)
  }
  signals.push('default-modify')
  return done('modify', 0.45)
}

/** Questions that must never reach an LLM write path, whatever the model says. */
export const isMutating = (i: Intent) => !(i === 'question' || i === 'explain_calculation' || i === 'simulate_workflow')
