import { amendmentOf, analyzeSpeechAct, bareDecision, normalizeMessage, type SpeechAnalysis } from './speechAct'

/**
 * Turn gate: the first stage of every turn, before any model call.
 * A confirmation, rejection or amendment is bound to EXACTLY ONE persisted, eligible pending action, or to none:
 *   - "yes" / "haan" / "confirm" with one eligible action        -> confirm that action
 *   - "no" / "nahi" / "cancel"                                    -> reject it
 *   - "Haan, lekin stage ka naam Won rakho" / "actually ..."      -> amend (the old approval is invalidated, a new plan is made)
 *   - several eligible actions and nothing that picks one         -> ask which one
 *   - the only matching action has expired                        -> say so; a fresh preview is needed
 *   - the conversation moved on since the proposal                -> ask again instead of executing an old action
 *   - a confirmation with nothing pending                         -> ordinary conversation, nothing executes
 * Anything else passes through to the conversation core untouched.
 */
export interface GatePending {
  id: string
  operationId: string
  summary: string
  status: string
  expiresAt: string
  createdAt: string
  /** user turns since the proposal was shown; a confirmation after the topic moved on must be explicit */
  turnsSince?: number
  /** words that let the person pick this one when several are waiting ("confirm the email") */
  keywords?: string[]
}

export type GateDecision =
  | { kind: 'pass'; analysis: SpeechAnalysis }
  | { kind: 'confirm'; action: GatePending }
  | { kind: 'reject'; action: GatePending }
  | { kind: 'amend'; action: GatePending; amendment: string }
  | { kind: 'disambiguate'; decision: 'confirm' | 'reject' | 'amend'; candidates: GatePending[]; amendment?: string }
  | { kind: 'expired'; action: GatePending }
  | { kind: 'stale'; action: GatePending; decision: 'confirm' | 'amend' }
  | { kind: 'no_pending'; decision: 'confirm' | 'reject' }

export const WAITING = 'awaiting_approval'
/** a confirmation more than this many user turns after the proposal must name the action again */
export const MAX_TURNS_SINCE = 2

const words = (s: string) => new Set(normalizeMessage(s).split(/[^\p{L}\p{N}@.]+/u).filter((w) => w.length > 2))

function pick(t: string, list: GatePending[]): GatePending[] {
  const ord = /\b(first|1st|pehla|pehli|pehle wala)\b/u.test(t) ? 0 : /\b(second|2nd|doosra|dusra|doosri|dusri)\b/u.test(t) ? 1 : /\b(third|3rd|teesra|teesri)\b/u.test(t) ? 2 : -1
  if (ord >= 0 && list[ord]) return [list[ord]]
  const w = words(t)
  const scored = list.map((a) => ({ a, s: [...new Set([...(a.keywords ?? []), ...words(`${a.summary} ${a.operationId.replace(/[._]/g, ' ')}`)])].filter((k) => w.has(k.toLowerCase())).length }))
  const best = Math.max(0, ...scored.map((x) => x.s))
  return best > 0 ? scored.filter((x) => x.s === best).map((x) => x.a) : list
}

export function gateTurn(message: string, pending: GatePending[], now: Date = new Date()): GateDecision {
  const t = normalizeMessage(message)
  const bare = bareDecision(t)
  const amendment = bare ? null : amendmentOf(t)
  // "yes, delete the email one" picks among several; "confirm" alone is bare
  const pickedDecision = !bare && !amendment ? /^(yes|haan|ji|confirm|approve|ok|go ahead|ہاں|جی)\b/u.test(t) && pending.length > 1 ? 'confirm' : /^(no|nahi|cancel|نہیں)\b/u.test(t) && pending.length > 1 ? 'reject' : null : null
  const decision: 'confirm' | 'reject' | 'amend' | null = bare ?? (amendment ? 'amend' : pickedDecision)
  if (!decision) return { kind: 'pass', analysis: analyzeSpeechAct(message) }

  const waiting = pending.filter((a) => a.status === WAITING)
  if (!waiting.length) {
    // "actually make it Won" with nothing pending is a fresh instruction, handled by the normal pipeline
    if (decision === 'amend') return { kind: 'pass', analysis: analyzeSpeechAct(message) }
    return { kind: 'no_pending', decision }
  }
  const live = waiting.filter((a) => Date.parse(a.expiresAt) > now.getTime())
  if (!live.length) {
    if (decision === 'reject') return { kind: 'reject', action: waiting[waiting.length - 1] }
    return { kind: 'expired', action: [...waiting].sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0] }
  }
  const candidates = live.length > 1 ? pick(t, live) : live
  if (candidates.length !== 1) return { kind: 'disambiguate', decision, candidates, ...(amendment ? { amendment } : {}) }
  const action = candidates[0]
  if (decision === 'reject') return { kind: 'reject', action }
  // a "yes" long after the proposal (the talk moved on) never silently confirms an old action
  if ((action.turnsSince ?? 0) > MAX_TURNS_SINCE && live.length === 1 && bare) return { kind: 'stale', action, decision }
  if (decision === 'amend') return { kind: 'amend', action, amendment: amendment ?? message }
  return { kind: 'confirm', action }
}

/** Plain words for gate outcomes that do not execute anything. */
export function gateReply(d: GateDecision): string | null {
  switch (d.kind) {
    case 'no_pending':
      return d.decision === 'confirm' ? 'There is nothing waiting for your confirmation right now, so nothing was changed. What would you like to do?' : 'Okay. Nothing is waiting, so there is nothing to cancel.'
    case 'expired':
      return `The plan “${d.action.summary}” expired before it was confirmed, so it was not applied. Ask again and I will prepare a fresh preview with the current data.`
    case 'stale':
      return `Just to be sure: do you want me to go ahead with “${d.action.summary}”? We talked about other things since I proposed it, so please confirm it by name (for example “yes, ${d.action.summary.toLowerCase().slice(0, 40)}”).`
    case 'disambiguate':
      return `More than one change is waiting. Which one do you mean?\n${d.candidates.map((c, i) => `${i + 1}. ${c.summary}`).join('\n')}\nSay “the first one”, “the second one”, or name it.`
    default:
      return null
  }
}
