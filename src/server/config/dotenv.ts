/**
 * Strict dotenv parser for the owner bulk import. Accepts `KEY=value`, optional `export `, single or double quotes (double quotes
 * understand \n \r \t \" \\), and `#` comments (whole-line, or after an unquoted value when preceded by a space). Anything else is
 * reported per line, never guessed. Values are never echoed back in errors.
 */
export interface DotenvEntry {
  key: string
  value: string
  line: number
}
export interface DotenvError {
  line: number
  key?: string
  error: string
}
export interface DotenvResult {
  entries: DotenvEntry[]
  errors: DotenvError[]
}

export const MAX_DOTENV_CHARS = 32_000
export const MAX_DOTENV_ENTRIES = 60
const KEY_RE = /^[A-Z][A-Z0-9_]{0,63}$/

export function parseDotenv(text: string): DotenvResult {
  const entries: DotenvEntry[] = []
  const errors: DotenvError[] = []
  if (text.length > MAX_DOTENV_CHARS) return { entries, errors: [{ line: 0, error: `Paste at most ${MAX_DOTENV_CHARS.toLocaleString('en-US')} characters.` }] }
  const seen = new Map<string, number>()
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/)
  lines.forEach((rawLine, i) => {
    const line = i + 1
    const s = rawLine.trim()
    if (!s || s.startsWith('#')) return
    const body = s.startsWith('export ') ? s.slice(7).trimStart() : s
    const eq = body.indexOf('=')
    if (eq <= 0) return errors.push({ line, error: 'Expected KEY=value.' })
    const key = body.slice(0, eq).trim()
    if (!KEY_RE.test(key)) return errors.push({ line, error: 'Key names must be upper-case letters, digits and underscores, starting with a letter.' })
    const rest = body.slice(eq + 1).trimStart()
    const value = readValue(rest)
    if (value === null) return errors.push({ line, key, error: 'The quoted value is not closed, or text follows the closing quote.' })
    const prev = seen.get(key)
    if (prev !== undefined) return errors.push({ line, key, error: `Duplicate key (first set on line ${prev}).` })
    seen.set(key, line)
    entries.push({ key, value, line })
  })
  if (entries.length > MAX_DOTENV_ENTRIES) errors.push({ line: 0, error: `Import at most ${MAX_DOTENV_ENTRIES} keys at once.` })
  return { entries, errors }
}

function readValue(rest: string): string | null {
  if (rest.startsWith('"') || rest.startsWith("'")) {
    const q = rest[0]!
    let out = ''
    for (let i = 1; i < rest.length; i++) {
      const c = rest[i]!
      if (q === '"' && c === '\\' && i + 1 < rest.length) {
        const n = rest[++i]!
        out += n === 'n' ? '\n' : n === 'r' ? '\r' : n === 't' ? '\t' : n
        continue
      }
      if (c === q) {
        const tail = rest.slice(i + 1).trim()
        return tail === '' || tail.startsWith('#') ? out : null
      }
      out += c
    }
    return null
  }
  const hash = rest.search(/\s#/)
  return (hash >= 0 ? rest.slice(0, hash) : rest).trim()
}
