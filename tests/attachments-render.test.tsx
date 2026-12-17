import { renderToString } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { AttachmentChips, DropOverlay } from '#/components/files/Attachments'
import type { Attached } from '#/files/attachStore'

const att = (over: Partial<Attached>): Attached => ({ id: 'a', name: 'customers.xlsx', kind: 'xlsx', size: 20480, status: 'ready', warnings: [], ...over })

describe('attachment chips', () => {
  it('renders nothing without files', () => {
    expect(renderToString(<AttachmentChips scope="geni" items={[]} />)).toBe('')
  })
  it('shows progress while reading, the reason on error, and a summary when ready', () => {
    const html = renderToString(
      <AttachmentChips
        scope="geni"
        items={[
          att({ id: '1', status: 'reading', phase: 'Reading the file…' }),
          att({ id: '2', name: 'bad.docx', kind: 'docx', status: 'error', error: 'This file is not a valid DOCX.' }),
          att({ id: '3', name: 'ok.xlsx', extraction: { kind: 'xlsx', name: 'ok.xlsx', size: 1, mime: '', text: '', profile: '', truncated: false, warnings: [], vision: false, tables: [{ name: 'S', headers: ['A'], rows: [['1']], totalRows: 1200, truncated: false }] } as never, warnings: ['Sheet “S” has 1200 rows; the first 5000 were read.'] }),
        ]}
      />,
    )
    expect(html).toContain('Reading the file…')
    expect(html).toContain('data-status="reading"')
    expect(html).toContain('This file is not a valid DOCX.')
    expect(html).toContain('role="alert"')
    expect(html).toContain('1,200 rows in 1 table')
    expect(html).toContain('Import')
    expect(html).toContain('aria-label="Remove ok.xlsx"')
  })
  it('only offers Import for files that have a table', () => {
    const html = renderToString(<AttachmentChips scope="geni" items={[att({ name: 'a.pdf', kind: 'pdf', data: 'QUJD' })]} />)
    expect(html).not.toContain('Load this table')
  })
  it('uses theme tokens, not fixed colours', () => {
    const html = renderToString(<AttachmentChips scope="geni" items={[att({ status: 'error', error: 'x' })]} />)
    expect(html).toMatch(/border-danger|text-danger/)
    expect(html).not.toMatch(/#[0-9a-f]{3,6}/i)
    expect(renderToString(<DropOverlay show={false} />)).toBe('')
    expect(renderToString(<DropOverlay show />)).toContain('Drop files to attach')
  })
})
