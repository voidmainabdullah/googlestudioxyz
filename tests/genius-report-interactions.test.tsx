// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AssistantMessage } from '#/components/studio/response/AssistantMessage'
import { parsePresentation } from '#/genius/present/contract'

const report = parsePresentation({
  type: 'report', title: 'Fees report', generatedAt: '2026-12-12T10:00:00Z', period: 'All records', workspace: 'Bright Academy', summary: 'Fees are mostly paid.',
  kpis: [{ label: 'Fees', value: '9' }], charts: [{ id: 'c1', kind: 'bar', title: 'Fees by status', xLabel: 'Status', yLabel: 'Records', data: [{ label: 'Paid', value: 5 }, { label: 'Overdue', value: 2 }] }],
  tables: [{ id: 't1', title: 'Fees by status', columns: ['Status', 'Records'], rows: [['Paid', '5'], ['Overdue', '2']] }],
  sections: [{ id: 's1', heading: 'Method', markdown: 'Counted from **live** records', collapsed: true }], findings: ['Paid is largest'], recommendations: [], limitations: ['No history'], definitions: [], sources: [{ label: 'Fees' }],
})

beforeEach(() => {
  Object.assign(navigator, { clipboard: { writeText: vi.fn(async () => undefined) } })
})
afterEach(() => { cleanup(); vi.restoreAllMocks() })

describe('report interactions (real DOM)', () => {
  it('chart / table switch shows the chart rows, then the data table, then back', () => {
    render(<AssistantMessage text="x" presentation={report} />)
    const fig = screen.getByTestId('chart')
    expect(within(fig).getByRole('list', { name: /Fees by status/ })).toBeTruthy()
    expect(within(fig).getByRole('button', { name: /Chart/ }).getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(within(fig).getByRole('button', { name: /Table/ }))
    expect(within(fig).getByRole('region', { name: /Fees by status data/ })).toBeTruthy()
    expect(within(fig).queryByRole('list', { name: /Fees by status/ })).toBeNull()
    expect(within(fig).getByText('Overdue')).toBeTruthy()
    fireEvent.click(within(fig).getByRole('button', { name: /Chart/ }))
    expect(within(fig).getByRole('list', { name: /Fees by status/ })).toBeTruthy()
  })

  it('sections expand and collapse individually and all at once', () => {
    render(<AssistantMessage text="x" presentation={report} />)
    const method = screen.getAllByRole('button', { name: /Method/ }).find((b) => b.getAttribute('aria-controls'))!
    expect(method.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(method)
    expect(method.getAttribute('aria-expanded')).toBe('true')
    fireEvent.click(method)
    expect(method.getAttribute('aria-expanded')).toBe('false')
    const all = screen.getByTestId('toggle-all')
    expect(all.textContent).toContain('Expand all')
    fireEvent.click(all)
    expect(screen.getAllByRole('button').filter((b) => b.getAttribute('aria-expanded') === 'false')).toHaveLength(0)
    expect(all.textContent).toContain('Collapse all')
    fireEvent.click(all)
    expect(screen.getAllByRole('button').filter((b) => b.getAttribute('aria-expanded') === 'true')).toHaveLength(0)
  })

  it('Copy report puts the full report as markdown on the clipboard', async () => {
    render(<AssistantMessage text="x" presentation={report} />)
    fireEvent.click(screen.getByTestId('copy-report'))
    const md = (navigator.clipboard.writeText as ReturnType<typeof vi.fn>).mock.calls[0]![0] as string
    for (const part of ['# Fees report', '## Executive summary', 'Fees are mostly paid.', '- Fees: 9', '| Status | Records |', '| Paid | 5 |', '## Key findings', '- Paid is largest', '## Data limitations', '- No history', '## Sources']) expect(md).toContain(part)
  })

  it('CSV download builds a quoted CSV of the first table and triggers a download', () => {
    const blobs: Blob[] = []
    ;(URL as unknown as { createObjectURL: (b: Blob) => string }).createObjectURL = (b: Blob) => (blobs.push(b), 'blob:x')
    ;(URL as unknown as { revokeObjectURL: () => void }).revokeObjectURL = () => undefined
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined)
    render(<AssistantMessage text="x" presentation={report} />)
    fireEvent.click(screen.getByTestId('download-csv'))
    expect(click).toHaveBeenCalledTimes(1)
    expect(blobs).toHaveLength(1)
    return new Promise<void>((res) => { const fr = new FileReader(); fr.onload = () => { expect(fr.result).toBe('"Status","Records"\n"Paid","5"\n"Overdue","2"'); res() }; fr.readAsText(blobs[0]!) })
  })

  it('Print opens a separate window containing the report only, then prints it', () => {
    vi.useFakeTimers()
    const doc = { write: vi.fn(), close: vi.fn() }
    const win = { document: doc, focus: vi.fn(), print: vi.fn() }
    vi.spyOn(window, 'open').mockReturnValue(win as never)
    render(<AssistantMessage text="x" presentation={report} />)
    fireEvent.click(screen.getByTestId('print-report'))
    expect(window.open).toHaveBeenCalled()
    const html = doc.write.mock.calls[0]![0] as string
    expect(html).toContain('Fees report'); expect(html).toContain('data-testid="report-response"')
    vi.advanceTimersByTime(500)
    expect(win.print).toHaveBeenCalled()
    vi.useRealTimers()
  })

  it('the section index jumps to a section and opens it if it was collapsed', () => {
    const scroll = vi.fn()
    ;(Element.prototype as unknown as { scrollIntoView: () => void }).scrollIntoView = scroll
    ;(globalThis as unknown as { requestAnimationFrame: (f: () => void) => void }).requestAnimationFrame = (f) => f()
    render(<AssistantMessage text="x" presentation={report} />)
    fireEvent.click(within(screen.getByRole('navigation', { name: 'Report sections' })).getByRole('button', { name: /Method/ }))
    expect(screen.getAllByRole('button', { name: /Method/ }).find((b) => b.getAttribute('aria-controls'))!.getAttribute('aria-expanded')).toBe('true')
    expect(scroll).toHaveBeenCalled()
  })

  it('conversational copy button copies the reply text', () => {
    render(<AssistantMessage text="Haan, bolo. Sun raha hoon." />)
    fireEvent.click(screen.getByTestId('copy-response'))
    expect((navigator.clipboard.writeText as ReturnType<typeof vi.fn>).mock.calls[0]![0]).toBe('Haan, bolo. Sun raha hoon.')
  })

  it('code block copy button copies the code', () => {
    render(<AssistantMessage text={'```sql\nselect 1\n```'} />)
    fireEvent.click(screen.getByRole('button', { name: 'Copy code' }))
    expect((navigator.clipboard.writeText as ReturnType<typeof vi.fn>).mock.calls[0]![0]).toBe('select 1')
  })
})
