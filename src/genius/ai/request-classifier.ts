import { detectLanguage, toCanonical, type Language } from './multilingual'

/**
 * The orchestrator's deterministic classification of a request: which of the fourteen operation classes it contains and which
 * CRM families it touches. A request can carry several of each ("add a field, then build a dashboard and remind me weekly").
 * No model call, same input gives the same output; the model plans inside what this finds, never outside it.
 */
export const OP_CLASSES = ['CREATE', 'READ', 'UPDATE', 'DELETE', 'QUERY', 'CONFIGURE', 'RELATE', 'REPAIR', 'REFINE', 'EXTEND', 'AUTOMATE', 'ANALYZE', 'EXECUTE', 'VERIFY'] as const
export type OpClass = (typeof OP_CLASSES)[number]

export const FAMILIES = ['modules', 'fields', 'forms', 'records', 'relationships', 'dashboards', 'calculations', 'workflows', 'activities', 'meetings', 'communications', 'integrations'] as const
export type Family = (typeof FAMILIES)[number]

const CLASS_RULES: [OpClass, RegExp][] = [
  ['CREATE', /\b(create|build|set ?up|generate|design|new|start)\b/],
  ['READ', /\b(show( me)?|list|display|open|view|give me|find|search|look ?up|get)\b/],
  ['UPDATE', /\b(change|update|edit|rename|set|move|replace|modify|reorder|mark|assign|reassign|fill)\b/],
  ['DELETE', /\b(delete|remove|drop|archive|erase|get rid of|deactivate|disable|turn off|unlink)\b/],
  ['QUERY', /\b(how many|how much|count|total|sum|average|who|which|when|where|what|why)\b|\?\s*$/],
  ['CONFIGURE', /\b(configure|calculate|formula|rule|validation|required|default|visibility|if .+ then|conditional)\b/],
  ['RELATE', /\b(link|connect|relate|relationship|belongs to|attach|associate|parent|child|many[- ]to[- ]many|one[- ]to[- ]many)\b/],
  ['REPAIR', /\b(fix|repair|broken|not working|isn'?t working|doesn'?t work|wrong|incorrect|error|stopped)\b/],
  ['REFINE', /\b(refine|tweak|adjust|improve|better|polish|simplify|shorter|rename it|make it)\b/],
  ['EXTEND', /\b(add|extend|include|also|another|more|additional|expand)\b/],
  ['AUTOMATE', /\b(automate|automation|workflow|trigger|whenever|every (day|week|month|time)|remind|notify|schedule|when .+ (is|are) (created|updated|changed)|on creation)\b/],
  ['ANALYZE', /\b(analy[sz]e|compare|trend|forecast|insight|report|breakdown|performance|growth|dashboard|chart|kpi)\b/],
  ['EXECUTE', /\b(send|email|whatsapp|message|book|schedule a meeting|call|invite|publish|import|export|charge|invoice)\b/],
  ['VERIFY', /\b(verify|check|confirm|validate|make sure|audit|double[- ]check|did it)\b/],
]

const FAMILY_RULES: [Family, RegExp][] = [
  ['modules', /\b(module|crm|table|app|section|tab|template)\b/],
  ['fields', /\b(field|column|property|dropdown|checkbox|option|attribute)\b/],
  ['forms', /\b(form|layout|page layout)\b/],
  ['records', /\b(record|contact|lead|customer|client|deal|company|account|row|entry|entries|ticket|order|import)\b/],
  ['relationships', /\b(link|relation|relationship|belongs to|parent|child|connect|linked|many[- ]to)\b/],
  ['dashboards', /\b(dashboard|widget|chart|graph|kpi|report|analytics|stat)\b/],
  ['calculations', /\b(calculat|formula|total|sum|average|margin|balance|percentage|profit|forecast)\b/],
  ['workflows', /\b(workflow|automation|automate|trigger|rule|whenever|when .+ (is|are) (created|updated|changed)|every (day|week|month))\b/],
  ['activities', /\b(task|note|activity|follow[- ]?up|reminder|remind|to-?do|history)\b/],
  ['meetings', /\b(meeting|zoom|google meet|calendar|appointment|book a call|schedule a)\b/],
  ['communications', /\b(email|e-mail|whatsapp|message|sms|send)\b/],
  ['integrations', /\b(integration|connect(ed)? (to|with)|stripe|resend|whatsapp|zoom|google|webhook|api)\b/],
]

export interface RequestClassification {
  language: Language
  /** the instruction in the English words the rules know */
  canonical: string
  classes: OpClass[]
  families: Family[]
  /** more than one class or family: the plan must be split into ordered, separately verifiable steps */
  multi: boolean
  /** every class only reads: nothing may change and no approval is needed */
  readOnly: boolean
  destructive: boolean
  /** the request touches the outside world (a message, a meeting, an integration) so the review must list it */
  externalEffect: boolean
  /** clauses of a multi-part request, in the order they were asked */
  steps: string[]
}

const READ_ONLY: OpClass[] = ['READ', 'QUERY', 'ANALYZE', 'VERIFY']

/** Split "do A, then B and C" into its clauses (a conjunction only splits when the next words start another instruction). */
export function splitSteps(canonical: string): string[] {
  const verbs = '(?:create|add|build|make|set|change|update|rename|delete|remove|link|connect|show|send|schedule|book|remind|notify|assign|calculate|fix|find|import|export|invite|email|publish|mark|move)'
  const parts = canonical
    .split(new RegExp(`\\s*(?:[;]|\\bthen\\b|\\bafter that\\b|\\band then\\b|\\balso\\b|,\\s*(?=${verbs}\\b)|\\band\\s+(?=${verbs}\\b))\\s*`, 'i'))
    .map((s) => s.trim())
    .filter(Boolean)
  return parts.length ? parts : [canonical.trim()]
}

export function classifyRequest(input: string): RequestClassification {
  const language = detectLanguage(input)
  const canonical = toCanonical(input).toLowerCase().replace(/\s+/g, ' ').trim()
  const steps = splitSteps(canonical)
  const classes = new Set<OpClass>()
  const families = new Set<Family>()
  for (const s of steps) {
    // within one clause the strongest verb decides; QUERY/READ words inside a command do not turn it into a question
    const found = CLASS_RULES.filter(([, re]) => re.test(s)).map(([c]) => c)
    const commandish = found.some((c) => !READ_ONLY.includes(c) && c !== 'EXTEND' && c !== 'REFINE')
    for (const c of found) if (!(commandish && (c === 'QUERY' || c === 'READ') && !/\?\s*$/.test(s) && found.length > 1)) classes.add(c)
    for (const [f, re] of FAMILY_RULES) if (re.test(s)) families.add(f)
  }
  // "add" is both UPDATE-ish and EXTEND: adding a thing to what exists is EXTEND, but a request that only creates a new system is CREATE
  if (classes.has('CREATE') && classes.has('EXTEND') && !/\b(also|another|more|additional)\b/.test(canonical)) classes.delete('EXTEND')
  if (!classes.size) classes.add('QUERY')
  const ordered = OP_CLASSES.filter((c) => classes.has(c))
  const famList = FAMILIES.filter((f) => families.has(f))
  const readOnly = ordered.every((c) => READ_ONLY.includes(c))
  return {
    language,
    canonical,
    classes: ordered,
    families: famList,
    multi: steps.length > 1 || famList.length > 1,
    readOnly,
    destructive: classes.has('DELETE'),
    externalEffect: famList.some((f) => f === 'communications' || f === 'meetings' || f === 'integrations') && !readOnly,
    steps,
  }
}
