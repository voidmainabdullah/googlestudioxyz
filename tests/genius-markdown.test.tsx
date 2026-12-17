import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { Markdown, parseBlocks } from '#/components/ui/ai-agent-response'

const html = (t: string) => renderToStaticMarkup(<Markdown text={t} />)

describe('markdown typography', () => {
  it('heading levels get distinct sizes and are real headings for assistive tech', () => {
    const h = html('# One\n\n## Two\n\n### Three\n\n#### Four')
    expect(h).toContain('text-[20px]'); expect(h).toContain('text-[17px]'); expect(h).toContain('text-[15px]'); expect(h).toContain('uppercase')
    expect(h).toContain('role="heading"'); expect(h).toContain('aria-level="3"')
  })
  it('nested lists nest, ordered and unordered', () => {
    const b = parseBlocks('- a\n  - a1\n  - a2\n- b\n\n1. x\n   - y')
    const ul = b[0] as { kind: string; items: string[]; subs: ({ kind: string; items: string[] } | null)[] }
    expect(ul.items).toEqual(['a', 'b']); expect(ul.subs[0]?.items).toEqual(['a1', 'a2']); expect(ul.subs[1]).toBeNull()
    expect((b[1] as { kind: string }).kind).toBe('ol')
    const h = html('- a\n  - a1')
    expect(h.match(/<ul/g)?.length).toBe(2)
  })
  it('inline formatting', () => { const h = html('**bold** *italic* `code` ~~gone~~ [link](https://example.com)'); for (const t of ['<strong', '<em', '<code', '<s ', 'href="https://example.com"']) expect(h).toContain(t) })
  it('code blocks carry the language, a copy control, and number only long listings', () => {
    const short = html('```sql\nselect 1\n```')
    expect(short).toContain('sql'); expect(short).toContain('Copy code'); expect(short).not.toContain('select-none">1<')
    const long = html('```js\n' + Array.from({ length: 12 }, (_, i) => `line${i}`).join('\n') + '\n```')
    expect(long).toContain('tabular-nums select-none')
  })
  it('tables: header scope, alignment from the separator row, scroll container', () => {
    const h = html('| Name | Amount |\n| :--- | ---: |\n| A | 10 |')
    expect(h).toContain('scope="col"'); expect(h).toContain('text-align:right'); expect(h).toContain('overflow-x-auto')
  })
  it('callouts and rules', () => { const h = html('> Heads up\n\n---\n\nafter'); expect(h).toContain('<blockquote'); expect(h).toContain('<hr') })
  it('never emits raw html from the text', () => { const h = html('<img src=x onerror=alert(1)> <script>x</script>'); expect(h).not.toContain('<img'); expect(h).not.toContain('<script') })
  it('no raw markdown leaks into the output', () => { const h = html('## Title\n\n**Bold**\n\n- item'); expect(h).not.toContain('##'); expect(h).not.toContain('**') })
})
