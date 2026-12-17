/** Tolerant JSON helpers shared by every provider adapter. Server-safe (no imports). */

/** Tolerant JSON extraction: plain JSON, ```json fences, or prose around one object. Returns undefined when nothing parses. */
export function parseJsonLoose(text: string): unknown | undefined {
  const t = text.trim()
  const attempts = [t]
  const fence = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(t)
  if (fence) attempts.push(fence[1])
  const a = t.indexOf('{')
  const b = t.lastIndexOf('}')
  if (a >= 0 && b > a) attempts.push(t.slice(a, b + 1))
  for (const s of attempts) {
    try {
      return JSON.parse(s)
    } catch {
      /* try the next shape */
    }
  }
  return undefined
}

/** Keep the first complete top-level JSON object and drop anything after it (stray quotes or braces some models append). */
export function salvageJson(text: string): unknown | undefined {
  const start = text.indexOf('{')
  if (start < 0) return undefined
  let depth = 0
  let inStr = false
  let esc = false
  for (let i = start; i < text.length; i++) {
    const c = text[i]
    if (inStr) {
      if (esc) esc = false
      else if (c === '\\') esc = true
      else if (c === '"') inStr = false
      continue
    }
    if (c === '"') inStr = true
    else if (c === '{') depth++
    else if (c === '}' && --depth === 0) {
      try {
        return JSON.parse(text.slice(start, i + 1))
      } catch {
        return undefined
      }
    }
  }
  return undefined
}

export const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

export interface RepairedJson {
  value: unknown
  /** every change made, in plain words (shown to the user next to the other normalisations) */
  notes: string[]
}

/**
 * Safe repair of JSON that is nearly right. Only changes that cannot alter the meaning of what the model wrote are made:
 *   - text before the first `{` and a code fence around the object are dropped
 *   - `// line` and block comments outside strings are dropped
 *   - trailing commas before `}` / `]` are dropped
 *   - raw line breaks / tabs inside a string are escaped
 * With `closeOpen: true` an object that is cut off (unterminated string, open brackets, a dangling key or comma) is also closed.
 * That is OFF by default because everything after the cut is simply absent: `{"status":"ok","patch":{` would become an "ok" answer
 * with an empty patch. The model adapter never uses it: an answer that stopped at the output limit is continued (gemini.ts), and one
 * that is still incomplete is reported as truncated. It exists for callers that can tell the user what was lost.
 * Returns undefined when even the repaired text does not parse as an object. Pure and deterministic.
 */
export function repairJson(text: string, opts: { closeOpen?: boolean } = {}): RepairedJson | undefined {
  const start = text.indexOf('{')
  if (start < 0) return undefined
  const notes: string[] = []
  const src = text.slice(start)
  if (start > 0) notes.push('text before the JSON object was ignored')
  let out = ''
  const stack: string[] = []
  let inStr = false
  let esc = false
  let ended = -1
  for (let i = 0; i < src.length; i++) {
    const c = src[i]
    if (inStr) {
      if (esc) {
        esc = false
        out += c
      } else if (c === '\\') {
        esc = true
        out += c
      } else if (c === '"') {
        inStr = false
        out += c
      } else if (c === '\n' || c === '\r' || c === '\t') {
        out += c === '\n' ? '\\n' : c === '\r' ? '\\r' : '\\t'
        if (!notes.includes('line breaks inside a text value were escaped')) notes.push('line breaks inside a text value were escaped')
      } else out += c
      continue
    }
    if (c === '"') {
      inStr = true
      out += c
    } else if (c === '/' && src[i + 1] === '/') {
      while (i < src.length && src[i] !== '\n') i++
      if (!notes.includes('comments were removed')) notes.push('comments were removed')
    } else if (c === '/' && src[i + 1] === '*') {
      const e = src.indexOf('*/', i + 2)
      i = e < 0 ? src.length : e + 1
      if (!notes.includes('comments were removed')) notes.push('comments were removed')
    } else if (c === '{' || c === '[') {
      stack.push(c === '{' ? '}' : ']')
      out += c
    } else if (c === '}' || c === ']') {
      // drop a trailing comma that sits before the closer
      const trimmed = out.replace(/,\s*$/, '')
      if (trimmed.length !== out.length) {
        out = trimmed
        if (!notes.includes('a trailing comma was removed')) notes.push('a trailing comma was removed')
      }
      if (stack[stack.length - 1] === c) stack.pop()
      out += c
      if (stack.length === 0) {
        ended = i
        break
      }
    } else out += c
  }
  if (ended < 0) {
    if (!opts.closeOpen) return undefined
    // the text ends inside the object: close it
    if (inStr) out += '"'
    // inside an object, a last string that follows `{` or `,` is a key whose value never arrived: drop it
    if (stack[stack.length - 1] === '}') out = out.replace(/([{,])\s*"(?:[^"\\]|\\.)*"\s*:?\s*$/, '$1')
    out = out.replace(/,\s*$/, '')
    out = out.replace(/:\s*$/, ': null')
    while (stack.length) out += stack.pop()
    notes.push('the answer ended early and its open brackets were closed')
  } else if (ended < src.length - 1 && src.slice(ended + 1).trim() && !/^```\s*$/.test(src.slice(ended + 1).trim())) notes.push('text after the JSON object was ignored')
  try {
    const value = JSON.parse(out)
    return value && typeof value === 'object' ? { value, notes } : undefined
  } catch {
    return undefined
  }
}

/**
 * Appends the next segment of a continued answer to what was already received. A model asked to "continue" sometimes repeats the
 * last few characters, so the longest overlap (up to 400 chars) between the end of `prev` and the start of `next` is removed.
 */
export function joinContinuation(prev: string, next: string): string {
  let chunk = next.replace(/^\s*```(?:json)?\s*\n?/i, '')
  if (!prev) return chunk
  const max = Math.min(400, prev.length, chunk.length)
  for (let n = max; n >= 8; n--) {
    if (prev.endsWith(chunk.slice(0, n))) {
      chunk = chunk.slice(n)
      break
    }
  }
  return prev + chunk
}

/** Is this text one complete JSON object (nothing cut off)? Used to decide whether a continuation is still needed. */
export function isCompleteJsonObject(text: string): boolean {
  const t = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '')
  try {
    const v = JSON.parse(t)
    return !!v && typeof v === 'object'
  } catch {
    return false
  }
}

type J = Record<string, unknown>
const isObj = (v: unknown): v is J => !!v && typeof v === 'object' && !Array.isArray(v)

/**
 * Gemini rejects a response schema that is too large or deeply nested as a whole ("HTTP 400: Request contains an invalid
 * argument", with no hint), even when every part of it is fine on its own (checked against the live API in November 2026:
 * the full blueprint schema is refused, each top-level section alone is accepted). So the schema sent to the API keeps the
 * top-level shape and replaces any property bigger than `maxChars` by a bare `{type}`. The full contract still reaches the
 * model as the compact schema in the system prompt and is enforced locally by the validators (plus targeted repair).
 * Pure and deterministic.
 */
export function limitSchemaSize(schema: unknown, maxChars = 2500): unknown {
  if (!isObj(schema)) return schema
  const shrink = (p: unknown): unknown => {
    if (!isObj(p) || JSON.stringify(p).length <= maxChars) return p
    const alt = Array.isArray(p.anyOf) ? (p.anyOf as unknown[]) : undefined
    const nullable = !!alt?.some((x) => isObj(x) && x.type === 'null')
    const core = alt ? ((alt.find((x) => isObj(x) && x.type !== 'null') as J | undefined) ?? {}) : p
    const type = core.type === 'array' ? 'array' : 'object'
    const bare: J = type === 'array' ? { type: 'array', items: { type: 'object' } } : { type: 'object' }
    return nullable ? { anyOf: [bare, { type: 'null' }] } : bare
  }
  const walk = (n: unknown): unknown => {
    if (!isObj(n)) return n
    if (isObj(n.properties)) return { ...n, properties: Object.fromEntries(Object.entries(n.properties).map(([k, v]) => [k, walk(shrink(v))])) }
    return n
  }
  return walk(schema)
}
