import { parseIntent } from '../ai/intent-parser'
import { looksLikeBuildBrief } from './claims'
import { analyzeSpeechAct, grantsWrite, normalizeMessage, type SpeechAnalysis } from './speechAct'

/**
 * The conversation-versus-action gate. ONE deterministic decision per user message, shared by the browser pipeline (isDiscussion /
 * sendToStudio) and the server graph (classify node). Conversation is the default: only an explicit instruction to change something
 * reaches planning. It builds on analyzeSpeechAct (English, Urdu script, Roman Urdu, Hinglish, misspellings) and parseIntent; it does
 * not add a second classifier.
 */
export type TurnKind =
  | 'conversation' // greetings, small talk, "baat sun", "I have an idea"
  | 'question' // questions and explanations
  | 'brainstorm' // advice, "what do you think", "improve my sales process"
  | 'read' // read-only CRM query ("show me overdue fees")
  | 'analysis' // data analysis, summary, report
  | 'build' // create a module / CRM
  | 'modify' // change fields, records, dashboards
  | 'automation' // create or change an automation
  | 'external' // email, meeting, integration
  | 'compound' // several actions in one message
  | 'followup' // yes / no / amend: answers a pending proposal; handled by the existing turn gate
  | 'ambiguous' // might be a request, might not: ask one short question

export interface TurnClass {
  kind: TurnKind
  /** the only thing that may reach the builder, action planning or the execution engine */
  mutating: boolean
  /** conversation: answer in text. read: answer from CRM data. write: planning. followup: pending-proposal turn. */
  route: 'conversation' | 'read' | 'write' | 'followup'
  language: SpeechAnalysis['language']
  /** a deterministic reply that needs no model and no CRM access ("Haan, bolo. Sun raha hoon.") */
  reply?: string
  /** one short clarifying question (ambiguous only) */
  clarify?: string
  /** discuss-only is on and the message asked for a change: explain it, do not draft or apply it */
  suppressed?: boolean
  signals: string[]
}

export interface GateOptions {
  discussOnly?: boolean
  hasModules?: boolean
  knownNames?: string[]
  /**
   * The earlier lines of this chat, oldest first, as "user: text" / "assistant: text" (a bare line counts as the user's).
   * The current message may be the last line; it is ignored there. Used to keep a conversation a conversation and to read
   * the answer to Genius's own question ("set it up now, or talk it through first?").
   */
  history?: string[]
}

const LISTEN = /\b(baat sun|baat suno|meri baat sun|meri baat suno|sun na|suno na|sun zara|suno zara|sunna|ek baat|ik baat|listen|hear me out|got a minute|can you hear me|are you there|kya tum sun rahe|sun rahe ho)\b/u
const LISTEN_URDU = /(بات سن|میری بات|سنو|سنیں)/u
const IDEA = /\b(i have an idea|got an idea|i have a thought|ek idea hai|ik idea hai|mere paas ek idea|idea hai|kuch sochna hai|kuch poochna hai|something to ask|i have a question|ek sawal)\b/u
const IDEA_URDU = /(ایک آئیڈیا|آئیڈیا ہے|ایک سوال)/u
const DISCUSS = /\b(discuss|let'?s talk|talk about|baat karte|baat karni|baat karein|karte hain baat|batein karte|chat about|can we discuss|think about|brainstorm|samjhao|samjha do|help me understand|understand)\b/u
const THINK = /\b(what do you think|your opinion|aap ki raay|tumhari raay|kya lagta|kya khayal|advice|suggest|improve|best approach|best way|better way|acha rahega|achha rahega|theek rahega|sahi rahega|should i|should we)\b/u
const BUILD_WANT = /\b(i (want|need)|mujhe|hamein|humein|chahiye)\b/u
const ARTIFACT = /\b(field|fields|column|module|modules|dashboard|widget|widgets|automation|automations|workflow|workflows|form|forms|pipeline|view|views|report)\b/u
const ANALYSIS = /\b(analy[sz]e|analysis|summari[sz]e|summary|report|performance|trend|trends|breakdown|insights?|review)\b/u
const READISH = /\b(show|list|display|overdue|how many|how much|count|total|kitne|kitni|kitna|dikhao|dikha do|batao)\b/u
const EXPLICIT_VERB = /\b(create|add|make|build|set ?up|insert|rename|delete|remove|generate|update|change|modify|enable|disable)\b/u
const REPORT_REQUEST = /\b(generate|create|make|prepare|write|produce|give me|build|banao|bana do|bana dein|tayar karo)\b.{0,40}\b(report|summary|analysis|overview|review)\b.{0,12}\b(of|on|about|for|ka|ki|ke)\b/u
const REPORT_REQUEST_ROMAN = /\b(report|summary|khulasa|tajziya|analysis)\b.{0,12}\b(banao|bana do|bana dein|banaiye|tayar karo|tayar kar do|dijiye|do)\b/u
const PRONOUN_ONLY = /^(it|this|that|isko|usko|ye|yeh|woh|wo)\b/u

/** short Roman Urdu phrases are often detected as English, so the reply language also looks at the words themselves */
const ROMAN_WORDS = /\b(baat|sun|suno|sunna|yaar|bolo|haan|salam|salaam|alaikum|aoa|idea hai|kya|hai|hain|karo|karte|batao|sawal|meri|mera|mujhe|tum|aap)\b/u
const isRoman = (a: SpeechAnalysis) => a.language === 'roman_urdu' || a.language === 'hinglish' || ROMAN_WORDS.test(a.normalized)
const greeting = (a: SpeechAnalysis): string => {
  const roman = isRoman(a)
  if (a.language === 'urdu') return 'جی، بولیں۔ میں سن رہا ہوں۔'
  return roman ? 'Haan, bolo. Sun raha hoon.' : "I'm listening. Go ahead."
}
const ideaReply = (a: SpeechAnalysis): string => {
  if (a.language === 'urdu') return 'ضرور، بتائیں۔ آپ کا آئیڈیا کیا ہے؟'
  return isRoman(a) ? 'Zaroor, batao. Idea kya hai?' : "Sure, tell me. What's the idea?"
}
const hello = (a: SpeechAnalysis): string => {
  if (a.language === 'urdu') return 'وعلیکم السلام! بتائیں، میں کیسے مدد کروں؟'
  return isRoman(a) ? 'Haan ji, bolo. Main kaise madad kar sakta hoon?' : 'Hey! What would you like to talk about?'
}
const askBoth = (a: SpeechAnalysis): string => {
  if (a.language === 'urdu') return 'کیا آپ چاہتے ہیں کہ میں یہ ابھی بنا دوں، یا پہلے اس پر بات کریں؟'
  return isRoman(a) ? 'Kya main ye abhi bana doon, ya pehle iske baare mein baat karein?' : 'Do you want me to set this up now, or talk it through first?'
}

function classifyBase(message: string, opts: GateOptions = {}): TurnClass {
  const a = analyzeSpeechAct(message)
  const t = normalizeMessage(message)
  const intent = parseIntent(message, { hasModules: opts.hasModules ?? true, knownNames: opts.knownNames })
  const base = { language: a.language, signals: [...a.signals, ...intent.signals] }
  const done = (kind: TurnKind, route: TurnClass['route'], extra: Partial<TurnClass> = {}): TurnClass => {
    const mutating = route === 'write'
    // Discuss Only: a requested change is explained, never drafted or applied
    if (mutating && opts.discussOnly) return { ...base, kind, mutating: false, route: 'conversation', suppressed: true, ...extra }
    return { ...base, kind, mutating, route, ...extra }
  }

  if (a.act === 'confirm' || a.act === 'reject' || a.act === 'amend' || a.act === 'supply_detail') return done('followup', 'followup')

  // a long brief that opens by asking for a whole system is a build. Its specification is full of "do not ..." (do not duplicate, do not
  // overwrite) and of words like "test" and "restore"; those describe the system, they do not cancel the request.
  if (intent.signals.includes('long-brief-opens-with-build')) return done('build', 'write')

  // "Generate a professional report of my academy's performance" asks for a written analysis of existing data, not for a new CRM object.
  // (A report of / on / about / for something. "Create a Fees report module" has no such object and still builds.)
  if ((REPORT_REQUEST.test(t) || REPORT_REQUEST_ROMAN.test(t)) && !/\b(module|field|dashboard|widget|automation|workflow|form|pipeline)\b/u.test(t) && !a.negated && !a.hypothetical) return done('analysis', 'read')

  // a long description of a CRM to build (several modules, fields, dashboards...) is a build request even though it is phrased as a statement
  if (looksLikeBuildBrief(message) && !a.negated && !a.hypothetical) return done('build', 'write')

  // 1. explicit instruction to change something (negated, hypothetical, questions and reported speech never get here)
  if (grantsWrite(a)) {
    const kind: TurnKind = intent.multi && intent.classes.length > 1 ? 'compound' : a.capability === 'automation' ? 'automation' : a.capability === 'integration' ? 'external' : intent.intent === 'new_build' ? 'build' : 'modify'
    return done(kind, 'write')
  }

  // 2. pure conversation: greetings, "baat sun", "I have an idea". Answered without a model call or any CRM access.
  if (a.act === 'chat') {
    if (LISTEN.test(t) || LISTEN_URDU.test(message)) return done('conversation', 'conversation', { reply: greeting(a) })
    if (IDEA.test(t) || IDEA_URDU.test(message)) return done('conversation', 'conversation', { reply: ideaReply(a) })
    if (/^(hi|hello|hey|hii+|salam|salaam|assalam ?o ?alaikum|namaste|aoa|good (morning|afternoon|evening))\b/u.test(t) || /^(السلام علیکم|سلام)/u.test(message)) return done('conversation', 'conversation', { reply: hello(a) })
    if (DISCUSS.test(t)) return done('conversation', 'conversation')
    if (THINK.test(t)) return done('brainstorm', 'conversation')

    // the parser found a configuration, a build or a removal in a plain statement ("calculate remaining from total")
    if (['configure', 'new_build', 'delete_or_deactivate', 'restore_version'].includes(intent.intent) && intent.confidence >= 0.6 && !intent.signals.includes('default-modify')) return done(intent.intent === 'new_build' ? 'build' : 'modify', 'write')
    // a want/need for a concrete CRM artifact ("mujhe parent phone field chahiye", "I want a dashboard") is a request
    if (BUILD_WANT.test(t) && ARTIFACT.test(t)) return done(/dashboard|widget|report/.test(t) ? 'modify' : 'modify', 'write')
    // read-only retrieval and analysis go to the data path
    if (ANALYSIS.test(t) && !a.signals.includes('reported-speech')) return done('analysis', 'read')
    if (intent.readOnly && (READISH.test(t) || READ_VERB(t))) return done('read', 'read')
    // showing or listing is a read, safe by default, even when the verb also exists in the modify vocabulary
    if (READ_VERB(t) || /^(show|list|display)\b/u.test(t)) return done('read', 'read')
    // an imperative with a CRM verb that the speech-act pass left as chat ("add nh hwa", "overdue fees dikhao" handled above)
    if (intent.signals.includes('modify-verb') && !intent.readOnly) return done('modify', 'write')
    // a bare noun phrase that names a CRM thing ("fees automation", "parent phone"): could be either
    if (ARTIFACT.test(t) && t.split(' ').length <= 4 && !PRONOUN_ONLY.test(t)) return done('ambiguous', 'conversation', { clarify: askBoth(a) })
    return done('conversation', 'conversation')
  }

  // "In my existing Students module, create a new field named Parent Phone ...": an imperative with a CRM object is a command even when
  // the speech-act pass read the data nouns as a data question. Questions, negations and hypotheticals never reach here.
  if (a.act === 'ask' && !a.signals.includes('interrogative') && !a.negated && !a.hypothetical && !DISCUSS.test(t) && !THINK.test(t) && EXPLICIT_VERB.test(t) && (ARTIFACT.test(t) || (opts.knownNames ?? []).some((n) => n && t.includes(n.toLowerCase())))) return done(intent.multi && intent.classes.length > 1 ? 'compound' : 'modify', 'write')

  // a calculation, rule or dashboard stated in plain words is a configuration request unless it is phrased as a question
  if (intent.intent === 'configure' && !a.negated && !a.hypothetical && !a.signals.includes('interrogative') && intent.confidence >= 0.6) return done('modify', 'write')

  // "Analyze my data ... do not modify anything": the negation protects the data; the request itself is an analysis
  if (a.act !== 'ask_how' && (intent.signals.includes('explicit-read-only') || (ANALYSIS.test(t) && /\b(my|our|meri|mera|hamare|hamari|data)\b/u.test(t)))) return done('analysis', 'read')

  // 3. everything else the speech-act pass classified as not-a-command
  if (a.route === 'read') return done(ANALYSIS.test(t) ? 'analysis' : 'read', 'read')
  if (a.act === 'recommend') return done('brainstorm', 'conversation')
  if (a.act === 'ask' || a.act === 'ask_how' || a.act === 'recall') {
    if (ANALYSIS.test(t) && (a.route as string) === 'read') return done('analysis', 'read')
    return done('question', 'conversation')
  }
  if (a.act === 'command') {
    // a command the pass could not classify as a write (negated / hypothetical): conversation
    return done('question', 'conversation')
  }
  return done('conversation', 'conversation')
}

const READ_VERB = (t: string) => /\b(dikhao|dikha do|dikhaiye|batao|bata do|show|list)\b/u.test(t) || /(دکھا|دکھائ|بتاؤ|بتاو|بتائیں)/u.test(t)

/** True when the browser may keep treating the message as discussion (answered in text, never drafted or applied). */
export const isConversational = (message: string, opts: GateOptions = {}) => {
  const g = classifyTurn(message, opts)
  return g.route === 'conversation' || g.route === 'read'
}


// ---------------------------------------------------------------- conversation context

export interface ChatLine { role: 'user' | 'assistant'; text: string }

/** "user: hi" / "assistant: hello" / a bare line (the user's), without the message being classified right now */
export function parseHistory(history: string[] | undefined, current?: string): ChatLine[] {
  const lines = (history ?? []).map((l): ChatLine => {
    const m = /^(user|assistant)\s*:\s*([\s\S]*)$/i.exec(l)
    return m ? { role: m[1].toLowerCase() as ChatLine['role'], text: m[2] } : { role: 'user', text: l }
  }).filter((l) => l.text.trim())
  const last = lines[lines.length - 1]
  if (current && last && last.role === 'user' && last.text.trim() === current.trim()) lines.pop()
  return lines
}

const ASKED_BOTH = /(set (this|it) up now, or talk it through|ye abhi bana doon, ya pehle|abhi bana doon|کیا آپ چاہتے ہیں کہ میں یہ ابھی بنا دوں)/iu
const NOW = /\b(now|right now|set it up|set this up|do it|go ahead|abhi|abhi bana do|bana do|bana de|kar do|kardo|shuru karo)\b/u
const TALK = /\b(talk|talk it through|discuss|first|pehle|pehle baat|baat karein|baat karte|baad mein|later|not yet|abhi nahi|wait)\b/u

/**
 * One decision per message, with the conversation it belongs to. The message alone decides most turns; the history decides the
 * ones that mean nothing alone: the reply to Genius's own "now or talk first?", and a short or bare message sent while the
 * chat is a conversation (it stays one instead of being turned into a question or a data read).
 */
export function classifyTurn(message: string, opts: GateOptions = {}): TurnClass {
  const base = classifyBase(message, opts)
  const hist = parseHistory(opts.history, message)
  if (!hist.length) return base
  const a = analyzeSpeechAct(message)
  const t = normalizeMessage(message)
  const lastAssistant = [...hist].reverse().find((l) => l.role === 'assistant')
  const mark = (extra: Partial<TurnClass>, signal: string): TurnClass => ({ ...base, ...extra, signals: [...base.signals, signal] })

  // the answer to "set it up now, or talk it through first?"
  if (lastAssistant && hist[hist.length - 1] === lastAssistant && ASKED_BOTH.test(lastAssistant.text)) {
    const talk = TALK.test(t) && !NOW.test(t)
    if (NOW.test(t) && !talk && a.act !== 'reject') {
      if (opts.discussOnly) return mark({ kind: 'modify', mutating: false, route: 'conversation', suppressed: true }, 'context:clarify-now')
      return mark({ kind: 'modify', mutating: true, route: 'write', reply: undefined, clarify: undefined }, 'context:clarify-now')
    }
    if (talk || a.act === 'reject') return mark({ kind: 'conversation', mutating: false, route: 'conversation', reply: undefined, clarify: undefined }, 'context:clarify-talk')
  }

  // a chat that is a conversation stays one: a bare phrase is not worth a "do you want me to build it?" question, and a
  // pronoun-led statement continues what was said
  const lastUser = [...hist].reverse().find((l) => l.role === 'user')
  if (lastUser && (base.kind === 'ambiguous' || (base.route === 'read' && !base.reply && PRONOUN_ONLY.test(t) && !READISH.test(t)))) {
    const prior = classifyBase(lastUser.text, { ...opts, history: undefined })
    if (prior.route === 'conversation' && prior.kind !== 'ambiguous') return mark({ kind: prior.kind === 'brainstorm' ? 'brainstorm' : 'conversation', mutating: false, route: 'conversation', reply: undefined, clarify: undefined }, 'context:stays-conversation')
  }
  return base
}
