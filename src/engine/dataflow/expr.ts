/**
 * Safe typed expression language for data flows. Parsed into an AST and interpreted: no eval, no Function, no SQL.
 *
 *   {amount}                 field of the source record (by field id)
 *   {customer.email}         one hop through a link field of the source record (a list when the link is to-many)
 *   {$target.total}          field of the target record being written
 *   10%                      percent literal (0.1)
 *   + - * /   & (text join)  = != < > <= >=   && || !   IF/AND/OR/NOT/...
 *   ROLLUP("subscriptions", "subscriber", "amount", "sum" [, "status", "paid"])
 *                            aggregate records of an object whose link field points at the TARGET record
 *
 * Blank values are null. Arithmetic with null gives null, division by zero gives null, `=` is null-safe.
 */

export type ScalarType = 'number' | 'text' | 'boolean' | 'date' | 'any' | 'null'
export type ExprType = ScalarType | `${Exclude<ScalarType, 'null'>}[]`

export type Node =
  | { k: 'num'; v: number }
  | { k: 'str'; v: string }
  | { k: 'bool'; v: boolean }
  | { k: 'null' }
  | { k: 'ref'; scope: 'source' | 'target'; path: string[] }
  | { k: 'un'; op: '-' | '!'; a: Node }
  | { k: 'bin'; op: string; a: Node; b: Node }
  | { k: 'call'; fn: string; args: Node[] }

export class ExprError extends Error {
  constructor(public code: 'syntax' | 'type' | 'unknown_field' | 'unknown_function' | 'limit' | 'runtime', message: string) {
    super(message)
  }
}

const MAX_LEN = 4000
const MAX_NODES = 500
const MAX_DEPTH = 40

// ---------------------------------------------------------------- tokenizer
type Tok = { t: 'num' | 'str' | 'ref' | 'id' | 'op' | 'eof'; v: string; pos: number; pct?: boolean }

function tokenize(src: string): Tok[] {
  if (src.length > MAX_LEN) throw new ExprError('limit', `Expression is longer than ${MAX_LEN} characters`)
  const out: Tok[] = []
  let i = 0
  while (i < src.length) {
    const c = src[i]
    if (/\s/.test(c)) { i++; continue }
    if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(src[i + 1] ?? ''))) {
      const m = /^(\d+(\.\d+)?|\.\d+)([eE][+-]?\d+)?/.exec(src.slice(i))!
      i += m[0].length
      const pct = src[i] === '%'
      if (pct) i++
      out.push({ t: 'num', v: m[0], pos: i, pct })
      continue
    }
    if (c === '"' || c === "'") {
      let j = i + 1
      let s = ''
      while (j < src.length && src[j] !== c) {
        if (src[j] === '\\' && j + 1 < src.length) { s += src[j + 1]; j += 2; continue }
        s += src[j++]
      }
      if (j >= src.length) throw new ExprError('syntax', `Unterminated text starting at ${i + 1}`)
      out.push({ t: 'str', v: s, pos: i })
      i = j + 1
      continue
    }
    if (c === '{') {
      const j = src.indexOf('}', i)
      if (j < 0) throw new ExprError('syntax', `Missing } for the field reference at ${i + 1}`)
      const ref = src.slice(i + 1, j).trim()
      if (!/^(\$(source|target)\.)?[A-Za-z0-9_:-]{1,120}(\.[A-Za-z0-9_:-]{1,120})?$/.test(ref)) throw new ExprError('syntax', `Invalid field reference {${ref}}`)
      out.push({ t: 'ref', v: ref, pos: i })
      i = j + 1
      continue
    }
    if (/[A-Za-z_]/.test(c)) {
      const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(src.slice(i))!
      out.push({ t: 'id', v: m[0], pos: i })
      i += m[0].length
      continue
    }
    const two = src.slice(i, i + 2)
    if (['<=', '>=', '!=', '==', '<>', '&&', '||'].includes(two)) { out.push({ t: 'op', v: two, pos: i }); i += 2; continue }
    if ('+-*/&=<>!(),'.includes(c)) { out.push({ t: 'op', v: c, pos: i }); i++; continue }
    throw new ExprError('syntax', `Unexpected character "${c}" at ${i + 1}`)
  }
  out.push({ t: 'eof', v: '', pos: src.length })
  return out
}

// ---------------------------------------------------------------- parser (precedence climbing)
const PREC: Record<string, number> = { '||': 1, '&&': 2, '=': 3, '==': 3, '!=': 3, '<>': 3, '<': 4, '>': 4, '<=': 4, '>=': 4, '&': 5, '+': 6, '-': 6, '*': 7, '/': 7 }

export function parse(src: string): Node {
  const toks = tokenize(src)
  let p = 0
  let nodes = 0
  const peek = () => toks[p]
  const take = () => toks[p++]
  const node = <N extends Node>(n: N, depth: number): N => {
    if (++nodes > MAX_NODES) throw new ExprError('limit', `Expression has more than ${MAX_NODES} parts`)
    if (depth > MAX_DEPTH) throw new ExprError('limit', 'Expression is nested too deeply')
    return n
  }
  const expect = (v: string) => {
    const t = take()
    if (t.v !== v || t.t === 'str') throw new ExprError('syntax', `Expected "${v}" at ${t.pos + 1}`)
  }
  const primary = (d: number): Node => {
    const t = take()
    if (t.t === 'num') return node({ k: 'num', v: Number(t.v) / (t.pct ? 100 : 1) }, d)
    if (t.t === 'str') return node({ k: 'str', v: t.v }, d)
    if (t.t === 'ref') {
      const target = t.v.startsWith('$target.')
      const body = t.v.replace(/^\$(source|target)\./, '')
      return node({ k: 'ref', scope: target ? 'target' : 'source', path: body.split('.') }, d)
    }
    if (t.t === 'id') {
      const up = t.v.toUpperCase()
      if (up === 'TRUE' || up === 'FALSE') return node({ k: 'bool', v: up === 'TRUE' }, d)
      if (up === 'NULL') return node({ k: 'null' }, d)
      if (peek().v !== '(') throw new ExprError('syntax', `Unknown name "${t.v}" (field references are written {field_id})`)
      take()
      const args: Node[] = []
      if (peek().v !== ')') {
        for (;;) {
          args.push(expr(0, d + 1))
          if (peek().v === ',') { take(); continue }
          break
        }
      }
      expect(')')
      return node({ k: 'call', fn: up, args }, d)
    }
    if (t.v === '(') {
      const e = expr(0, d + 1)
      expect(')')
      return e
    }
    if (t.v === '-' || t.v === '!') return node({ k: 'un', op: t.v, a: primary(d + 1) }, d)
    throw new ExprError('syntax', t.t === 'eof' ? 'Expression ended too early' : `Unexpected "${t.v}" at ${t.pos + 1}`)
  }
  const expr = (min: number, d: number): Node => {
    let left = primary(d)
    for (;;) {
      const t = peek()
      const pr = t.t === 'op' ? PREC[t.v] : undefined
      if (pr === undefined || pr < min) break
      take()
      const right = expr(pr + 1, d + 1)
      left = node({ k: 'bin', op: t.v === '==' ? '=' : t.v === '<>' ? '!=' : t.v, a: left, b: right }, d)
    }
    return left
  }
  const out = expr(0, 0)
  if (peek().t !== 'eof') throw new ExprError('syntax', `Unexpected "${peek().v}" at ${peek().pos + 1}`)
  return out
}

// ---------------------------------------------------------------- references (dependency tracking)
export interface RollupRef {
  objectId: string
  linkFieldId: string
  fieldId: string
  agg: 'sum' | 'count' | 'min' | 'max' | 'avg'
  filter?: { fieldId: string; value: string | number | boolean }
}

export interface ExprRefs {
  source: string[]
  /** [link field, field on the linked object] */
  sourceLinks: [string, string][]
  target: string[]
  rollups: RollupRef[]
}

const AGGS = ['sum', 'count', 'min', 'max', 'avg'] as const
export const rollupKey = (r: RollupRef) => `${r.objectId}|${r.linkFieldId}|${r.fieldId}|${r.agg}|${r.filter ? `${r.filter.fieldId}=${String(r.filter.value)}` : ''}`

function rollupOf(n: Extract<Node, { k: 'call' }>): RollupRef {
  const lit = (i: number) => {
    const a = n.args[i]
    if (!a || (a.k !== 'str' && a.k !== 'num' && a.k !== 'bool')) throw new ExprError('type', `ROLLUP argument ${i + 1} must be a literal`)
    return a.v
  }
  if (n.args.length !== 4 && n.args.length !== 6) throw new ExprError('type', 'ROLLUP takes (object, link field, field, "sum|count|min|max|avg" [, filter field, filter value])')
  const agg = String(lit(3)).toLowerCase()
  if (!(AGGS as readonly string[]).includes(agg)) throw new ExprError('type', `ROLLUP aggregation must be one of ${AGGS.join(', ')}`)
  return {
    objectId: String(lit(0)), linkFieldId: String(lit(1)), fieldId: String(lit(2)), agg: agg as RollupRef['agg'],
    ...(n.args.length === 6 ? { filter: { fieldId: String(lit(4)), value: lit(5) } } : {}),
  }
}

export function refsOf(n: Node, out: ExprRefs = { source: [], sourceLinks: [], target: [], rollups: [] }): ExprRefs {
  switch (n.k) {
    case 'ref':
      if (n.scope === 'target') { if (!out.target.includes(n.path[0])) out.target.push(n.path[0]) }
      else if (n.path.length === 1) { if (!out.source.includes(n.path[0])) out.source.push(n.path[0]) }
      else {
        if (!out.source.includes(n.path[0])) out.source.push(n.path[0])
        if (!out.sourceLinks.some(([a, b]) => a === n.path[0] && b === n.path[1])) out.sourceLinks.push([n.path[0], n.path[1]])
      }
      break
    case 'un': refsOf(n.a, out); break
    case 'bin': refsOf(n.a, out); refsOf(n.b, out); break
    case 'call':
      if (n.fn === 'ROLLUP') {
        const r = rollupOf(n)
        if (!out.rollups.some((x) => rollupKey(x) === rollupKey(r))) out.rollups.push(r)
      } else n.args.forEach((a) => refsOf(a, out))
      break
  }
  return out
}

// ---------------------------------------------------------------- static types
export interface TypeScope {
  /** type of a field on the source object (one-element path) or through a link (two-element path); undefined = unknown field */
  source: (path: string[]) => ExprType | undefined
  target: (fieldId: string) => ExprType | undefined
  rollup: (r: RollupRef) => ExprType | undefined
}

const isList = (t: ExprType) => t.endsWith('[]')
const elem = (t: ExprType): ScalarType => (isList(t) ? (t.slice(0, -2) as ScalarType) : (t as ScalarType))
const fits = (t: ExprType, want: ScalarType) => t === want || t === 'any' || t === 'null' || (want === 'text' && t === 'date')

const FN_SPECS: Record<string, { min: number; max: number }> = {
  IF: { min: 3, max: 3 }, AND: { min: 1, max: 20 }, OR: { min: 1, max: 20 }, NOT: { min: 1, max: 1 }, ISBLANK: { min: 1, max: 1 }, COALESCE: { min: 1, max: 20 },
  CONCAT: { min: 1, max: 20 }, UPPER: { min: 1, max: 1 }, LOWER: { min: 1, max: 1 }, TRIM: { min: 1, max: 1 }, LEN: { min: 1, max: 1 }, CONTAINS: { min: 2, max: 2 },
  TEXT: { min: 1, max: 1 }, LEFT: { min: 2, max: 2 }, RIGHT: { min: 2, max: 2 }, NUMBER: { min: 1, max: 1 }, ROUND: { min: 1, max: 2 }, ABS: { min: 1, max: 1 },
  MOD: { min: 2, max: 2 }, PERCENT: { min: 2, max: 2 }, MIN: { min: 1, max: 20 }, MAX: { min: 1, max: 20 }, SUM: { min: 1, max: 20 }, AVG: { min: 1, max: 20 },
  COUNT: { min: 1, max: 20 }, TODAY: { min: 0, max: 0 }, DATE_ADD: { min: 3, max: 3 }, DATE_DIFF: { min: 3, max: 3 }, YEAR: { min: 1, max: 1 }, MONTH: { min: 1, max: 1 },
  BOOL: { min: 1, max: 1 }, ROLLUP: { min: 4, max: 6 },
}
export const EXPR_FUNCTIONS = Object.keys(FN_SPECS)

export function typeOf(n: Node, scope: TypeScope): ExprType {
  const need = (t: ExprType, want: ScalarType, what: string) => {
    if (!fits(t, want)) throw new ExprError('type', `${what} needs ${want}, got ${t}`)
  }
  switch (n.k) {
    case 'num': return 'number'
    case 'str': return 'text'
    case 'bool': return 'boolean'
    case 'null': return 'null'
    case 'ref': {
      const t = n.scope === 'target' ? scope.target(n.path[0]) : scope.source(n.path)
      if (!t) throw new ExprError('unknown_field', `Unknown field {${n.scope === 'target' ? '$target.' : ''}${n.path.join('.')}}`)
      return t
    }
    case 'un': {
      const t = typeOf(n.a, scope)
      if (n.op === '-') { need(t, 'number', 'Negation'); return 'number' }
      need(t, 'boolean', '!'); return 'boolean'
    }
    case 'bin': {
      const a = typeOf(n.a, scope), b = typeOf(n.b, scope)
      if (['+', '-', '*', '/'].includes(n.op)) { need(a, 'number', `"${n.op}"`); need(b, 'number', `"${n.op}"`); return 'number' }
      if (n.op === '&') return 'text'
      if (n.op === '&&' || n.op === '||') { need(a, 'boolean', `"${n.op}"`); need(b, 'boolean', `"${n.op}"`); return 'boolean' }
      const ea = elem(a), eb = elem(b)
      if (isList(a) || isList(b)) throw new ExprError('type', `Cannot compare a list with "${n.op}" (use COUNT, SUM, MIN or MAX first)`)
      const ok = ea === eb || ea === 'any' || eb === 'any' || ea === 'null' || eb === 'null' || ([ea, eb].includes('date') && [ea, eb].includes('text'))
      if (!ok) throw new ExprError('type', `Cannot compare ${a} with ${b}`)
      return 'boolean'
    }
    case 'call': {
      const spec = FN_SPECS[n.fn]
      if (!spec) throw new ExprError('unknown_function', `Unknown function ${n.fn}. Available: ${EXPR_FUNCTIONS.join(', ')}`)
      if (n.args.length < spec.min || n.args.length > spec.max) throw new ExprError('type', `${n.fn} takes ${spec.min === spec.max ? spec.min : `${spec.min} to ${spec.max}`} arguments`)
      if (n.fn === 'ROLLUP') {
        const r = rollupOf(n)
        const t = scope.rollup(r)
        if (!t) throw new ExprError('unknown_field', `ROLLUP refers to an unknown object or field (${r.objectId}.${r.linkFieldId} / ${r.fieldId})`)
        if (r.agg !== 'count' && r.agg !== 'min' && r.agg !== 'max' && elem(t) !== 'number' && elem(t) !== 'any') throw new ExprError('type', `ROLLUP ${r.agg} needs a number field`)
        return r.agg === 'count' || r.agg === 'sum' || r.agg === 'avg' ? 'number' : (elem(t) as ExprType)
      }
      const ts = n.args.map((a) => typeOf(a, scope))
      switch (n.fn) {
        case 'IF': {
          need(ts[0], 'boolean', 'IF condition')
          const [x, y] = [ts[1], ts[2]]
          if (x === y || y === 'null' || y === 'any') return x
          if (x === 'null' || x === 'any') return y
          if ((x === 'date' && y === 'text') || (x === 'text' && y === 'date')) return 'text'
          throw new ExprError('type', `IF branches must have the same type (got ${x} and ${y})`)
        }
        case 'AND': case 'OR': ts.forEach((t) => need(t, 'boolean', n.fn)); return 'boolean'
        case 'NOT': need(ts[0], 'boolean', 'NOT'); return 'boolean'
        case 'ISBLANK': case 'CONTAINS': return 'boolean'
        case 'BOOL': return 'boolean'
        case 'COALESCE': return ts.find((t) => t !== 'null') ?? 'null'
        case 'CONCAT': case 'UPPER': case 'LOWER': case 'TRIM': case 'TEXT': return 'text'
        case 'LEFT': case 'RIGHT': need(ts[1], 'number', n.fn); return 'text'
        case 'LEN': case 'NUMBER': case 'YEAR': case 'MONTH': return 'number'
        case 'ROUND': case 'ABS': ts.forEach((t) => need(t, 'number', n.fn)); return 'number'
        case 'MOD': case 'PERCENT': ts.forEach((t) => need(t, 'number', n.fn)); return 'number'
        case 'SUM': case 'AVG': ts.forEach((t) => need(elem(t), 'number', n.fn)); return 'number'
        case 'COUNT': return 'number'
        case 'MIN': case 'MAX': {
          const es = ts.map(elem).filter((t) => t !== 'null' && t !== 'any')
          const first: ExprType = es[0] ?? 'any'
          if (es.length && first !== 'number' && first !== 'date') throw new ExprError('type', `${n.fn} needs numbers or dates`)
          if (es.some((t) => t !== first)) throw new ExprError('type', `${n.fn} arguments must all be the same type`)
          return first
        }
        case 'TODAY': return 'date'
        case 'DATE_ADD': need(ts[0], 'date', 'DATE_ADD'); need(ts[1], 'number', 'DATE_ADD'); need(ts[2], 'text', 'DATE_ADD'); return 'date'
        case 'DATE_DIFF': need(ts[0], 'date', 'DATE_DIFF'); need(ts[1], 'date', 'DATE_DIFF'); need(ts[2], 'text', 'DATE_DIFF'); return 'number'
      }
      return 'any'
    }
  }
}

// ---------------------------------------------------------------- evaluation
export interface EvalEnv {
  source: (path: string[]) => unknown
  target: (fieldId: string) => unknown
  rollup: (r: RollupRef) => unknown[]
  /** for TODAY(): injected so runs are deterministic and testable */
  now: Date
}

const blank = (v: unknown) => v === null || v === undefined || v === '' || (Array.isArray(v) && v.length === 0)
const num = (v: unknown, what: string): number | null => {
  if (blank(v)) return null
  if (typeof v === 'number') return Number.isFinite(v) ? v : null
  if (typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v.trim())) return Number(v)
  throw new ExprError('runtime', `${what}: "${String(v)}" is not a number`)
}
const text = (v: unknown): string => (blank(v) ? '' : Array.isArray(v) ? v.map(text).join(', ') : typeof v === 'boolean' ? (v ? 'true' : 'false') : String(v))
const bool = (v: unknown, what: string): boolean => {
  if (typeof v === 'boolean') return v
  if (blank(v)) return false
  throw new ExprError('runtime', `${what}: expected true/false, got "${String(v)}"`)
}
const DAY = 86_400_000
const toDate = (v: unknown, what: string): Date | null => {
  if (blank(v)) return null
  if (v instanceof Date) return v
  if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v)) {
    const d = new Date(v.length === 10 ? `${v}T00:00:00Z` : v)
    if (!Number.isNaN(d.getTime())) return d
  }
  throw new ExprError('runtime', `${what}: "${String(v)}" is not a date`)
}
const isoDay = (d: Date) => d.toISOString().slice(0, 10)
const flat = (vs: unknown[]) => vs.flatMap((v) => (Array.isArray(v) ? v : [v]))
const cmpKey = (v: unknown) => (v instanceof Date ? v.getTime() : typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v) ? new Date(v.length === 10 ? `${v}T00:00:00Z` : v).getTime() : v)

function equal(a: unknown, b: unknown): boolean {
  if (blank(a) && blank(b)) return true
  if (blank(a) || blank(b)) return false
  if (typeof a === 'number' || typeof b === 'number') {
    const x = typeof a === 'number' ? a : Number(a), y = typeof b === 'number' ? b : Number(b)
    return Number.isFinite(x) && Number.isFinite(y) && x === y
  }
  if (typeof a === 'string' && typeof b === 'string') return a === b
  return text(a) === text(b)
}

function aggregate(agg: string, values: unknown[]): unknown {
  const vs = values.filter((v) => !blank(v))
  if (agg === 'count') return vs.length
  if (agg === 'min' || agg === 'max') {
    if (!vs.length) return null
    return vs.reduce((best, v) => ((agg === 'min' ? (cmpKey(v) as number) < (cmpKey(best) as number) : (cmpKey(v) as number) > (cmpKey(best) as number)) ? v : best))
  }
  const ns = vs.map((v) => num(v, agg.toUpperCase())!).filter((n) => n !== null)
  if (agg === 'sum') return round(ns.reduce((s, n) => s + n, 0))
  return ns.length ? round(ns.reduce((s, n) => s + n, 0) / ns.length) : null
}
/** removes binary floating point noise (0.1 + 0.2 = 0.3) without hiding real precision */
const round = (n: number) => Math.round(n * 1e10) / 1e10

export function evaluate(n: Node, env: EvalEnv): unknown {
  const ev = (x: Node) => evaluate(x, env)
  switch (n.k) {
    case 'num': return n.v
    case 'str': return n.v
    case 'bool': return n.v
    case 'null': return null
    case 'ref': { const v = n.scope === 'target' ? env.target(n.path[0]) : env.source(n.path); return v === undefined || v === '' ? null : v }
    case 'un': {
      const v = ev(n.a)
      if (n.op === '-') { const x = num(v, 'Negation'); return x === null ? null : -x }
      return !bool(v, '!')
    }
    case 'bin': {
      if (n.op === '&&') return bool(ev(n.a), '&&') && bool(ev(n.b), '&&')
      if (n.op === '||') return bool(ev(n.a), '||') || bool(ev(n.b), '||')
      const a = ev(n.a), b = ev(n.b)
      switch (n.op) {
        case '+': case '-': case '*': case '/': {
          const x = num(a, n.op), y = num(b, n.op)
          if (x === null || y === null) return null
          if (n.op === '/') return y === 0 ? null : round(x / y)
          return round(n.op === '+' ? x + y : n.op === '-' ? x - y : x * y)
        }
        case '&': return text(a) + text(b)
        case '=': return equal(a, b)
        case '!=': return !equal(a, b)
        default: {
          if (blank(a) || blank(b)) return false
          const x = cmpKey(a), y = cmpKey(b)
          const [p, q] = typeof x === 'number' || typeof y === 'number' ? [Number(x), Number(y)] : [String(x), String(y)]
          return n.op === '<' ? p < q : n.op === '>' ? p > q : n.op === '<=' ? p <= q : p >= q
        }
      }
    }
    case 'call': {
      if (n.fn === 'IF') return bool(ev(n.args[0]), 'IF') ? ev(n.args[1]) : ev(n.args[2])
      if (n.fn === 'AND') return n.args.every((a) => bool(ev(a), 'AND'))
      if (n.fn === 'OR') return n.args.some((a) => bool(ev(a), 'OR'))
      if (n.fn === 'COALESCE') { for (const a of n.args) { const v = ev(a); if (!blank(v)) return v } return null }
      if (n.fn === 'ROLLUP') { const r = rollupOf(n); return aggregate(r.agg, env.rollup(r)) }
      if (n.fn === 'TODAY') return isoDay(env.now)
      const v = n.args.map(ev)
      switch (n.fn) {
        case 'NOT': return !bool(v[0], 'NOT')
        case 'ISBLANK': return blank(v[0])
        case 'BOOL': return typeof v[0] === 'boolean' ? v[0] : typeof v[0] === 'string' ? /^(true|yes|y|1)$/i.test(v[0].trim()) : typeof v[0] === 'number' ? v[0] !== 0 : false
        case 'CONCAT': return v.map(text).join('')
        case 'UPPER': return text(v[0]).toUpperCase()
        case 'LOWER': return text(v[0]).toLowerCase()
        case 'TRIM': return text(v[0]).trim()
        case 'LEN': return Array.isArray(v[0]) ? v[0].length : text(v[0]).length
        case 'CONTAINS': return Array.isArray(v[0]) ? v[0].some((x) => equal(x, v[1])) : text(v[0]).toLowerCase().includes(text(v[1]).toLowerCase())
        case 'TEXT': return text(v[0])
        case 'LEFT': return text(v[0]).slice(0, Math.max(0, num(v[1], 'LEFT') ?? 0))
        case 'RIGHT': { const k = Math.max(0, num(v[1], 'RIGHT') ?? 0); return k ? text(v[0]).slice(-k) : '' }
        case 'NUMBER': { if (blank(v[0])) return null; const x = Number(text(v[0]).replace(/[, ]/g, '')); if (!Number.isFinite(x)) throw new ExprError('runtime', `NUMBER: "${text(v[0])}" is not a number`); return x }
        case 'ROUND': { const x = num(v[0], 'ROUND'); if (x === null) return null; const d = Math.min(10, Math.max(0, num(v[1], 'ROUND') ?? 0)); const f = 10 ** d; return Math.round((x + Number.EPSILON) * f) / f }
        case 'ABS': { const x = num(v[0], 'ABS'); return x === null ? null : Math.abs(x) }
        case 'MOD': { const x = num(v[0], 'MOD'), y = num(v[1], 'MOD'); return x === null || y === null || y === 0 ? null : x % y }
        case 'PERCENT': { const x = num(v[0], 'PERCENT'), y = num(v[1], 'PERCENT'); return x === null || y === null || y === 0 ? null : round((x / y) * 100) }
        case 'SUM': return aggregate('sum', flat(v))
        case 'AVG': return aggregate('avg', flat(v))
        case 'COUNT': return aggregate('count', flat(v))
        case 'MIN': return aggregate('min', flat(v))
        case 'MAX': return aggregate('max', flat(v))
        case 'YEAR': { const d = toDate(v[0], 'YEAR'); return d ? d.getUTCFullYear() : null }
        case 'MONTH': { const d = toDate(v[0], 'MONTH'); return d ? d.getUTCMonth() + 1 : null }
        case 'DATE_ADD': {
          const d = toDate(v[0], 'DATE_ADD'), k = num(v[1], 'DATE_ADD'), unit = text(v[2]).toLowerCase()
          if (!d || k === null) return null
          const r = new Date(d)
          if (unit.startsWith('day')) r.setUTCDate(r.getUTCDate() + k)
          else if (unit.startsWith('week')) r.setUTCDate(r.getUTCDate() + 7 * k)
          else if (unit.startsWith('month')) r.setUTCMonth(r.getUTCMonth() + k)
          else if (unit.startsWith('year')) r.setUTCFullYear(r.getUTCFullYear() + k)
          else throw new ExprError('runtime', `DATE_ADD unit must be days, weeks, months or years`)
          return isoDay(r)
        }
        case 'DATE_DIFF': {
          const a = toDate(v[0], 'DATE_DIFF'), b = toDate(v[1], 'DATE_DIFF'), unit = text(v[2]).toLowerCase()
          if (!a || !b) return null
          const days = Math.round((a.getTime() - b.getTime()) / DAY)
          if (unit.startsWith('day')) return days
          if (unit.startsWith('week')) return Math.trunc(days / 7)
          if (unit.startsWith('month')) return (a.getUTCFullYear() - b.getUTCFullYear()) * 12 + (a.getUTCMonth() - b.getUTCMonth())
          if (unit.startsWith('year')) return a.getUTCFullYear() - b.getUTCFullYear()
          throw new ExprError('runtime', `DATE_DIFF unit must be days, weeks, months or years`)
        }
      }
      throw new ExprError('unknown_function', `Unknown function ${n.fn}`)
    }
  }
}

/** parse + type-check in one step; returns the AST, its static type and what it reads */
export function compile(src: string, scope: TypeScope): { ast: Node; type: ExprType; refs: ExprRefs } {
  const ast = parse(src)
  return { ast, type: typeOf(ast, scope), refs: refsOf(ast) }
}
