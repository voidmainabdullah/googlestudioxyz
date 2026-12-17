/**
 * A small, dependency-free XML reader that runs anywhere (the Worker has no DOMParser). It handles what office documents and
 * data exports use: elements, attributes, text, CDATA, comments, processing instructions and a DOCTYPE (which is skipped:
 * entities are never expanded from it, so a "billion laughs" file cannot blow up).
 */
export interface XNode {
  tag: string
  attrs: Record<string, string>
  children: XNode[]
  /** the element's own text, in order, with child elements removed */
  text: string
}

export class XmlError extends Error {}

const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }

export function decodeEntities(s: string): string {
  if (!s.includes('&')) return s
  return s.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (m, g: string) => {
    if (g[0] === '#') {
      const code = g[1] === 'x' || g[1] === 'X' ? parseInt(g.slice(2), 16) : parseInt(g.slice(1), 10)
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : m
    }
    return NAMED[g] ?? m
  })
}

const TOKEN = /<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|<\?[\s\S]*?\?>|<!DOCTYPE(?:[^>[]|\[[\s\S]*?\])*>|<\/([^\s>]+)\s*>|<([^\s/>!?][^\s/>]*)((?:\s+[^\s=/>]+(?:\s*=\s*(?:"[^"]*"|'[^']*'))?)*)\s*(\/?)>|([^<]+)/y
const ATTR = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'))?/g

export function parseXml(src: string, maxNodes = 400_000): XNode {
  const root: XNode = { tag: '#root', attrs: {}, children: [], text: '' }
  const stack: XNode[] = [root]
  let count = 0
  TOKEN.lastIndex = 0
  const s = src.charCodeAt(0) === 0xfeff ? src.slice(1) : src
  let pos = 0
  while (pos < s.length) {
    TOKEN.lastIndex = pos
    const m = TOKEN.exec(s)
    if (!m) throw new XmlError(`Not well-formed XML near character ${pos}.`)
    pos = TOKEN.lastIndex
    const top = stack[stack.length - 1]
    if (m[1] !== undefined) top.text += m[1]
    else if (m[2] !== undefined) {
      if (stack.length < 2 || top.tag !== m[2]) throw new XmlError(`Closing tag </${m[2]}> does not match <${top.tag}>.`)
      stack.pop()
    } else if (m[3] !== undefined) {
      if (++count > maxNodes) throw new XmlError('This XML has too many elements to read.')
      const node: XNode = { tag: m[3], attrs: {}, children: [], text: '' }
      if (m[4]) {
        ATTR.lastIndex = 0
        let a: RegExpExecArray | null
        while ((a = ATTR.exec(m[4]))) node.attrs[a[1]] = decodeEntities(a[2] ?? a[3] ?? '')
      }
      top.children.push(node)
      if (m[5] !== '/') stack.push(node)
    } else if (m[6] !== undefined) top.text += decodeEntities(m[6])
    // comments, processing instructions and the DOCTYPE fall through
  }
  if (stack.length > 1) throw new XmlError(`The XML ends before <${stack[stack.length - 1].tag}> is closed.`)
  const first = root.children[0]
  if (!first) throw new XmlError('The XML has no root element.')
  return first
}

/** The tag without its namespace prefix (`w:p` -> `p`). */
export const local = (tag: string) => tag.slice(tag.indexOf(':') + 1)

/** Every descendant, document order. */
export function* walk(n: XNode): Generator<XNode> {
  for (const c of n.children) {
    yield c
    yield* walk(c)
  }
}

export const attr = (n: XNode, name: string): string | undefined => {
  if (n.attrs[name] !== undefined) return n.attrs[name]
  for (const k of Object.keys(n.attrs)) if (local(k) === name) return n.attrs[k]
  return undefined
}
