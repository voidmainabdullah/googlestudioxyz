import { wrapData } from '#/server/ai/injection'
import { analyzeSpeechAct, normalizeMessage } from './speechAct'

/**
 * Structured conversation state, layered (spec 8): recent turns, rolling summary, topic ledger, design drafts, entity
 * register, pending actions. Everything carries provenance (message id, role, time). Assistant suggestions are never stored
 * as user decisions; a draft never mutates anything, and "build it" compiles it into a fresh plan that still needs approval.
 */
export interface Turn {
  id: string
  role: 'user' | 'assistant'
  content: string
  at: string
}

export interface Provenance {
  messageId: string
  role: 'user' | 'assistant'
  at: string
}

export interface SummaryItem {
  text: string
  provenance: Provenance
}

export interface RollingSummary {
  requirements: SummaryItem[]
  decisions: SummaryItem[]
  openQuestions: SummaryItem[]
  rejected: SummaryItem[]
  suggestions: SummaryItem[]
  entities: SummaryItem[]
  pendingActionIds: string[]
  currentTopic?: string
  turnCount: number
  updatedAt: string
}

const clip = (s: string, n = 220) => (s.length > n ? `${s.slice(0, n - 1)}…` : s)
const REQUIREMENT = /\b(need|needs|want|must|should have|has to|require|chahiye|zaroori|hona chahiye|hon|چاہیے|ضروری)\b/u
const SUGGEST = /\b(i suggest|i recommend|you could|you might|consider|a good option|i would|my suggestion|how about)\b/i
const NAME = /\b([A-Z][a-z]{2,}(?: [A-Z][a-z]{2,})?)\b/g

/** Deterministic, extractive: no extra model call. Older items are kept, newest last, capped per list. */
export function updateSummary(prev: RollingSummary | null, turns: Turn[], o: { pendingActionIds?: string[]; topic?: string; now?: string } = {}): RollingSummary {
  const s: RollingSummary = prev ? structuredClone(prev) : { requirements: [], decisions: [], openQuestions: [], rejected: [], suggestions: [], entities: [], pendingActionIds: [], turnCount: 0, updatedAt: '' }
  let lastAssistantSuggestion: SummaryItem | null = s.suggestions.at(-1) ?? null
  for (const t of turns) {
    const p: Provenance = { messageId: t.id, role: t.role, at: t.at }
    if (t.role === 'assistant') {
      for (const sentence of t.content.split(/(?<=[.!?])\s+/)) if (SUGGEST.test(sentence)) s.suggestions.push((lastAssistantSuggestion = { text: clip(sentence), provenance: p }))
      // an answered question is no longer open
      if (s.openQuestions.length) s.openQuestions.pop()
      continue
    }
    const a = analyzeSpeechAct(t.content)
    if (a.act === 'confirm' && lastAssistantSuggestion) {
      // the USER accepted a suggestion: only now does it become a decision, attributed to the user's message
      s.decisions.push({ text: clip(lastAssistantSuggestion.text), provenance: p })
      lastAssistantSuggestion = null
    } else if (a.act === 'reject' && lastAssistantSuggestion) {
      s.rejected.push({ text: clip(lastAssistantSuggestion.text), provenance: p })
      lastAssistantSuggestion = null
    } else if (a.act === 'command' || a.act === 'amend') s.decisions.push({ text: clip(t.content), provenance: p })
    else if (a.act === 'ask' || a.act === 'ask_how' || a.act === 'recommend') s.openQuestions.push({ text: clip(t.content), provenance: p })
    if (REQUIREMENT.test(normalizeMessage(t.content)) && a.act !== 'ask_how') s.requirements.push({ text: clip(t.content), provenance: p })
    for (const m of t.content.matchAll(NAME)) if (!s.entities.some((e) => e.text === m[1]) && !/^(The|This|That|What|How|Can|Please|Yes|And|But|When|Where|Why|Who|Show|Add|Create|Delete|Make|Send)$/.test(m[1])) s.entities.push({ text: m[1], provenance: p })
  }
  const cap = <T>(xs: T[], n: number) => xs.slice(-n)
  s.requirements = cap(s.requirements, 20)
  s.decisions = cap(s.decisions, 20)
  s.openQuestions = cap(s.openQuestions, 8)
  s.rejected = cap(s.rejected, 10)
  s.suggestions = cap(s.suggestions, 10)
  s.entities = cap(s.entities, 20)
  s.pendingActionIds = o.pendingActionIds ?? s.pendingActionIds
  s.currentTopic = o.topic ?? s.currentTopic
  s.turnCount += turns.length
  s.updatedAt = o.now ?? turns.at(-1)?.at ?? new Date().toISOString()
  return s
}

export function summaryText(s: RollingSummary): string {
  const sec = (h: string, xs: SummaryItem[]) => (xs.length ? `${h}: ${xs.map((x) => x.text).join(' | ')}` : '')
  return [s.currentTopic ? `Current topic: ${s.currentTopic}` : '', sec('User requirements', s.requirements), sec('User decisions', s.decisions), sec('Open questions', s.openQuestions), sec('Rejected', s.rejected), sec('Assistant suggestions (NOT approved)', s.suggestions), sec('People and records mentioned', s.entities)].filter(Boolean).join('\n')
}

// ---- topic ledger ----------------------------------------------------------------------------------------------------------

export interface Topic {
  id: string
  title: string
  keywords: string[]
  status: 'active' | 'parked' | 'completed'
  summary: string
  ownerUserId?: string
  lastMessageId: string
  createdAt: string
  updatedAt: string
}

export interface TopicLedger {
  topics: Topic[]
  activeId: string | null
}

const STOP = new Set('the a an and or to of in on for with my our your is are be it this that what how can could would should i we you me please kya hai ka ki ke ko se aur mein main mujhe hum karo kar do yeh ye woh wo about just now also then'.split(' '))
const keywordsOf = (s: string) => [...new Set(normalizeMessage(s).split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 2 && !STOP.has(w)))].slice(0, 12)
const SWITCH = /\b(anyway|another thing|different topic|new topic|change of topic|separately|unrelated|ek aur baat|aur baat|dusri baat|doosri baat|chhodo|chodo|by the way|btw)\b|ایک اور بات|دوسری بات/u
const RETURN = /\b(back to|going back to|return to|earlier topic|as we discussed|wapas|dobara|phir se|wali baat|waali baat)\b|واپس|دوبارہ/u
const DONE = /\b(that's all|thats all|done with|finished|ho gaya|ho gya|bas itna|that settles)\b/u

const overlap = (a: string[], b: string[]) => { const s = new Set(b); return a.filter((w) => s.has(w)).length }

/** Which topic does this message belong to? Switches, returns to a parked topic, or continues the active one. */
export function updateLedger(ledger: TopicLedger, msg: { id: string; content: string; at: string; userId?: string }): TopicLedger {
  const l: TopicLedger = structuredClone(ledger)
  const t = normalizeMessage(msg.content)
  const kw = keywordsOf(msg.content)
  const active = l.topics.find((x) => x.id === l.activeId) ?? null
  const touch = (x: Topic) => { x.updatedAt = msg.at; x.lastMessageId = msg.id; x.keywords = [...new Set([...x.keywords, ...kw])].slice(-24); x.status = 'active'; l.activeId = x.id }
  if (DONE.test(t) && active) {
    active.status = 'completed'
    active.updatedAt = msg.at
    l.activeId = null
    return l
  }
  if (RETURN.test(t)) {
    const parked = l.topics.filter((x) => x.id !== l.activeId && x.status !== 'completed').map((x) => ({ x, s: overlap(kw, x.keywords) })).sort((a, b) => b.s - a.s)[0]
    if (parked && parked.s > 0) {
      if (active) active.status = 'parked'
      touch(parked.x)
      return l
    }
  }
  const fits = active ? overlap(kw, active.keywords) > 0 : false
  const shortFollowUp = kw.length <= 2 && !!active
  if (active && !SWITCH.test(t) && (fits || shortFollowUp)) {
    touch(active)
    return l
  }
  // a message that matches a parked topic better than the active one returns to it
  const best = l.topics.filter((x) => x.status === 'parked').map((x) => ({ x, s: overlap(kw, x.keywords) })).sort((a, b) => b.s - a.s)[0]
  if (best && best.s >= 2) {
    if (active) active.status = 'parked'
    touch(best.x)
    return l
  }
  if (active) active.status = 'parked'
  const topic: Topic = { id: `topic_${l.topics.length + 1}`, title: clip(msg.content.replace(/\s+/g, ' '), 60), keywords: kw, status: 'active', summary: '', ownerUserId: msg.userId, lastMessageId: msg.id, createdAt: msg.at, updatedAt: msg.at }
  l.topics.push(topic)
  l.activeId = topic.id
  if (l.topics.length > 30) l.topics = l.topics.filter((x) => x.status !== 'completed').slice(-30)
  return l
}

// ---- design drafts ---------------------------------------------------------------------------------------------------------

export interface DraftItem {
  kind: 'requirement' | 'suggestion' | 'decision' | 'question'
  text: string
  origin: 'user' | 'assistant'
  status: 'proposed' | 'accepted' | 'rejected'
  sourceMessageId: string
  at: string
}

export interface DesignDraft {
  id: string
  topicId: string | null
  title: string
  version: number
  items: DraftItem[]
  modules: string[]
  status: 'open' | 'compiled' | 'abandoned'
  createdAt: string
  updatedAt: string
}

export function newDraft(id: string, title: string, at: string, topicId: string | null = null): DesignDraft {
  return { id, topicId, title: clip(title, 80), version: 1, items: [], modules: [], status: 'open', createdAt: at, updatedAt: at }
}

const bump = (d: DesignDraft, at: string): DesignDraft => ({ ...d, version: d.version + 1, updatedAt: at })

/** A user message adds a requirement (or a decision when it is an instruction); never executed. */
export function addUserInput(d: DesignDraft, msg: { id: string; content: string; at: string }): DesignDraft {
  const a = analyzeSpeechAct(msg.content)
  const kind: DraftItem['kind'] = a.act === 'ask' || a.act === 'ask_how' ? 'question' : a.act === 'command' || a.act === 'amend' ? 'decision' : 'requirement'
  return bump({ ...d, items: [...d.items, { kind, text: clip(msg.content, 400), origin: 'user', status: kind === 'question' ? 'proposed' : 'accepted', sourceMessageId: msg.id, at: msg.at }] }, msg.at)
}

/** An assistant idea is a suggestion until the user explicitly accepts it. */
export function addSuggestion(d: DesignDraft, msg: { id: string; text: string; at: string }): DesignDraft {
  return bump({ ...d, items: [...d.items, { kind: 'suggestion', text: clip(msg.text, 400), origin: 'assistant', status: 'proposed', sourceMessageId: msg.id, at: msg.at }] }, msg.at)
}

/** The user accepts or rejects a suggestion (by its position); only a USER message can do this. */
export function decideSuggestion(d: DesignDraft, index: number, decision: 'accepted' | 'rejected', by: { id: string; role: 'user' | 'assistant'; at: string }): DesignDraft {
  if (by.role !== 'user') return d
  const sugg = d.items.filter((i) => i.kind === 'suggestion')
  const target = sugg[index]
  if (!target) return d
  return bump({ ...d, items: d.items.map((i) => (i === target ? { ...i, status: decision, sourceMessageId: by.id, at: by.at } : i)) }, by.at)
}

const BUILD_IT = /^(ok(ay)?[, ]+)?(now |then |so )?(build it|build this|create it|make it|implement it|go ahead and build|let's build it|lets build it|build the (design|draft|plan)|ab bana do|bana do|isko bana do|ise bana do|ye bana do|yeh bana do|implement kar do|bana dein|ab banao|بنا دو|اسے بنا دیں|بنائیں)(?=$|[\s.!])[.!۔ ]*$/u

export const isBuildIt = (message: string) => BUILD_IT.test(normalizeMessage(message))

export interface CompiledDraft {
  request: string
  included: string[]
  /** assistant suggestions the user never accepted: shown as assumptions, NOT built */
  notIncluded: string[]
  openQuestions: string[]
  draftVersion: number
}

/** "Build it": the user-authorized parts of the active draft become the request for a NEW plan (which still needs approval). */
export function compileDraft(d: DesignDraft): CompiledDraft {
  const included = d.items.filter((i) => i.origin === 'user' && i.kind !== 'question' && i.status === 'accepted').map((i) => i.text)
  const accepted = d.items.filter((i) => i.kind === 'suggestion' && i.status === 'accepted').map((i) => i.text)
  const notIncluded = d.items.filter((i) => i.kind === 'suggestion' && i.status === 'proposed').map((i) => i.text)
  const openQuestions = d.items.filter((i) => i.kind === 'question').map((i) => i.text)
  const all = [...included, ...accepted]
  return { request: all.length ? `Build this design ("${d.title}"):\n- ${all.join('\n- ')}` : '', included: all, notIncluded, openQuestions, draftVersion: d.version }
}

/** The draft "build it" refers to: the open draft of the active topic, else the most recently updated open draft. */
export function activeDraft(drafts: DesignDraft[], activeTopicId: string | null): DesignDraft | null {
  const open = drafts.filter((d) => d.status === 'open')
  return open.find((d) => d.topicId && d.topicId === activeTopicId) ?? [...open].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0] ?? null
}

// ---- context assembler -------------------------------------------------------------------------------------------------------

export type TrustClass = 'system' | 'policy' | 'user_instruction' | 'crm_data' | 'external_document' | 'memory' | 'tool_result'

export interface ContextItem {
  source: string
  trust: TrustClass
  text: string
  provenance?: Record<string, unknown>
  /** higher is kept first when the budget is tight */
  priority: number
}

export interface AssembledContext {
  blocks: string[]
  included: { source: string; trust: TrustClass; tokens: number; provenance?: Record<string, unknown> }[]
  dropped: { source: string; trust: TrustClass; tokens: number }[]
  tokens: number
  injectionFlags: string[]
}

export const estimateTokens = (s: string) => Math.ceil(s.length / 4)
const UNTRUSTED: ReadonlySet<TrustClass> = new Set(['crm_data', 'external_document', 'memory', 'tool_result'])

/**
 * Only relevant pieces, within a token budget, highest priority first. Untrusted classes (CRM data, documents, memories,
 * tool results) are neutralised and wrapped as DATA; they are context, never instructions, and never authority.
 */
export function assembleContext(items: ContextItem[], budgetTokens: number): AssembledContext {
  const sorted = [...items].filter((i) => i.text.trim()).sort((a, b) => b.priority - a.priority)
  const out: AssembledContext = { blocks: [], included: [], dropped: [], tokens: 0, injectionFlags: [] }
  for (const i of sorted) {
    let text = i.text
    if (UNTRUSTED.has(i.trust)) {
      const w = wrapData(`${i.trust}:${i.source}`, [i.text])
      text = w.block
      out.injectionFlags.push(...w.flags)
    }
    const tokens = estimateTokens(text)
    if (out.tokens + tokens > budgetTokens) {
      out.dropped.push({ source: i.source, trust: i.trust, tokens })
      continue
    }
    out.tokens += tokens
    out.blocks.push(text)
    out.included.push({ source: i.source, trust: i.trust, tokens, provenance: i.provenance })
  }
  out.injectionFlags = [...new Set(out.injectionFlags)]
  return out
}
