import { normalizeText, tokenize } from './text'

/**
 * Semantic router: deterministic, embedding-free, well under 5 ms. Regex + keyword rules score each route; the route decides
 * which pipeline stages run, so a lookup never pays for retrieval or a model call and an action never reads a stale cache.
 * English, Urdu (Arabic script), Roman Urdu and Hinglish phrasings are covered.
 */
export type Route = 'crm_lookup' | 'crm_action' | 'memory_recall' | 'general_qa' | 'smalltalk'
export type LlmTier = 'none' | 'fast' | 'strong'

export interface Stages {
  /** semantic answer cache (ai_qa_cache + working-memory LRU) */
  cache: boolean
  /** short-TTL cache of read-only tool results */
  toolCache: boolean
  /** 'full' = hybrid funnel; 'facts' = the user's facts/preferences only (no embedding) */
  retrieval: 'none' | 'facts' | 'full'
  rerank: boolean
  llm: LlmTier
}

export const ROUTE_STAGES: Record<Route, Stages> = {
  crm_lookup: { cache: false, toolCache: true, retrieval: 'none', rerank: false, llm: 'none' },
  crm_action: { cache: false, toolCache: false, retrieval: 'facts', rerank: false, llm: 'strong' },
  memory_recall: { cache: true, toolCache: false, retrieval: 'full', rerank: true, llm: 'fast' },
  general_qa: { cache: true, toolCache: false, retrieval: 'full', rerank: true, llm: 'fast' },
  smalltalk: { cache: false, toolCache: false, retrieval: 'none', rerank: false, llm: 'fast' },
}

/** routes whose answers may be cached: never CRM data or action plans, they go stale */
export const CACHEABLE_ROUTES: ReadonlySet<Route> = new Set(['general_qa', 'memory_recall'])

export type ServerLookup = 'get_credit_balance' | 'get_storage_usage' | 'list_files'

export interface RouteDecision {
  route: Route
  confidence: number
  stages: Stages
  /** for crm_lookup: what to read without a model */
  lookup?: { tool: 'list_records'; module: string; limit: number } | { tool: 'list_modules' } | { tool: ServerLookup }
  scores: Record<Route, number>
}

const W = (words: string[]) => new RegExp(`(?:^|[^\\p{L}\\p{N}])(?:${words.join('|')})(?=$|[^\\p{L}\\p{N}])`, 'iu')

const SMALLTALK = W([
  'hi', 'hii+', 'hello', 'hey', 'heya', 'yo', 'thanks?', 'thank you', 'thx', 'ty', 'good (?:morning|afternoon|evening|night)', 'how are you', "how's it going", 'bye', 'goodbye', 'ok(?:ay)?', 'cool', 'great', 'nice',
  'salam', 'salaam', 'as+alam[ uo-]*alaikum', 'assalamualaikum', 'aoa', 'shukriya', 'shukria', 'meherbani', 'kaise ho', 'kaisay ho', 'kya haal hai', 'khuda hafiz', 'allah hafiz', 'namaste', 'theek hai', 'acha', 'achha',
  'السلام علیکم', 'سلام', 'شکریہ', 'خدا حافظ', 'کیسے ہو', 'کیا حال ہے',
])

const RECALL = W([
  'remind me', 'what did (?:we|i|you) (?:decide|say|agree|discuss|talk about|choose|pick)', 'what (?:was|were) (?:our|my|the) (?:decision|plan|agreement)s?', 'last time', 'earlier (?:we|i|you)', 'previously', 'do you remember', 'you remember', 'recall', 'what do you know about me', 'my preferences?', 'what have i told you', 'we (?:decided|agreed|discussed)',
  'pichli baar', 'pichhli baar', 'pichli dafa', 'pehle kya', 'pehle humne', 'yaad hai', 'yaad dilao', 'yaad dila do', 'yaad karo', 'humne kya (?:decide|tay|tai|faisla)', 'maine kya kaha', 'tumne kya kaha', 'kal kya baat', 'kya tay hua', 'kya decide hua', 'pichli meeting',
  'پچھلی بار', 'یاد ہے', 'یاد دلاؤ', 'یاد دلائیں', 'ہم نے کیا طے', 'میں نے کیا کہا', 'کیا طے ہوا',
])

const ACTION = W([
  'create', 'add', 'make', 'new', 'insert', 'update', 'change', 'edit', 'modify', 'set', 'rename', 'move', 'mark', 'assign', 'delete', 'remove', 'trash', 'archive', 'email', 'e-mail', 'send', 'mail', 'reply', 'schedule', 'book', 'invite', 'meeting', 'call', 'remind', 'automate', 'automation', 'workflow', 'import', 'upload', 'log',
  'banao', 'bana do', 'banaiye', 'add karo', 'add kar do', 'daal do', 'dal do', 'shamil karo', 'update karo', 'update kar do', 'badlo', 'badal do', 'change karo', 'delete karo', 'delete kar do', 'hata do', 'hatao', 'mita do', 'nikal do', 'bhejo', 'bhej do', 'email karo', 'mail karo', 'meeting rakho', 'meeting set karo', 'schedule karo', 'book karo',
  'بناؤ', 'بنائیں', 'شامل کرو', 'شامل کریں', 'تبدیل کرو', 'حذف', 'ہٹا دو', 'مٹا دو', 'بھیجو', 'بھیجیں', 'میٹنگ', 'ای میل',
])

const LOOKUP = W([
  'show', 'list', 'display', 'find', 'search', 'look up', 'lookup', 'get', 'view', 'open', 'see', 'fetch', 'how many', 'count', 'give me', 'pull up', 'latest', 'recent',
  'dikhao', 'dikha do', 'dikhaiye', 'dikhaao', 'batao', 'bata do', 'bataiye', 'kitne', 'kitni', 'list karo', 'dhoondo', 'dhundo', 'talash', 'kaun se', 'kon se', 'nikalo', 'chahiye', 'dekhna',
  'دکھاؤ', 'دکھائیں', 'بتاؤ', 'بتائیں', 'کتنے', 'کتنی', 'فہرست', 'تلاش',
])

const CRM_NOUN = W([
  'leads?', 'contacts?', 'deals?', 'customers?', 'clients?', 'companies', 'company', 'accounts?', 'records?', 'tasks?', 'invoices?', 'quotes?', 'products?', 'orders?', 'tickets?', 'opportunit(?:y|ies)', 'pipeline', 'prospects?', 'vendors?', 'suppliers?', 'students?', 'patients?', 'tenants?', 'properties', 'employees?', 'modules?', 'meetings', 'bookings?', 'projects?',
  'گاہک', 'رابطے', 'لیڈز', 'ریکارڈ',
])

const POSSESSIVE_NOUN = /(?:^|\s)(?:my|our|meri|mere|mera|hamari|hamare|humari|میری|میرے|ہماری)\s+\S+/iu
const CREDITS = W(['credits?', 'credit balance', 'balance', 'کریڈٹ'])
const STORAGE = W(['storage', 'space used', 'disk', 'jagah', 'اسٹوریج'])
const FILES = W(['my files', 'uploaded files', 'files', 'فائلیں'])
const MODULES = W(['modules', 'tables', 'what modules', 'which modules'])
const END = '(?=$|[^\\p{L}\\p{N}])'
const QUESTION = new RegExp(`\\?|؟|^(?:how|why|what|when|where|who|explain|kya|kaise|kyun|kyon|kab|kahan|کیا|کیسے|کیوں)${END}`, 'iu')
const HOW_TO = new RegExp(`^(?:how (?:do|can|to|would)|kaise|کیسے)${END}`, 'iu')
/** an English wh-question ("what does Mallory prefer, phone or email?") is not an imperative, even when it names an action word */
const WH_QUESTION = new RegExp(`^(?:what|which|who|whom|whose|when|where|why)${END}`, 'iu')

export interface RouterContext {
  /** module names of the workspace, to recognise "show the Students" even when the word is not a known CRM noun */
  modules?: { id?: string; name: string }[]
  hasAttachments?: boolean
}

const singular = (w: string) => w.replace(/ies$/, 'y').replace(/(?<=[^s])s$/, '')

/** the workspace module a lookup names, by whole name, plural/singular word match */
export function matchModule(text: string, modules: { name: string }[]): string | undefined {
  const low = normalizeText(text)
  const words = new Set(tokenize(text).flatMap((w) => [w, singular(w)]))
  let best: { name: string; s: number } | undefined
  for (const m of modules) {
    const name = normalizeText(m.name)
    if (!name) continue
    let s = 0
    if (low.includes(name)) s = 3 + name.length / 100
    else if (tokenize(m.name).every((w) => words.has(w) || words.has(singular(w)))) s = 2
    if (s && (!best || s > best.s)) best = { name: m.name, s }
  }
  return best?.name
}

export function classifyIntent(text: string, ctx: RouterContext = {}): RouteDecision {
  const t = normalizeText(text).slice(0, 2000)
  const n = tokenize(t).length
  const mods = ctx.modules ?? []
  const module = mods.length ? matchModule(t, mods) : undefined
  const noun = CRM_NOUN.test(t) || !!module
  const scores: Record<Route, number> = { crm_lookup: 0, crm_action: 0, memory_recall: 0, general_qa: 0.5, smalltalk: 0 }

  if (RECALL.test(t)) scores.memory_recall += 4
  if (ACTION.test(t)) scores.crm_action += noun ? 4 : 2.5
  if (LOOKUP.test(t) && noun) scores.crm_lookup += 3.5
  if (POSSESSIVE_NOUN.test(t) && noun) scores.crm_lookup += 1.5
  const serverRead = CREDITS.test(t) ? 'get_credit_balance' : STORAGE.test(t) ? 'get_storage_usage' : FILES.test(t) && !ACTION.test(t) ? 'list_files' : undefined
  if (serverRead && (LOOKUP.test(t) || QUESTION.test(t) || n <= 4)) scores.crm_lookup += 4
  if (MODULES.test(t) && (LOOKUP.test(t) || QUESTION.test(t))) scores.crm_lookup += 4
  // "how do I create a deal?" is a question about the product, not an action
  if (HOW_TO.test(t) && scores.crm_action) {
    scores.crm_action -= 2
    scores.general_qa += 2
  } else if (WH_QUESTION.test(t) && scores.crm_action) {
    scores.crm_action -= 2
    scores.general_qa += 1.5
  }
  // a lookup verb inside an action ("find Ada and delete her") stays an action
  if (scores.crm_action >= 4 && scores.crm_lookup) scores.crm_lookup -= 1
  if (SMALLTALK.test(t) && n <= 6 && Math.max(scores.crm_action, scores.crm_lookup, scores.memory_recall) === 0) scores.smalltalk += 3
  if (QUESTION.test(t)) scores.general_qa += 0.5

  const order: Route[] = ['memory_recall', 'crm_action', 'crm_lookup', 'smalltalk', 'general_qa']
  let route = order.reduce((best, r) => (scores[r] > scores[best] ? r : best), 'general_qa' as Route)
  // attachments always go to the model (it has to read them)
  if (ctx.hasAttachments && route !== 'crm_action') route = 'general_qa'

  let lookup: RouteDecision['lookup']
  if (route === 'crm_lookup') {
    if (serverRead) lookup = { tool: serverRead }
    else if (MODULES.test(t) && !module) lookup = { tool: 'list_modules' }
    else if (module) {
      const num = /\b(\d{1,3})\b/.exec(t)
      lookup = { tool: 'list_records', module, limit: Math.min(20, Math.max(1, num ? Number(num[1]) : 10)) }
    }
  }
  const total = Object.values(scores).reduce((a, b) => a + Math.max(0, b), 0) || 1
  const stages = { ...ROUTE_STAGES[route] }
  // a lookup the router cannot resolve on its own still needs a (fast) model to pick the module
  if (route === 'crm_lookup' && !lookup) stages.llm = 'fast'
  return { route, confidence: Number((Math.max(0, scores[route]) / total).toFixed(3)), stages, lookup, scores }
}
