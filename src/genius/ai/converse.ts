import { toCanonical } from './multilingual'

/**
 * Plain conversation that must never start a build or a change: greetings, thanks, "what can you do", "what do I have",
 * and questions that have nothing to do with the project. Deterministic, no model call, so it is instant and cannot fail.
 * Returns the reply, or null when the message is a real CRM request that the normal pipeline should handle.
 */
export interface ConverseState {
  modules: string[]
  workflows?: string[]
  dashboards?: string[]
}

const norm = (s: string) => toCanonical(s).toLowerCase().replace(/[’']/g, "'").replace(/[!.,]+$/g, '').replace(/\s+/g, ' ').trim()

const GREETING = /^(hi|hello|hey|hii+|heya|yo|good (morning|afternoon|evening)|salam|salaam|assalam ?o? ?alaikum|assalamualaikum|aoa|namaste|hola)\b[\s\S]{0,20}$/
const HOW_ARE_YOU = /^(how are you|how r u|kya haal|kia haal|kese ho|kaise ho|kaisa hai)\b/
const THANKS = /^(thanks|thank you|thx|ty|shukriya|shukria|jazak ?allah|great|awesome|nice|perfect|cool|ok(ay)?|okk+|theek hai|thik hai|acha|accha|got it|done)\b[\s\S]{0,25}$/
const BYE = /^(bye|goodbye|see you|allah hafiz|khuda hafiz|tata)\b/
const IDENTITY = /\b(who are you|what are you|aap kon|tum kon|your name|kon ho)\b/
const CAPABILITIES = /^(help|what can you do|what do you do|how (do|can) i use (this|you)|how does this work|kya kar sakte ho|kya kar sakta|madad|guide me|what can i ask)\b|\b(what can you do|how to use (this|you))\b/
const WHAT_I_HAVE = /\b(what (do|did) (i|we) have|what('?s| is) (in|inside) (my|this|the) (crm|project|workspace)|which modules|list (my |the )?modules|show (me )?(my |the )?modules|what modules)\b/
const CRM_WORDS = /\b(crm|module|modules|field|fields|record|records|contact|contacts|lead|leads|client|clients|customer|customers|deal|deals|invoice|invoices|project|projects|task|tasks|dashboard|workflow|automation|form|view|report|pipeline|stage|status|employee|employees|student|students|patient|patients|order|orders|product|products|sales|expense|expenses|revenue|budget|payment|payments|team|meeting|email|whatsapp|data|add|create|build|make|set up|change|update|delete|remove|rename|link|connect|calculate|formula|import|export|schedule|remind|notify|assign|track|manage|database|table|list|show|count|total|how many|undo|restore|fix)\b/
const QUESTIONISH = /^(what is|what's|what are|who is|who was|who are|where is|when was|when is|why is|why do|why does|how (do|does|did|is|are) (the |a |an )?(?!it\b|this\b|that\b)[a-z]+ (work|made|built|called)|tell me about|write|translate|define|explain|give me a|kya hai|kaun hai)\b/
/** words that point back at the project ("how is it calculated", "why is this red") */
const DEICTIC = /\b(it|its|this|that|these|those|they|them|here|there|mine|my|our|we|i|calculat\w*|balance|total|amount|status|owed|due)\b/

const CAN_DO = 'I build and run your CRM from plain words. For example: “create a CRM for my software agency”, “add a Budget field to Projects”, “show how many leads are open”, “build a dashboard of revenue and expenses”, or “/Employees add Abdullah, ahmed@example.com”.'

export function converse(request: string, state: ConverseState): string | null {
  const t = norm(request)
  if (!t) return null
  const has = state.modules.length > 0
  if (GREETING.test(t) && t.split(' ').length <= 5) return has ? `Hi! Your project has ${state.modules.length} module${state.modules.length === 1 ? '' : 's'} (${state.modules.slice(0, 6).join(', ')}${state.modules.length > 6 ? ', …' : ''}). What would you like to do next?` : `Hi! This space has no CRM yet. Tell me about your business and I will build one, for example “create a CRM for my software agency”.`
  if (HOW_ARE_YOU.test(t) || HOW_ARE_YOU.test(request.toLowerCase().trim())) return `I'm well, thanks. ${has ? 'What shall we change in your CRM?' : 'Tell me what kind of business you run and I will set up your CRM.'}`
  if (THANKS.test(t) && t.split(' ').length <= 5) return 'You are welcome. Tell me what to do next whenever you are ready.'
  if (BYE.test(t)) return 'Goodbye. Your project stays as it is, and I will pick up from there next time.'
  if (IDENTITY.test(t)) return `I am the CRM assistant for this space. ${CAN_DO}`
  if (CAPABILITIES.test(t)) return CAN_DO
  if (WHAT_I_HAVE.test(t)) {
    if (!has) return 'This space has no modules yet. Describe your business and I will build the CRM.'
    const wf = state.workflows?.length ? ` ${state.workflows.length} workflow${state.workflows.length === 1 ? '' : 's'}.` : ''
    const db = state.dashboards?.length ? ` ${state.dashboards.length} dashboard${state.dashboards.length === 1 ? '' : 's'}.` : ''
    return `This project has ${state.modules.length} module${state.modules.length === 1 ? '' : 's'}: ${state.modules.join(', ')}.${wf}${db}`
  }
  // a question with nothing about the CRM in it, and no name of anything in this project
  const known = state.modules.some((m) => m && t.includes(m.toLowerCase()))
  if (QUESTIONISH.test(t) && !CRM_WORDS.test(t) && !DEICTIC.test(t) && !known) {
    return `That is outside what I can help with here: I work on this CRM only, so I will not guess an answer. ${CAN_DO}`
  }
  return null
}
