import { describe, expect, it } from 'vitest'
import { CACHEABLE_ROUTES, classifyIntent, matchModule, ROUTE_STAGES, type Route } from '#/server/ai/router'

const MODULES = [{ name: 'Leads' }, { name: 'Contacts' }, { name: 'Deals' }, { name: 'Students' }, { name: 'Support Tickets' }]

const CASES: [string, Route][] = [
  // crm_lookup (English)
  ['show my leads', 'crm_lookup'],
  ['List all contacts', 'crm_lookup'],
  ['how many deals do we have?', 'crm_lookup'],
  ['What are my leads?', 'crm_lookup'],
  ['find the latest 5 students', 'crm_lookup'],
  ['How many credits do I have left?', 'crm_lookup'],
  ['How much storage am I using?', 'crm_lookup'],
  ['List the modules in my workspace', 'crm_lookup'],
  ['show support tickets', 'crm_lookup'],
  // crm_lookup (Roman Urdu / Hinglish / Urdu)
  ['meri leads dikhao', 'crm_lookup'],
  ['kitne contacts hain?', 'crm_lookup'],
  ['saare deals dikha do', 'crm_lookup'],
  ['mere students ki list batao', 'crm_lookup'],
  ['میری لیڈز دکھاؤ', 'crm_lookup'],
  ['کتنے رابطے ہیں؟', 'crm_lookup'],
  // crm_action
  ['Create a new lead named Ada Lovelace', 'crm_action'],
  ['update deal 42 to closed won', 'crm_action'],
  ['delete the contact John', 'crm_action'],
  ['send an email to ali@example.com about the invoice', 'crm_action'],
  ['schedule a meeting with Sara tomorrow at 3pm', 'crm_action'],
  ['set up an automation when a lead is created', 'crm_action'],
  ['find Ada and delete her record', 'crm_action'],
  ['ek naya contact banao Ali ke naam se', 'crm_action'],
  ['Ali ko email bhej do', 'crm_action'],
  ['is lead ko delete kar do', 'crm_action'],
  ['kal 3 baje meeting rakho Sara ke saath', 'crm_action'],
  ['نیا رابطہ بناؤ', 'crm_action'],
  // memory_recall
  ['remind me what we decided about pricing', 'memory_recall'],
  ['What did we decide on the call?', 'memory_recall'],
  ['what did I say last time about Acme?', 'memory_recall'],
  ['do you remember my email tone?', 'memory_recall'],
  ['pichli baar kya kaha tha', 'memory_recall'],
  ['humne kya decide kiya tha pricing pe', 'memory_recall'],
  ['yaad hai maine kya kaha tha?', 'memory_recall'],
  ['kal ki meeting mein kya decide hua tha', 'memory_recall'],
  ['پچھلی بار ہم نے کیا طے کیا تھا؟', 'memory_recall'],
  // general_qa
  ['What is a CRM pipeline?', 'general_qa'],
  ['How do I create a deal?', 'general_qa'],
  ['explain lead scoring to me', 'general_qa'],
  ['write a short tagline for a bakery', 'general_qa'],
  ['CRM kya hota hai?', 'general_qa'],
  ['what does Mallory prefer, phone calls or email?', 'general_qa'],
  // smalltalk
  ['hi', 'smalltalk'],
  ['Thanks!', 'smalltalk'],
  ['good morning', 'smalltalk'],
  ['assalam o alaikum', 'smalltalk'],
  ['shukriya', 'smalltalk'],
  ['السلام علیکم', 'smalltalk'],
  ['kaise ho', 'smalltalk'],
]

describe('intent router', () => {
  it.each(CASES)('%s -> %s', (text, route) => {
    expect(classifyIntent(text, { modules: MODULES }).route).toBe(route)
  })

  it('a lookup it can resolve runs without a model; one it cannot falls back to the fast tier', () => {
    const d = classifyIntent('show my leads', { modules: MODULES })
    expect(d.lookup).toEqual({ tool: 'list_records', module: 'Leads', limit: 10 })
    expect(d.stages.llm).toBe('none')
    expect(classifyIntent('find the latest 5 students', { modules: MODULES }).lookup).toEqual({ tool: 'list_records', module: 'Students', limit: 5 })
    expect(classifyIntent('show 500 deals', { modules: MODULES }).lookup).toMatchObject({ limit: 20 })
    expect(classifyIntent('How many credits do I have left?').lookup).toEqual({ tool: 'get_credit_balance' })
    const unknown = classifyIntent('show my invoices', { modules: MODULES })
    expect(unknown.route).toBe('crm_lookup')
    expect(unknown.lookup).toBeUndefined()
    expect(unknown.stages.llm).toBe('fast')
  })

  it('every route lists its stages; only general_qa and memory_recall may use the answer cache', () => {
    expect([...CACHEABLE_ROUTES].sort()).toEqual(['general_qa', 'memory_recall'])
    for (const [r, s] of Object.entries(ROUTE_STAGES)) expect(s.cache).toBe(CACHEABLE_ROUTES.has(r as Route))
    expect(ROUTE_STAGES.crm_action).toMatchObject({ cache: false, retrieval: 'facts', llm: 'strong' })
    expect(ROUTE_STAGES.memory_recall).toMatchObject({ retrieval: 'full', rerank: true })
  })

  it('attachments always go to the model', () => {
    expect(classifyIntent('show my leads', { modules: MODULES, hasAttachments: true }).route).toBe('general_qa')
    expect(classifyIntent('create a lead from this', { hasAttachments: true }).route).toBe('crm_action')
  })

  it('matches module names by whole name or by word', () => {
    expect(matchModule('open support tickets please', MODULES)).toBe('Support Tickets')
    expect(matchModule('show me a student', MODULES)).toBe('Students')
    expect(matchModule('nothing here', MODULES)).toBeUndefined()
  })

  it('is deterministic and fast (well under 5 ms per call)', () => {
    const t0 = performance.now()
    for (let i = 0; i < 200; i++) for (const [text] of CASES.slice(0, 10)) classifyIntent(text, { modules: MODULES })
    const per = (performance.now() - t0) / 2000
    expect(per).toBeLessThan(5)
    expect(classifyIntent('show my leads', { modules: MODULES })).toEqual(classifyIntent('show my leads', { modules: MODULES }))
  })
})
