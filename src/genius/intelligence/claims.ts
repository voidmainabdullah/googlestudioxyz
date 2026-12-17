/**
 * Two guards for the same failure: a long request that DESCRIBES a CRM to build is answered as a chat (nothing is created), and the
 * chat reply then says everything is ready. (1) `looksLikeBuildBrief` makes such a brief a build request instead of a discussion.
 * (2) `claimsCompletion` / `withNoChangeNote` make sure that a text-only answer can never leave the impression that something was
 * created: if it says so, it is followed by a plain note that nothing was changed.
 */
const BUILD_CUE = /\b(create|build|make|set ?up|generate|design|banao|bana do|bana dein|banana hai|chahiye|i want|i need|we need|should have|must have|include|add)\b|مجھے|چاہیے|بنائ/iu
const ARTIFACTS = /\b(modules?|fields?|dashboards?|pipelines?|workflows?|automations?|forms?|views?|crm|database|tables?|reports?|widgets?|stages?|roles?|permissions?)\b/giu
const QUESTION_LED = /^\s*(what|why|how|when|where|who|which|can you explain|could you explain|explain|is it|are there|do you|does|kya|kaise|kyun|kab|kaun)\b/iu
const NEGATED = /\b(don'?t|do not|never|without|mat |nahi|na kar)\b.{0,40}\b(create|build|change|modify|add)\b/iu

export function looksLikeBuildBrief(message: string): boolean {
  const m = message.trim()
  const lines = m.split(/\n+/).filter((l) => l.trim()).length
  if (m.length < 300 && lines < 5) return false
  if (QUESTION_LED.test(m) || NEGATED.test(m) || /\?\s*$/.test(m)) return false
  const nouns = new Set((m.match(ARTIFACTS) ?? []).map((x) => x.toLowerCase().replace(/s$/, '')))
  return nouns.size >= 3 && BUILD_CUE.test(m)
}

/**
 * Is this a request to build a CRM (even a short one)? Used to keep it away from the one-off shortcuts (send an email, add a record,
 * data for /Module) that match a few of its words: "Create a CRM with Leads and Deals and a workflow to send email to new leads".
 */
export function asksForNewCrm(message: string): boolean {
  const m = message.trim()
  if (looksLikeBuildBrief(m)) return true
  if (QUESTION_LED.test(m) || NEGATED.test(m) || /\?\s*$/.test(m)) return false
  if (/\bcrm\b/i.test(m) && BUILD_CUE.test(m)) return true
  const nouns = new Set((m.match(ARTIFACTS) ?? []).map((x) => x.toLowerCase().replace(/s$/, '')))
  return m.length >= 100 && nouns.size >= 3 && BUILD_CUE.test(m)
}

const CLAIM = /\b(i(?:'ve| have)? (?:now )?(?:created|built|set up|added|made|configured)|(?:has|have) been (?:created|built|set up|added|configured)|(?:is|are) (?:now )?(?:ready|live|built|created|set up)|all (?:done|set|ready)|everything (?:is )?(?:built|ready|done|created|set up)|successfully (?:created|built|added)|(?:bana|add|create|setup|set up)(?: kar)? (?:diya|dia|di|diye|liye|kar diya|kar di)(?: hain| hai)?|bana (?:diye|diya|di)\b|ban gaya|ban gya|ban gayi|ban gaye|sab (?:kuch )?(?:ban|bana|ho gaya|ready)|ready hai|tayar hai)\b|بنا دیا|بن گیا|تیار ہے/iu

export const claimsCompletion = (text: string) => CLAIM.test(text)

export const NO_CHANGE_NOTE = 'Note: nothing was created or changed. This was answered as a conversation, so no modules, fields or preview were made. To build it, send it as an instruction (for example “build this CRM”) and I will show the design for your approval.'

/** the answer, with the note added when it claims something was done although this turn made no change */
export function withNoChangeNote(text: string, changed: boolean): string {
  if (changed || !claimsCompletion(text) || text.includes(NO_CHANGE_NOTE)) return text
  return `${text.trimEnd()}\n\n${NO_CHANGE_NOTE}`
}
