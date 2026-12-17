import type { FIELD_TYPES_AI } from '../../blueprint/schema'
import { describeSelections, resolveSelection, type GeniSelection } from '../../selection'
import { consultIndustryLibrary, industryById, type IndustryPackage } from './industry-library'
import { findExisting, resolveReferences, withoutRejected, type ArchitectMemory } from './memory'
import { displayName, editDistance, nameKey, singularWord } from './text-utils'
import type { Conflict, FieldTypeName, MissingInfo, RequestType, RequirementSpec, ResolvedReference, SpecItem, Unsupported, WorkspaceView } from './types'

/**
 * Stage 1: intent + normalisation. Turns raw, possibly typo-ridden, vague or contradictory text into a structured
 * RequirementSpec using deterministic rules only (typo dictionary + fuzzy match to a domain vocabulary, keyword and
 * pattern detection, the industry library). It needs no model and no network, so it is also the fallback when the model
 * is unavailable; a model may enrich the spec later, never replace it. The original text is kept verbatim.
 */
export interface NormalizeInput {
  text: string
  workspace?: WorkspaceView
  memory?: Partial<ArchitectMemory>
  /** ISO currency already known for this workspace (an answer or an existing currency field) */
  knownCurrency?: string
  /** ids of questions the person already answered: they are never asked again */
  answeredIds?: Iterable<string>
  selection?: GeniSelection
  /** everything pointed at in the preview (several allowed) */
  selections?: GeniSelection[]
}

type FieldType = (typeof FIELD_TYPES_AI)[number]

// ---- typo normalisation ----------------------------------------------------------------------------------------------

/** Common slips seen in CRM requests. Exact, case-insensitive, whole words. */
export const TYPO_DICTIONARY: Record<string, string> = {
  custmer: 'customer', custmers: 'customers', customar: 'customer', customars: 'customers', costumer: 'customer', costumers: 'customers', cusomer: 'customer', cutomer: 'customer', custommer: 'customer', cutomers: 'customers',
  modle: 'module', modles: 'modules', moduel: 'module', moduels: 'modules', modul: 'module', moduls: 'modules', modue: 'module',
  tennat: 'tenant', tennats: 'tenants', tenent: 'tenant', tenents: 'tenants', tennant: 'tenant', tennants: 'tenants', tenat: 'tenant', tenats: 'tenants',
  lanlord: 'landlord', landlrd: 'landlord', landord: 'landlord', lanlords: 'landlords', landlrds: 'landlords',
  feild: 'field', feilds: 'fields', fied: 'field', fileds: 'fields', fiels: 'fields', fieldd: 'field',
  fomr: 'form', fomrs: 'forms', frm: 'form', forn: 'form',
  emial: 'email', emal: 'email', eamil: 'email', emails: 'emails', e_mail: 'email',
  phne: 'phone', phon: 'phone', phoen: 'phone', pone: 'phone', phones: 'phones',
  adress: 'address', addres: 'address', adres: 'address', adresses: 'addresses',
  stundent: 'student', studnet: 'student', studen: 'student', stundents: 'students', studnets: 'students',
  pateint: 'patient', paitent: 'patient', patint: 'patient', pateints: 'patients', paitents: 'patients',
  apointment: 'appointment', appointmnet: 'appointment', appoitment: 'appointment', apointments: 'appointments', appointmnets: 'appointments',
  invoce: 'invoice', invioce: 'invoice', invoces: 'invoices', paymnet: 'payment', payement: 'payment', paymnets: 'payments', payements: 'payments',
  dashbord: 'dashboard', dashbaord: 'dashboard', dahsboard: 'dashboard', dashbaords: 'dashboards',
  workflw: 'workflow', worflow: 'workflow', workfow: 'workflow', workflos: 'workflows', worklfow: 'workflow',
  automaticaly: 'automatically', automaticly: 'automatically', autmatically: 'automatically', automatcally: 'automatically',
  reminer: 'reminder', remindr: 'reminder', reminders: 'reminders',
  recrod: 'record', recods: 'records', recrods: 'records', rcord: 'record',
  proprety: 'property', propery: 'property', propertys: 'properties', properies: 'properties', propeties: 'properties',
  managment: 'management', mangement: 'management', managemnt: 'management',
  requierd: 'required', reqired: 'required', requried: 'required', requird: 'required', manditory: 'mandatory', madatory: 'mandatory',
  relatinship: 'relationship', relationshp: 'relationship', relationsip: 'relationship', relatioship: 'relationship', relationships: 'relationships',
  employe: 'employee', employes: 'employees', emplyee: 'employee', emplyees: 'employees',
  suplier: 'supplier', suppiler: 'supplier', supliers: 'suppliers',
  produts: 'products', prodct: 'product', prodcut: 'product', prodcuts: 'products',
  whatsap: 'whatsapp', whatsap_: 'whatsapp', whatapp: 'whatsapp', whatsupp: 'whatsapp', watsapp: 'whatsapp',
  atendance: 'attendance', attendence: 'attendance', attandance: 'attendance',
  donaton: 'donation', donations: 'donations', volenteer: 'volunteer', volenteers: 'volunteers',
  reservaton: 'reservation', reservtion: 'reservation', bookng: 'booking', bokking: 'booking', bookin: 'booking',
  candiate: 'candidate', candidat: 'candidate', candiates: 'candidates', recuitment: 'recruitment', recrutment: 'recruitment',
  nofication: 'notification', notifcation: 'notification', notificaton: 'notification',
  subscripton: 'subscription', membrship: 'membership', membersip: 'membership',
  pipline: 'pipeline', pipelin: 'pipeline', peipeline: 'pipeline',
  proeprty: 'property', cutsomer: 'customer', cusotmer: 'customer', exisiting: 'existing', existin: 'existing', exisitng: 'existing', exsting: 'existing',
}

/** Domain words (6+ letters) a misspelling may be matched to when it is not in the dictionary. */
const VOCAB = [
  'customer', 'tenant', 'landlord', 'property', 'student', 'teacher', 'patient', 'appointment', 'invoice', 'payment', 'module', 'dashboard', 'workflow', 'relationship', 'employee', 'candidate', 'supplier', 'product',
  'inventory', 'reminder', 'notification', 'required', 'mandatory', 'address', 'record', 'contact', 'project', 'member', 'booking', 'ticket', 'pipeline', 'existing', 'automatically', 'whatsapp', 'message', 'volunteer',
  'donation', 'attendance', 'treatment', 'quotation', 'proposal', 'subscription', 'membership', 'reservation', 'delivery', 'shipment', 'vendor', 'deadline', 'schedule', 'calendar', 'template', 'category', 'campaign',
  'contract', 'document', 'permission', 'security', 'archive', 'optional', 'relation', 'checkbox', 'dropdown', 'database', 'tracking', 'following', 'follow-up', 'receipt', 'expense', 'budget', 'balance', 'deposit',
]
const VOCAB_SET = new Set(VOCAB)

/** Real words that sit within one edit of a vocabulary word and must never be "corrected". */
const SAFE = new Set([
  'model', 'models', 'modal', 'modern', 'modify', 'record', 'order', 'older', 'orders', 'client', 'clients', 'mobile', 'number', 'status', 'people', 'person', 'phone', 'field', 'fields', 'email', 'emails', 'about', 'there', 'which', 'where', 'their', 'these', 'those',
  'other', 'would', 'could', 'should', 'while', 'after', 'before', 'create', 'delete', 'change', 'update', 'remove', 'every', 'having', 'making', 'adding', 'sending', 'taking', 'access', 'account', 'accounts', 'agency', 'event', 'events', 'lead', 'leads', 'class', 'classes', 'stage',
  'stages', 'owner', 'task', 'tasks', 'quote', 'quotes', 'deal', 'deals', 'sales', 'sale', 'store', 'shop', 'first', 'second', 'third', 'month', 'months', 'monthly', 'weekly', 'daily', 'yearly', 'price', 'prices', 'total', 'totals', 'value', 'values', 'users', 'roles', 'forms',
  'views', 'table', 'tables', 'column', 'columns', 'screen', 'pages', 'button', 'buttons', 'simple', 'basic', 'small', 'large', 'house', 'houses', 'rooms', 'rental', 'rentals', 'tenancy', 'tenancies', 'letting', 'lettings', 'viewing', 'viewings', 'listing', 'listings', 'return', 'returns',
  'detail', 'details', 'notes', 'ments', 'tracker', 'system', 'manage', 'manager', 'agents', 'agent', 'design', 'build', 'setup', 'unique', 'public', 'private', 'content', 'contents', 'report', 'reports', 'review', 'reviews', 'search', 'filter', 'filters', 'export', 'import', 'upload', 'download',
])

const capLike = (orig: string, repl: string) => (orig[0] && orig[0] === orig[0].toUpperCase() && orig[0] !== orig[0].toLowerCase() ? repl[0].toUpperCase() + repl.slice(1) : repl)

function fuzzyWord(w: string): string | undefined {
  if (w.length < 5 || !/^[a-z]+$/.test(w) || SAFE.has(w) || VOCAB_SET.has(w) || VOCAB_SET.has(singularWord(w))) return undefined
  const maxD = w.length < 9 ? 1 : 2
  let best: { word: string; d: number } | undefined
  let tie = false
  for (const v of VOCAB) {
    if (v[0] !== w[0] || Math.abs(v.length - w.length) > 2) continue
    for (const cand of [v, `${v}s`]) {
      const d = editDistance(w, cand)
      if (d > maxD) continue
      if (!best || d < best.d) {
        best = { word: cand, d }
        tie = false
      } else if (d === best.d && cand !== best.word && cand !== `${best.word}s` && best.word !== `${cand}s`) tie = true
    }
  }
  return best && !tie ? best.word : undefined
}

/** Fix obvious typos (dictionary first, then a conservative fuzzy match to domain words). Returns the corrected copy and every change made. */
export function normalizeText(raw: string): { text: string; corrections: { from: string; to: string }[] } {
  const corrections: { from: string; to: string }[] = []
  const text = raw.replace(/[A-Za-z][A-Za-z_]*/g, (tok) => {
    const lower = tok.toLowerCase()
    const hit = TYPO_DICTIONARY[lower]
    const to = hit && hit !== lower ? hit : fuzzyWord(lower)
    if (!to || to === lower) return tok
    const fixed = capLike(tok, to)
    if (!corrections.some((c) => c.from.toLowerCase() === lower)) corrections.push({ from: tok, to: fixed })
    return fixed
  })
  return { text, corrections }
}

// ---- field type inference --------------------------------------------------------------------------------------------

const TYPE_RULES: [RegExp, FieldType][] = [
  [/\be-?mail\b/, 'email'],
  [/\b(phone|mobile|cell|telephone|tel|whatsapp number|contact number)\b/, 'phone'],
  [/\b(website|web site|url|link|linkedin|homepage)\b/, 'website'],
  [/\b(address|location|street|postcode|zip)\b/, 'address'],
  [/\b(date and time|datetime|date time|appointment time|start time and date)\b/, 'datetime'],
  [/\b(date of birth|dob|birthday|birth date|date|deadline|expiry|expires|renewal|due)\b/, 'date'],
  [/\btime\b/, 'time'],
  [/\b(percent|percentage|rate|discount|commission|tax)\b/, 'percentage'],
  [/\b(price|amount|cost|fee|fees|rent|salary|budget|deposit|total|balance|payment|revenue|value|wage|income|charge)\b/, 'currency'],
  [/\b(signature)\b/, 'signature'],
  [/\b(photo|picture|image|avatar|logo)\b/, 'image'],
  [/\b(document|contract|agreement|resume|cv|passport|certificate)\b/, 'document'],
  [/\b(file|attachment|upload)\b/, 'file'],
  [/\b(rating|score|stars?)\b/, 'rating'],
  [/\b(tags?|labels?|keywords?|skills?|interests?)\b/, 'tags'],
  [/\b(notes?|description|comments?|details?|summary|remarks?|bio|message|history)\b/, 'longText'],
  [/\b(status|stage|type|category|priority|source|gender|kind|tier|plan|level)\b/, 'dropdown'],
  [/\b(assigned to|assignee|owner|agent|manager|handler)\b/, 'user'],
  [/\b(is |has )?(active|verified|approved|paid|vip|consent|insured|confirmed|completed|subscribed)\b/, 'yesNo'],
  [/\b(age|quantity|qty|count|number of|bedrooms|capacity|size|hours|days|units|stock|weight|duration|years)\b/, 'number'],
  [/\b(id number|auto id|reference number|serial)\b/, 'autoId'],
]

/** Best supported field type for a field name ("phone number" -> phone, "monthly rent" -> currency); text when nothing fits. */
export function inferFieldType(name: string): FieldTypeName {
  const n = name.toLowerCase()
  for (const [re, t] of TYPE_RULES) if (re.test(n)) return t
  return 'shortText'
}

const FIELDISH = /\b(name|e-?mail|phone|mobile|address|date|dob|status|stage|notes?|description|budget|price|amount|cost|fee|rent|salary|age|title|type|category|source|priority|website|photo|image|file|document|quantity|total|balance|deadline|rating|tags?|location|company|city|country|gender|postcode|id|reference|comments?)\b/i

// ---- request type, entities --------------------------------------------------------------------------------------------

const ENTITY_WORDS = [
  'customer', 'client', 'contact', 'lead', 'tenant', 'landlord', 'property', 'student', 'teacher', 'patient', 'appointment', 'invoice', 'payment', 'order', 'product', 'supplier', 'member', 'booking', 'ticket', 'project', 'task', 'employee', 'candidate', 'job',
  'deal', 'account', 'donor', 'donation', 'volunteer', 'matter', 'case', 'guest', 'reservation', 'shipment', 'vendor', 'quote', 'class', 'attendance', 'fee', 'viewing', 'tenancy', 'treatment', 'campaign', 'event', 'grant', 'membership', 'application', 'interview',
  'activity', 'deliverable', 'expense', 'document', 'supplier', 'trainer', 'practitioner', 'prescription', 'enquiry', 'inquiry', 'visitor', 'asset', 'vehicle', 'driver', 'shift',
]
const ENTITY_KEYS = new Set(ENTITY_WORDS.map(nameKey))

const REMOVE_RE = /\b(delete|remove|drop|get rid of|erase|archive|deactivate|discard|scrap|throw away)\b/
const QUESTION_RE = /^\s*(what|which|who|whom|whose|where|when|why|how many|how much|how do|how does|how is|show me|list|count|explain|analy[sz]e|summari[sz]e|tell me|give me|is there|are there|do i|does it)\b|\?\s*$/
const MUTATING_Q = /\b(can|could|would|will|please)\b.*\b(add|create|make|build|change|rename|remove|delete|set|update|link|include|let)\b/
const CREATE_RE = /\b(create|build|make|set ?up|generate|design|start|need|want|get|i'?d like)\b[^.]{0,40}\b(crm|system|app|application|tracker|database|workspace|platform|portal|software)\b|\b(new|whole|entire|complete|full)\b[^.]{0,20}\b(crm|system)\b|^\s*(a |an |my |our |the )?([a-z]+ ){0,2}crm\b/
const UPDATE_RE = /\b(add|change|rename|update|modify|edit|include|extend|make|set|allow|require|link|connect|move|replace|hide|show|enable|put|insert|turn on|split|merge)\b/
/** growing what already exists with more of the same ("expand the CRM", "also add a maintenance module", "build it out") */
const EXPAND_RE = /\b(expand|grow|scale up|build (it )?out|build on|extend (the|my|our) (crm|system|workspace|app)|more (modules|features|areas)|also (add|include|track|need)|on top of (this|that|what))\b/
const COMPONENT_NOUN = /\b(module|field|column|form|view|dashboard|workflow|automation|role|pipeline|stage|relationship|formula|table|page|tab|rule|reminder|option|widget)\b/

export function detectRequestType(t: string, hasModules: boolean): { type: RequestType; clear: boolean } {
  const lower = t.toLowerCase()
  if (REMOVE_RE.test(lower) && (hasModules || COMPONENT_NOUN.test(lower)) && !/\bwithout (removing|deleting)\b/.test(lower)) return { type: 'remove', clear: COMPONENT_NOUN.test(lower) || hasModules }
  if (QUESTION_RE.test(lower) && !MUTATING_Q.test(lower) && !(CREATE_RE.test(lower) && /\b(create|build|make|set ?up)\b/.test(lower))) return { type: 'analyze', clear: true }
  if (!hasModules) return { type: 'create', clear: CREATE_RE.test(lower) }
  if (CREATE_RE.test(lower) && /\b(new|another|separate|whole|entire|complete|full|from scratch)\b/.test(lower) && !/\bexisting\b/.test(lower)) return { type: 'create', clear: true }
  if (EXPAND_RE.test(lower)) return { type: 'expand', clear: true }
  return { type: 'update', clear: UPDATE_RE.test(lower) }
}

// ---- unsupported features ------------------------------------------------------------------------------------------------

const UNSUPPORTED_RULES: { re: RegExp; feature: string; reason: string; alternative: string }[] = [
  { re: /\b(whatsapp|sms|text messages?|texts? to|send(?:ing)? (?:an? |the )?(?:e-?mails?|messages?|newsletters?)|e-?mail (?:blast|campaign|them|the|customers|clients|tenants|members)|mass mail|telegram|slack message|push notifications?)\b/, feature: 'outbound messaging (e-mail, SMS, WhatsApp)', reason: 'No workflow action can send messages outside the app.', alternative: 'an in-app task or notification for your team (create_task / notify), and a message-log module if you want a record' },
  { re: /\b(stripe|paypal|take payments online|online payments?|payment gateway|card payments?|direct debit|checkout page)\b/, feature: 'online payment processing', reason: 'There is no payment gateway integration.', alternative: 'a payments module where payments are recorded by hand or imported' },
  { re: /\b(zapier|mailchimp|quickbooks|xero|google (?:calendar|sheets|drive)|outlook|salesforce|hubspot|api integration|webhooks?|sync with|two-way sync|integrate with)\b/, feature: 'external integrations', reason: 'No outside system can be connected from a design.', alternative: 'import and export of spreadsheet files, and fields that hold the outside reference' },
  { re: /\b(mobile app|native app|ios app|android app|app store)\b/, feature: 'native mobile apps', reason: 'The CRM is a web app.', alternative: 'the responsive web app, which works on a phone browser' },
  { re: /\b(if\s*\/\s*else|branch(?:es|ing)? (?:paths?|logic|workflow)|parallel (?:paths?|steps|branches)|retry loop|loops?\b)/, feature: 'branching workflow graphs', reason: 'Workflows are one trigger, conditions and a list of actions.', alternative: 'two separate workflows, one per outcome' },
  { re: /\b(chat ?bot|voice assistant|phone calls? (?:to|automatically)|auto-?dial|call the customers?)\b/, feature: 'chatbots and automated calls', reason: 'Nothing in the app can place calls or chat with outsiders.', alternative: 'a task that reminds a person to call' },
  { re: /\b(semantic search|vector search|embeddings?)\b/, feature: 'meaning-based (vector) search', reason: 'Search uses exact filters and ranked word matching.', alternative: 'the Search page with filters' },
]

export function detectUnsupported(text: string): Unsupported[] {
  const out: Unsupported[] = []
  const lower = text.toLowerCase()
  for (const r of UNSUPPORTED_RULES) {
    const m = r.re.exec(lower)
    if (m && !out.some((u) => u.feature === r.feature)) out.push({ feature: r.feature, requested: m[0].slice(0, 80), reason: r.reason, alternative: r.alternative })
  }
  return out
}

// ---- extraction ------------------------------------------------------------------------------------------------------------

const NAME_STOP = new Set(['a', 'an', 'the', 'new', 'extra', 'another', 'some', 'any', 'field', 'fields', 'column', 'columns', 'input', 'please', 'also', 'and', 'or', 'to', 'in', 'on', 'for', 'of', 'my', 'our', 'this', 'that', 'it', 'all', 'every', 'each', 'these', 'those', 'existing', 'current', 'form', 'module', 'one', 'more', 'few', 'bit', 'little', 'we', 'i', 'you', 'they', 'there', 'is', 'are', 'be', 'should', 'must', 'make', 'set', 'mark', 'keep', 'as', 'but', 'yet', 'so', 'then', 'while', 'with', 'without', 'no', 'not', 'dont', 'do', 'when', 'if'])

function cleanName(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9\s/&-]/g, ' ')
    .split(/\s+/)
    .filter((w) => w && !NAME_STOP.has(w))
    .join(' ')
    .trim()
}

const sentences = (t: string): string[] => t.split(/(?<=[.!?;\n])\s+|\n+/).map((s) => s.trim()).filter(Boolean)

interface Draft {
  fields: Map<string, SpecItem>
  conflicts: Conflict[]
  statements: Map<string, string[]>
}

const fieldKey = (module: string | undefined, name: string) => `${nameKey(module ?? '')}|${nameKey(name)}`

function upsertField(d: Draft, name: string, module: string | undefined, patch: Partial<SpecItem>, statement: string) {
  if (!name || name.split(' ').length > 4 || name.length < 2) return
  const key = fieldKey(module, name)
  const prev = d.fields.get(key)
  const stmts = [...(d.statements.get(key) ?? []), statement.trim()]
  d.statements.set(key, stmts)
  if (!prev) {
    d.fields.set(key, { category: 'field', name: displayName(name), module, fieldType: inferFieldType(name), source: 'explicit', reason: 'you asked for this field', ...patch })
    return
  }
  // the merged item below takes the later statement, so the conflict is already settled by "latest instruction wins"
  if (patch.required !== undefined && prev.required !== undefined && prev.required !== patch.required) d.conflicts.push({ id: `required_${nameKey(name)}`, statements: stmts.slice(-2), description: `"${displayName(name)}" is asked to be both required and optional.`, options: ['Required', 'Optional'], resolution: patch.required ? 'required' : 'optional' })
  if (patch.negated !== undefined && prev.negated !== undefined && prev.negated !== patch.negated) {
    d.conflicts.push({ id: `presence_${nameKey(name)}`, statements: stmts.slice(-2), description: `You asked for no "${displayName(name)}" field and also for it to be added or required.`, options: [`Add the ${displayName(name).toLowerCase()} field`, `Leave the ${displayName(name).toLowerCase()} field out`], resolution: patch.negated ? 'the field is left out' : 'the field is added' })
  }
  d.fields.set(key, { ...prev, ...patch, negated: patch.negated ?? prev.negated, required: patch.required ?? prev.required })
}

const NEG_BEFORE = /(?:\b(?:don'?t|do not|never|not|no|without)\s+)$/

function extractFields(t: string, target: string | undefined, d: Draft) {
  const name = String.raw`((?:[a-z][a-z-]*\s+){0,2}?[a-z][a-z-]*?)`
  // negations first: "no email field", "don't add an email field", "without a phone column"
  const neg = new RegExp(String.raw`\b(?:no|without|don'?t\s+(?:want|need|add|include|use|put|ask for)|do not\s+(?:want|need|add|include|use)|exclude|skip|never ask for|leave out)\s+(?:an?\s+|the\s+|any\s+)?${name}\s+(?:field|column|input)s?\b`, 'g')
  for (const m of t.matchAll(neg)) upsertField(d, cleanName(m[1]), target, { negated: true, reason: 'you said you do not want this field' }, m[0])

  // "add a phone field to ..."
  const add = new RegExp(String.raw`\b(?:add|include|create|insert|put|need|want|track|store|capture|collect)\s+(?:in\s+)?(?:(?:an?|the|some|new|extra|another)\s+)*${name}\s+(?:field|column|input)s?\b`, 'g')
  for (const m of t.matchAll(add)) {
    if (NEG_BEFORE.test(t.slice(Math.max(0, (m.index ?? 0) - 14), m.index ?? 0))) continue
    upsertField(d, cleanName(m[1]), target, { negated: false }, m[0])
  }

  // "add an email field and a phone field": the second one has no verb of its own; it belongs to the verb earlier in the SAME sentence
  const more = new RegExp(String.raw`(?:,|\band\b|&)\s+(?:(?:an?|the|some|new|extra|another)\s+)*${name}\s+(?:field|column|input)s?\b`, 'g')
  for (const m of t.matchAll(more)) {
    const at = m.index ?? 0
    const sentence = t.slice(Math.max(0, Math.max(t.lastIndexOf('.', at), t.lastIndexOf(';', at), t.lastIndexOf('!', at), t.lastIndexOf('?', at)) + 1), at)
    if (!/\b(?:add|include|create|insert|put|need|want|track|store|capture|collect)\b/.test(sentence) || /\b(?:no|without|don'?t|do not|exclude|skip|never|leave out|remove|delete)\b/.test(sentence)) continue
    upsertField(d, cleanName(m[1]), target, { negated: false }, m[0])
  }
  // "add phone, email and budget fields to tenants": a plural noun closes a whole list
  const plural = /\b(?:add|include|create|insert|put|need|want|track|store|capture|collect)\s+(?:(?:an?|the|some|new|extra|more)\s+)*((?:[a-z][a-z-]*(?:\s[a-z][a-z-]*)?)(?:\s*,\s*[a-z][a-z-]*(?:\s[a-z][a-z-]*)?)*(?:\s*,?\s*(?:and|&)\s+[a-z][a-z-]*(?:\s[a-z][a-z-]*)?)?)\s+(?:fields|columns|inputs)\b/g
  for (const m of t.matchAll(plural)) {
    if (NEG_BEFORE.test(t.slice(Math.max(0, (m.index ?? 0) - 14), m.index ?? 0))) continue
    const items = m[1].split(/\s*,\s*|\s+(?:and|&)\s+/).map(cleanName).filter(Boolean)
    if (items.length < 2) continue
    for (const i of items) upsertField(d, i, target, { negated: false }, m[0])
    // the single-name pass above read the whole list as one field called "Phone budget"; drop that phantom
    d.fields.delete(fieldKey(target, cleanName(m[1].replace(/\s*,\s*|\s+(?:and|&)\s+/g, ' '))))
  }

  // "make email required", "set the phone field as optional"
  const mk = new RegExp(String.raw`\b(?:make|set|mark|keep)\s+(?:the\s+)?${name}\s+(?:field\s+)?(?:as\s+|to be\s+)?(required|mandatory|compulsory|optional|unique)\b`, 'g')
  for (const m of t.matchAll(mk)) {
    const n = cleanName(m[1])
    if (!n || /^(all|every|everything)$/.test(n)) continue
    upsertField(d, n, target, m[2] === 'unique' ? { unique: true } as Partial<SpecItem> : { required: m[2] !== 'optional', negated: false }, m[0])
  }
  // "email required", "email is mandatory", "email must be required"
  const rq = /\b((?:[a-z][a-z-]*\s+)?[a-z][a-z-]*?)\s+(?:field\s+)?(?:is\s+|are\s+|should be\s+|must be\s+|has to be\s+)?(required|mandatory|compulsory)\b/g
  for (const m of t.matchAll(rq)) {
    const n = cleanName(m[1])
    if (!n || /^(all|every|everything|fields?|name and|make|set|keep|mark)$/.test(n) || /^(make|set|mark|keep)\b/.test(m[1])) continue
    if (d.fields.has(fieldKey(target, n)) && d.fields.get(fieldKey(target, n))?.required) continue
    upsertField(d, n, target, { required: true, negated: false }, m[0])
  }
}

/** "tenants with name, email, phone and budget": the comma/and list after with/including/fields, when it reads like fields. */
function extractFieldLists(t: string, d: Draft, modules: string[]) {
  const re = /\b(?:([a-z][a-z-]*(?:\s[a-z][a-z-]*)?)\s+)?(?:with|including|includes|fields?\s*(?:like|:|such as)|columns?\s*(?:like|:)|capturing|storing|that (?:has|have|stores?|captures?))\s+((?:[a-z][a-z /&-]*)(?:\s*,\s*[a-z][a-z /&-]*)+(?:\s*,?\s*(?:and|&)\s+[a-z][a-z /&-]*)?|[a-z][a-z /&-]*\s+(?:and|&)\s+[a-z][a-z /&-]*)/g
  for (const m of t.matchAll(re)) {
    const items = m[2].split(/\s*,\s*|\s+(?:and|&)\s+/).map(cleanName).filter(Boolean)
    if (items.length < 2 || items.some((i) => i.split(' ').length > 3)) continue
    const fieldish = items.filter((i) => FIELDISH.test(i)).length
    if (fieldish < Math.ceil(items.length / 2)) continue
    const owner = m[1] && modules.some((x) => nameKey(x) === nameKey(cleanName(m[1]))) ? modules.find((x) => nameKey(x) === nameKey(cleanName(m[1]))) : undefined
    // "a CRM with fee charges and payments" lists things to track (modules), not columns: with no module to put them in, a list
    // whose every item names an entity is left to the module extractor
    if (!owner && items.every((i) => i.split(' ').some((w) => ENTITY_KEYS.has(nameKey(w))))) continue
    for (const i of items) if (FIELDISH.test(i) || items.length <= 4) upsertField(d, i, owner, { negated: false, reason: 'listed in your request' }, m[0])
  }
}

const MODULE_STOP = new Set(['new', 'the', 'a', 'an', 'existing', 'this', 'that', 'every', 'each', 'same', 'all', 'my', 'our', 'another', 'separate', 'one', 'crm', 'system', 'whole', 'main', 'current', 'old', 'first', 'next', 'other', 'custom', 'extra'])
const LIST_VERBS = /\b(add|create|make|build|want|need|have|has|with|please|should|must|can|will|using|use|set|that|which|who|when|where|how|and then|so that|also|then|every|each|any|show|let|allow|require|remind|notify|send|like)\b/

function moduleName(s: string): string {
  return displayName(
    s
      .toLowerCase()
      .replace(/[^a-z0-9\s&/-]/g, ' ')
      .split(/\s+/)
      .filter((w) => w && !MODULE_STOP.has(w))
      .join(' '),
  )
}

function extractModules(t: string, requestType: RequestType): SpecItem[] {
  const out = new Map<string, SpecItem>()
  const push = (raw: string, reason: string) => {
    const n = moduleName(raw)
    if (!n || n.length < 3 || n.split(' ').length > 3 || LIST_VERBS.test(n.toLowerCase())) return
    if (/^(crm|system|fields?|forms?|columns?|modules?|dashboards?|workflows?|roles?|reports?|business|company|team|school|clinic|agency|shop|store|gym|firm|charity)$/i.test(n)) return
    const k = nameKey(n)
    if (!out.has(k)) out.set(k, { category: 'module', name: n, source: 'explicit', reason })
  }
  // "a viewings module", "module called Fee Charges", "table for suppliers"
  for (const m of t.matchAll(/\b((?:[a-z][a-z-]*\s+)?[a-z][a-z-]*)\s+(?:module|table)\b/g)) push(m[1], 'you named this module')
  for (const m of t.matchAll(/\b(?:module|table)\s+(?:called|named|for)\s+"?([a-z][a-z -]{1,28}?)"?(?=[.,;]|\s+(?:with|to|that|and|so)\b|$)/g)) push(m[1], 'you named this module')
  // "track students, classes, attendance and fees", ": students, classes, ..."
  const lists = [
    ...t.matchAll(/\b(?:track|tracking|manage|managing|keep track of|handle|store|log|organi[sz]e|monitor|record|modules? for|tables? for)\s+([a-z][a-z &/,-]{2,200}?)(?=[.;:?!]|$|\bwith\b|\bincluding\b|\bso\b|\bwhere\b|\bin\s+[a-z]{3}\b|\bthat\b|\bwhich\b|\bfor\b)/g),
    ...t.matchAll(/:\s*([a-z][a-z &/,-]{2,200}?)(?=[.;?!]|$|\bwith\b|\bin\s+[a-z]{3}\b)/g),
  ]
  for (const m of lists) {
    const items = m[1].split(/\s*,\s*|\s+(?:and|&)\s+/).map((x) => x.trim()).filter(Boolean)
    const single = items.length === 1
    for (const i of items) {
      const words = cleanName(i).split(' ')
      if (single && !(words.length <= 2 && words.some((w) => ENTITY_KEYS.has(nameKey(w))))) continue
      if (!single && words.length > 3) continue
      push(i, 'you listed it')
    }
  }
  // an entity word on its own in a build request ("a CRM for tenants and landlords") is a module the person asked for
  if (requestType === 'create') {
    for (const w of t.match(/\b[a-z][a-z-]+\b/g) ?? []) if (ENTITY_KEYS.has(nameKey(w)) && /s$/.test(w)) push(w, 'you mentioned it')
  }
  return [...out.values()]
}

const REL_PATTERNS: RegExp[] = [
  /\b([a-z][a-z-]*)\s+(?:belongs?\s+to|belong\s+to|is\s+linked\s+to|are\s+linked\s+to|linked\s+to|attached\s+to|assigned\s+to\s+a|are\s+under|is\s+under|connected\s+to)\s+(?:an?\s+|one\s+|the\s+)?([a-z][a-z-]*)/g,
  /\blink\s+(?:the\s+)?([a-z][a-z-]*)\s+(?:to|with)\s+(?:the\s+)?([a-z][a-z-]*)/g,
  /\bconnect\s+(?:the\s+)?([a-z][a-z-]*)\s+(?:to|with)\s+(?:the\s+)?([a-z][a-z-]*)/g,
  /\b(?:each|every)\s+([a-z][a-z-]*)\s+(?:has|have|is for|is part of)\s+(?:an?\s+|one\s+)([a-z][a-z-]*)/g,
]

function extractRelationships(t: string): SpecItem[] {
  const out: SpecItem[] = []
  const seen = new Set<string>()
  const add = (child: string, parent: string, reason: string) => {
    const c = nameKey(child)
    const p = nameKey(parent)
    if (!c || !p || c === p || NAME_STOP.has(child) || NAME_STOP.has(parent) || seen.has(`${c}>${p}`)) return
    if (!ENTITY_KEYS.has(c) && !ENTITY_KEYS.has(p)) return
    seen.add(`${c}>${p}`)
    out.push({ category: 'relationship', name: `${displayName(child)} → ${displayName(parent)}`, module: displayName(child), target: displayName(parent), source: 'explicit', reason })
  }
  for (const re of REL_PATTERNS) for (const m of t.matchAll(re)) add(m[1], m[2], 'you described this link (many records on the left point at one record on the right)')
  // "a landlord has many properties": the parent has many children, the link is declared on the child
  for (const m of t.matchAll(/\b(?:an?\s+|each\s+|every\s+|one\s+)?([a-z][a-z-]*)\s+has\s+many\s+([a-z][a-z-]*)/g)) add(m[2], m[1], 'you said one has many: the link is stored on the "many" side')
  return out
}

const TRIGGER_RE = /\b(remind|reminders?|notify|notification|alert|follow.?ups?|automatically|auto-?\w+|whenever|when .{3,80}? then|every (?:day|week|month)|overdue|escalat\w*)\b/
const DASH_RE = /\b(dashboards?|kpis?|charts?|graphs?|analytics|statistics|metrics|overview page|report(?:s|ing)?)\b/
const ROLE_RE = /\b(?:only\s+)?(?:the\s+)?([a-z]+(?:\s[a-z]+)?)s?\s+(?:can|should be able to|may|are allowed to|is allowed to)\s+(?:only\s+)?(see|view|edit|delete|access|manage|create|export|approve)\b/g
const ROLE_PRONOUN = new Set(['it', 'they', 'we', 'you', 'i', 'user', 'users', 'people', 'everyone', 'anyone', 'someone', 'one', 'that', 'this', 'who', 'what', 'which', 'he', 'she', 'what'])

function extractAutomations(norm: string, unsupported: Unsupported[]): { workflows: SpecItem[]; automations: SpecItem[]; dashboards: SpecItem[]; roles: SpecItem[] } {
  const workflows: SpecItem[] = []
  const automations: SpecItem[] = []
  const dashboards: SpecItem[] = []
  const roles: SpecItem[] = []
  for (const s of sentences(norm)) {
    const low = s.toLowerCase()
    const un = UNSUPPORTED_RULES.find((r) => r.re.test(low))
    if (TRIGGER_RE.test(low) || un) {
      const item: SpecItem = { category: /remind|follow.?up|notify|alert|overdue|escalat|when .* then/.test(low) ? 'workflow' : 'automation', name: displayName(s.replace(/[.!?]+$/, '').slice(0, 90)), source: 'explicit', reason: 'you asked for this to happen automatically' }
      if (un && unsupported.some((u) => u.feature === un.feature)) {
        item.unsupported = { feature: un.feature, alternative: un.alternative }
        item.reason = `you asked for it; ${un.reason}`
      }
      ;(item.category === 'workflow' ? workflows : automations).push(item)
    }
    if (DASH_RE.test(low) && !QUESTION_RE.test(low)) dashboards.push({ category: 'dashboard', name: displayName(s.replace(/[.!?]+$/, '').slice(0, 90)), source: 'explicit', reason: 'you asked for a dashboard or report' })
  }
  for (const m of norm.toLowerCase().matchAll(ROLE_RE)) {
    const r = cleanName(m[1])
    if (r && !ROLE_PRONOUN.has(singularWord(r)) && !roles.some((x) => nameKey(x.name) === nameKey(r))) roles.push({ category: 'role', name: displayName(singularWord(r)), source: 'explicit', reason: `you said who can ${m[2]} what` })
  }
  return { workflows, automations, dashboards, roles }
}

// ---- remove requests ---------------------------------------------------------------------------------------------------------

function extractRemovals(t: string, target: string | undefined): SpecItem[] {
  const out: SpecItem[] = []
  const re = /\b(?:delete|remove|drop|get rid of|erase|archive|deactivate|discard|scrap|throw away)\s+(?:all\s+)?(?:the\s+|my\s+|our\s+)?((?:[a-z][a-z-]*\s+){0,3}?[a-z][a-z-]*?)\s*(field|column|module|table|form|view|dashboard|workflow|automation|role|pipeline|stage|relationship|widget)?(?=\s+(?:from|in|on|of|because|since|as|and)\b|[.,;!?]|\s*$)/g
  for (const m of t.matchAll(re)) {
    const name = cleanName(m[1])
    if (!name || /^(it|them|everything|all|that|this|duplicates?)$/.test(name)) continue
    const kind = m[2]
    const category = kind === 'module' || kind === 'table' ? 'module' : kind === 'form' ? 'form' : kind === 'workflow' || kind === 'automation' ? 'workflow' : kind === 'dashboard' || kind === 'widget' ? 'dashboard' : kind === 'role' ? 'role' : kind === 'relationship' ? 'relationship' : 'field'
    out.push({ category, name: displayName(name), module: category === 'field' ? target : undefined, negated: true, source: 'explicit', reason: 'you asked to remove it' })
  }
  return out
}

// ---- the stage itself -----------------------------------------------------------------------------------------------------------

const MONEY = /\b(fee|fees|payment|payments|invoice|invoices|refund|price|pricing|rent|salary|payroll|commission|deposit|balance|outstanding|cost|revenue|budget|tax|vat|charge|charges)\b/i
const CURRENCY_NAMED = /[£$€¥₹]|\b(gbp|usd|eur|aud|cad|nzd|chf|inr|jpy|cny|aed|zar|sek|nok|dkk|pounds?|dollars?|euros?|sterling|rupees?|yen|dirhams?|rand)\b/i

const nonSystem = (ws?: WorkspaceView) => (ws?.modules ?? []).filter((m) => !m.system && !m.archived)

/** Resolve the module a request is about: a selection wins, then a resolved reference, then a module named in the text. */
function targetModule(t: string, ws: WorkspaceView | undefined, refs: ResolvedReference[], sel: GeniSelection | undefined): { name?: string; viaSelection: boolean; ambiguous?: string[] } {
  if (sel && ws) {
    const r = resolveSelection(sel, ws)
    if (r.module) return { name: r.module.name, viaSelection: true }
  }
  const hit = refs.find((r) => (r.kind === 'module' || r.kind === 'form') && r.score > 0)
  if (hit) {
    const mod = hit.kind === 'form' ? ws?.modules.find((m) => m.id === hit.moduleId) : ws?.modules.find((m) => m.id === hit.id)
    return { name: mod?.name ?? hit.name, viaSelection: false, ambiguous: hit.ambiguous }
  }
  const unresolved = refs.find((r) => r.kind === 'module' || r.kind === 'form')
  if (unresolved?.name) return { name: displayName(unresolved.name), viaSelection: false }
  const mods = nonSystem(ws)
  if (mods.length === 1) return { name: mods[0].name, viaSelection: false }
  // a module named plainly in the text ("add a phone field to tenants")
  const lower = ` ${t.toLowerCase()} `
  const named = mods.filter((m) => new RegExp(`\\b${m.name.toLowerCase().replace(/[^a-z0-9 ]/g, '')}\\b|\\b${(m.singularName ?? '').toLowerCase().replace(/[^a-z0-9 ]/g, '') || '$^'}\\b`).test(lower))
  if (named.length === 1) return { name: named[0].name, viaSelection: false }
  // "remove the late fee field from tenancies": a business noun after from/to/in/on is the module being talked about
  for (const m of lower.matchAll(/\b(?:from|to|in|on|into|of|for)\s+(?:the\s+)?(?:existing\s+)?([a-z][a-z-]*(?:\s[a-z][a-z-]*)?)\b/g)) {
    const words = cleanName(m[1]).split(' ').filter(Boolean)
    const w = words.find((x) => ENTITY_KEYS.has(nameKey(x)))
    if (w) return { name: displayName(w), viaSelection: false }
  }
  return { viaSelection: false }
}

export function normalizeRequest(raw: NormalizeInput): RequirementSpec {
  // several selections are allowed; the first one steers module targeting, all of them are listed in the assumptions
  const pickedAll = raw.selections?.length ? raw.selections : raw.selection ? [raw.selection] : []
  const lead = raw.selection ?? pickedAll.find((s) => resolveSelection(s, raw.workspace).module) ?? pickedAll[0]
  const input: NormalizeInput = { ...raw, selection: lead }
  const original = input.text
  const { text: normalized, corrections } = normalizeText(original)
  const t = normalized.toLowerCase().replace(/[’]/g, "'")
  const ws = input.workspace
  const mods = nonSystem(ws)
  const hasModules = mods.length > 0
  const answered = new Set(input.answeredIds ?? [])
  const { type: requestType, clear } = detectRequestType(t, hasModules)
  const destructive = requestType === 'remove'

  const refs = resolveReferences(t, ws, input.memory)
  const tgt = targetModule(t, ws, refs, input.selection)
  const unsupported = detectUnsupported(t)
  const assumptions: string[] = []

  // fields, forms, modules, relationships
  const draft: Draft = { fields: new Map(), conflicts: [], statements: new Map() }
  const moduleItems = requestType === 'analyze' || requestType === 'remove' ? [] : extractModules(t, requestType)
  const moduleNames = [...moduleItems.map((m) => m.name), ...mods.map((m) => m.name)]
  if (requestType !== 'analyze') {
    extractFields(t, tgt.name, draft)
    if (requestType !== 'remove') extractFieldLists(t, draft, moduleNames)
  }
  const removals = requestType === 'remove' ? extractRemovals(t, tgt.name) : []
  const relationships = requestType === 'analyze' || requestType === 'remove' ? [] : extractRelationships(t)
  const auto = requestType === 'analyze' ? { workflows: [], automations: [], dashboards: [], roles: [] } : extractAutomations(normalized, unsupported)

  // "the same for X": apply what the previous request did to the new target
  for (const r of refs) {
    if (r.kind !== 'previous' || !r.previous) continue
    const p = r.previous
    const targets = r.ambiguous?.length && r.score === 1 ? r.ambiguous : r.name ? [r.name] : []
    if (p.subjectKind === 'field' && p.subject) for (const m of targets) upsertField(draft, p.subject, m, { negated: false, fieldType: p.fieldType, required: p.required, source: 'inferred', reason: `"the same" as your previous request (${p.subject} field)` }, r.phrase)
    assumptions.push(`"${r.phrase}" was read as: repeat the previous change (${p.subjectKind ?? 'change'} "${p.subject ?? '?'}") on ${targets.length ? targets.join(', ') : 'the new target'}.`)
  }

  const fields = [...draft.fields.values()]
  const conflicts = [...draft.conflicts]
  // removal vs addition of the same thing
  for (const r of removals) {
    const added = fields.find((f) => !f.negated && r.category === 'field' && nameKey(f.name) === nameKey(r.name)) ?? moduleItems.find((mi) => r.category === 'module' && nameKey(mi.name) === nameKey(r.name))
    if (added) conflicts.push({ id: `presence_${nameKey(r.name)}`, statements: [`remove ${r.name}`, `add ${added.name}`], description: `You asked to both remove and add "${r.name}".`, options: [`Remove ${r.name}`, `Keep/add ${r.name}`] })
  }

  // industry knowledge, consulted before any design work
  const consult = consultIndustryLibrary(`${normalized} ${requestType === 'create' ? '' : mods.map((m) => m.name).join(' ')}`)
  const pkg: IndustryPackage | undefined = consult.matched ? industryById(consult.matched.id) : undefined
  const modulesOut: SpecItem[] = [...moduleItems]
  const inferredFields: SpecItem[] = []
  const inferredRel: SpecItem[] = []
  const recommendations: { modules: SpecItem[]; workflows: SpecItem[]; dashboards: SpecItem[]; roles: SpecItem[] } = { modules: [], workflows: [], dashboards: [], roles: [] }

  if (pkg && (requestType === 'create' || requestType === 'update' || requestType === 'expand')) {
    const have = new Set([...modulesOut.map((x) => nameKey(x.name)), ...mods.map((x) => nameKey(x.name))])
    if (requestType === 'create') {
      // a person who listed their own modules has set the scope: the library's core modules become suggestions then, not additions
      const scoped = moduleItems.length >= 3
      // "Fees" already stands for the library's "Fee charges" / "Fee payments" (same first word)
      const covered = (libName: string) => libName.includes(' ') && moduleItems.some((mi) => nameKey(mi.name) === nameKey(libName.split(' ')[0]))
      for (const lm of pkg.modules.filter((x) => x.core)) if (!have.has(nameKey(lm.name)) && !covered(lm.name)) {
        if (scoped) recommendations.modules.push({ category: 'module', name: lm.name, source: 'recommended', reason: `usually part of a ${pkg.label.toLowerCase()} system; not added because you listed your own modules` })
        else modulesOut.push({ category: 'module', name: lm.name, source: 'inferred', reason: `part of a typical ${pkg.label.toLowerCase()} system` })
        have.add(nameKey(lm.name))
      }
      for (const lm of pkg.modules.filter((x) => !x.core)) if (!have.has(nameKey(lm.name))) recommendations.modules.push({ category: 'module', name: lm.name, source: 'recommended', reason: `often added to ${pkg.label.toLowerCase()} systems (optional)` })
      for (const w of pkg.workflows) recommendations.workflows.push({ category: 'workflow', name: w.name, module: pkg.modules.find((x) => x.id === w.module)?.name, source: 'recommended', reason: w.note })
      for (const dsh of pkg.dashboards) recommendations.dashboards.push({ category: 'dashboard', name: dsh.name, source: 'recommended', reason: `typical metrics: ${dsh.widgets.map((x) => x.title).join(', ')}` })
      for (const r of pkg.roles) recommendations.roles.push({ category: 'role', name: r.name, source: 'recommended', reason: r.description })
    }
    // an explicit module the library knows: its typical fields and parent links are inferred
    for (const mi of moduleItems) {
      const lm = pkg.modules.find((x) => nameKey(x.name) === nameKey(mi.name))
      if (!lm) continue
      for (const f of lm.fields.slice(0, 10)) if (!fields.some((x) => nameKey(x.module ?? '') === nameKey(mi.name) && nameKey(x.name) === nameKey(f.name))) inferredFields.push({ category: 'field', name: f.name, module: mi.name, fieldType: f.type, required: f.required, source: 'inferred', reason: `typical ${lm.singular.toLowerCase()} field in ${pkg.label.toLowerCase()}` })
    }
    // parent links between modules that will both exist
    const will = new Set([...modulesOut.map((x) => nameKey(x.name)), ...mods.map((x) => nameKey(x.name))])
    for (const lm of pkg.modules) {
      if (!will.has(nameKey(lm.name))) continue
      if (!moduleItems.some((mi) => nameKey(mi.name) === nameKey(lm.name)) && !modulesOut.some((mo) => nameKey(mo.name) === nameKey(lm.name) && mo.source === 'inferred')) continue
      for (const p of lm.parents) {
        const parent = pkg.modules.find((x) => x.id === p)
        if (parent && will.has(nameKey(parent.name)) && !relationships.some((r) => nameKey(r.module ?? '') === nameKey(lm.name) && nameKey(r.target ?? '') === nameKey(parent.name))) inferredRel.push({ category: 'relationship', name: `${lm.singular} → ${parent.singular}`, module: lm.name, target: parent.name, source: 'inferred', reason: `a ${lm.singular.toLowerCase()} belongs to one ${parent.singular.toLowerCase()} in ${pkg.label.toLowerCase()} data` })
      }
    }
    assumptions.push(`Industry knowledge used: ${pkg.label}${consult.matched?.subcategory ? ` / ${consult.matched.subcategory.label}` : ''} (matched on ${consult.matched?.matchedKeywords.slice(0, 4).join(', ')}).`)
  }

  const withMemory = <T extends SpecItem>(items: T[]) => withoutRejected(items, input.memory)

  // what exists already
  const allFields = [...fields, ...inferredFields]
  const resolvedFields = allFields.map((f) => ({ ...f, existing: findExisting(f, ws) }))
  const resolvedModules = [...modulesOut].map((m) => ({ ...m, existing: findExisting(m, ws) }))
  const formItems: SpecItem[] = []
  for (const r of refs) if (r.kind === 'form' && r.id) formItems.push({ category: 'form', name: r.name ?? r.phrase, module: ws?.modules.find((m) => m.id === r.moduleId)?.name, source: 'explicit', reason: 'the form you pointed at', existing: { id: r.id, kind: 'form' } })
  const makeForm = /\b(?:an?|the|new)\s+((?:[a-z][a-z-]*\s+)?[a-z][a-z-]*?)\s+form\b/g
  for (const m of t.matchAll(makeForm)) {
    const n = cleanName(m[1])
    if (!n || formItems.some((f) => nameKey(f.name) === nameKey(`${n} form`))) continue
    formItems.push({ category: 'form', name: `${displayName(n)} form`, module: moduleNames.find((x) => nameKey(x) === nameKey(n)), source: 'explicit', reason: 'you asked for this form', existing: undefined })
  }
  for (const f of formItems) if (!f.existing) f.existing = findExisting(f, ws)

  // unsupported items must be visible even when no sentence carried them
  const automations = [...auto.automations]
  for (const u of unsupported) if (![...auto.workflows, ...auto.automations].some((a) => a.unsupported?.feature === u.feature)) automations.push({ category: 'automation', name: displayName(u.requested), source: 'explicit', reason: `you asked for it; ${u.reason}`, unsupported: { feature: u.feature, alternative: u.alternative } })

  // entities
  const entitySet = new Map<string, string>()
  for (const w of t.match(/\b[a-z][a-z-]+\b/g) ?? []) if (ENTITY_KEYS.has(nameKey(w))) entitySet.set(nameKey(w), singularWord(w))
  for (const m of [...moduleItems, ...mods.map((x) => ({ name: x.name }))]) entitySet.set(nameKey(m.name), singularWord(m.name.toLowerCase()))
  const entities = [...entitySet.values()].slice(0, 30)

  // ---- missing information (only what is material is marked as such) ----
  const missing: MissingInfo[] = []
  const meaningful = normalized.split(/\s+/).filter((w) => w.length > 2).length
  if (requestType === 'create' && !answered.has('business_type') && ((meaningful < 3 && !pkg && moduleItems.length === 0) || (!pkg && moduleItems.length === 0 && entities.length === 0 && meaningful < 6))) {
    missing.push({ id: 'business_type', question: 'What kind of business or team is this CRM for?', why: 'The request is too short to design anything useful.', options: ['Real estate / letting', 'School', 'Clinic', 'Agency', 'Sales team', 'Gym'], material: true, impact: 'high', confidence: 0.1 })
  }
  if ((requestType === 'create' || requestType === 'update' || requestType === 'expand') && MONEY.test(t) && !CURRENCY_NAMED.test(t) && !input.knownCurrency && !answered.has('currency') && !fields.every((f) => f.negated)) {
    missing.push({ id: 'currency', question: 'Which currency should amounts use?', why: 'Money fields and totals need one currency; there is no automatic conversion.', options: ['GBP', 'USD', 'EUR', 'AUD', 'CAD'], material: true, impact: 'high', confidence: 0.3 })
  } else if (input.knownCurrency) assumptions.push(`Amounts use ${input.knownCurrency}.`)
  if ((requestType === 'update' || requestType === 'expand') && fields.some((f) => !f.module && !f.negated) && !tgt.name && mods.length > 1 && !input.selection && !answered.has('field_target')) {
    const names = fields.filter((f) => !f.module).map((f) => f.name).slice(0, 2).join(', ')
    missing.push({ id: 'field_target', question: `Which module should the ${names} field go in?`, why: 'You have several modules and the request does not say which one.', options: mods.map((m) => m.name).slice(0, 6), material: true, impact: 'medium', confidence: 0.3 })
  }
  if (tgt.ambiguous?.length && !answered.has('ambiguous_target')) missing.push({ id: 'ambiguous_target', question: `Which one do you mean: ${tgt.ambiguous.slice(0, 4).join(', ')}?`, why: 'Your words match more than one existing item equally well.', options: tgt.ambiguous.slice(0, 6), material: true, impact: 'medium', confidence: 0.4 })
  if (requestType === 'remove' && removals.length === 0 && !input.selection && !answered.has('remove_target')) missing.push({ id: 'remove_target', question: 'What exactly should be removed?', why: 'Removing is hard to undo, so the target has to be certain.', options: mods.map((m) => m.name).slice(0, 6), material: true, impact: 'high', confidence: 0.2 })
  if ((requestType === 'update' || requestType === 'expand') && !clear && fields.length === 0 && moduleItems.length === 0 && formItems.length === 0 && auto.workflows.length === 0 && !input.selection && refs.length === 0 && meaningful < 4 && !answered.has('change_target')) missing.push({ id: 'change_target', question: 'What would you like to change?', why: 'The request does not say what to change.', options: [], material: true, impact: 'medium', confidence: 0.1 })
  // contradictions: the latest instruction wins and is disclosed; only a destructive contradiction (remove vs add) is asked
  for (const c of conflicts) {
    if (c.resolution) assumptions.push(`${c.description} The latest instruction wins: ${c.resolution}.`)
    else if (!answered.has(c.id)) missing.push({ id: c.id, question: `${c.description} Which do you want?`, why: 'The two instructions contradict each other and one of them removes something, so one has to win.', options: c.options, material: true, impact: 'medium', confidence: 0.2 })
  }
  // non-material gaps are filled with defaults and disclosed
  if (requestType === 'create' && moduleItems.length > 0) assumptions.push('Field names, icons and layout were chosen by default; change them any time.')
  if (fields.some((f) => !f.negated && f.source === 'explicit' && f.fieldType)) assumptions.push('Field types were inferred from the field names (for example phone -> Phone, rent -> Currency).')
  for (const u of unsupported) assumptions.push(`Not available: ${u.feature}. Instead: ${u.alternative}.`)
  if (hasModules && pickedAll.length) assumptions.push(`Selected target${pickedAll.length > 1 ? 's' : ''}: ${describeSelections(pickedAll, ws)}`)

  // ---- confidence ----
  const explicitCount = fields.filter((f) => f.source === 'explicit').length + moduleItems.length + relationships.length + auto.workflows.length + formItems.length
  let confidence = 0.45
  if (clear) confidence += 0.15
  if (consult.matched) confidence += 0.15
  if (explicitCount >= 2) confidence += 0.1
  if (input.selection || refs.some((r) => r.score >= 0.8 && !r.ambiguous)) confidence += 0.1
  confidence -= 0.2 * missing.filter((x) => x.material).length
  confidence = Math.max(0.05, Math.min(0.97, Math.round(confidence * 100) / 100))

  const dedupedFields = withMemory(resolvedFields)
  return {
    version: 1,
    original,
    normalized,
    corrections,
    requestType,
    destructive,
    confidence,
    industry: consult.matched,
    entities,
    modules: withMemory([...resolvedModules, ...recommendations.modules, ...removals.filter((r) => r.category === 'module')]),
    fields: [...dedupedFields, ...removals.filter((r) => r.category === 'field')],
    forms: [...formItems, ...removals.filter((r) => r.category === 'form')],
    relationships: withMemory([...relationships, ...inferredRel, ...removals.filter((r) => r.category === 'relationship')]),
    workflows: withMemory([...auto.workflows, ...recommendations.workflows, ...removals.filter((r) => r.category === 'workflow')]),
    dashboards: withMemory([...auto.dashboards, ...recommendations.dashboards, ...removals.filter((r) => r.category === 'dashboard')]),
    automations,
    roles: withMemory([...auto.roles, ...recommendations.roles, ...removals.filter((r) => r.category === 'role')]),
    references: refs,
    assumptions: [...new Set(assumptions)].slice(0, 14),
    missing,
    conflicts,
    unsupported,
  }
}
