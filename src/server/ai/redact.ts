import { looksSecret } from '#/genius/ai/user-memory'

/**
 * Secret redaction before ANY text is stored in AI memory, the answer cache or the audit log. Reuses the client memory's
 * secret filter (`looksSecret`): a sentence it flags is replaced as a whole, because "my password is hunter2" leaks even
 * when the value itself looks harmless. Token-shaped strings (keys, JWTs, card numbers) are also removed from sentences that
 * survive, so the rest of the sentence keeps its meaning.
 */
const TOKENS: RegExp[] = [
  /\b(sk|pk|rk|whsec|ghp|gho|xox[abp])[-_][A-Za-z0-9_-]{8,}/g,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}(\.[A-Za-z0-9_-]+)?/g,
  /\b(?:\d[ -]?){13,19}\b/g,
  /[A-Za-z0-9+/_-]{32,}={0,2}/g,
]

export const REDACTED = '[redacted]'

export interface Redaction {
  text: string
  redacted: boolean
}

export function redactSecrets(input: string): Redaction {
  const src = String(input ?? '')
  if (!src) return { text: '', redacted: false }
  let redacted = false
  const parts = src.split(/(?<=[.!?\n])/)
  const out = parts.map((p) => {
    let s = p
    for (const re of TOKENS) s = s.replace(re, () => ((redacted = true), REDACTED))
    if (looksSecret(s.replaceAll(REDACTED, ''))) {
      redacted = true
      return `${REDACTED}${/\n$/.test(p) ? '\n' : ' '}`
    }
    return s
  })
  return { text: out.join('').replace(/(\[redacted\]\s*){2,}/g, `${REDACTED} `).trim(), redacted }
}

/** convenience: redacted text only */
export const redact = (s: string): string => redactSecrets(s).text
