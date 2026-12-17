import { beforeEach, describe, expect, it, vi } from 'vitest'

const run = vi.hoisted(() => ({ runGenius: vi.fn() }))
vi.mock('#/genius/service/run', async (orig) => ({ ...(await orig<typeof import('#/genius/service/run')>()), runGenius: run.runGenius }))

import { useModuleStore } from '#/stores/moduleStore'
import { useRecordStore } from '#/stores/recordStore'
import { sendToStudio, useStudioStore } from '#/stores/studioStore'

/** The DEFAULT path (no experimental flag): real stores, real records, the existing runGenius answer outcome. */
const WS = 'ws_default'
const fld = (id: string, label: string, type: string, extra = {}) => ({ id, name: id, label, type, width: 'full', order: 0, ...extra })
const mod = (id: string, name: string, fields: unknown[]) => ({ id, workspaceId: WS, name, icon: 'x', color: 'x', fields, visible: true, archived: false, order: 0, createdAt: 'x', updatedAt: 'x' })
const rec = (moduleId: string, id: string, data: Record<string, unknown>) => ({ id, workspaceId: WS, moduleId, data, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() })
const last = () => (useStudioStore.getState().sessions[WS]?.chat ?? []).filter((c) => c.kind === 'assistant').at(-1) as { text: string; presentation?: any; tone?: string } | undefined

beforeEach(() => {
  run.runGenius.mockReset()
  useStudioStore.getState().reset?.(WS)
  useModuleStore.setState({ modules: [mod('students', 'Students', [fld('name', 'Name', 'shortText')]), mod('fees', 'Fees', [fld('amount', 'Amount', 'currency'), fld('status', 'Fee Status', 'dropdown', { options: [{ id: 'paid', label: 'Paid' }, { id: 'overdue', label: 'Overdue' }] })])] as never })
  useRecordStore.setState({ records: [rec('students', 's1', { name: 'A' }), rec('students', 's2', { name: 'B' }), rec('students', 's3', { name: 'C' }), rec('fees', 'f1', { amount: 100, status: 'paid' }), rec('fees', 'f2', { amount: 40, status: 'overdue' })] as never })
})

describe('default Genius chat: structured presentations without any flag', () => {
  it('"Summarize my Students data" renders a Summary from the real records', async () => {
    run.runGenius.mockResolvedValue({ kind: 'answer', text: 'You have 3 students.', references: [] })
    await sendToStudio(WS, 'Summarize my Students data.')
    const m = last()!
    expect(m.presentation.type).toBe('summary')
    expect(m.presentation.metrics).toEqual([{ label: 'Students', value: '3' }])
    expect(m.presentation.overview).toBe('You have 3 students.')
    expect(m.presentation.sources).toEqual([{ label: 'Students', detail: 'live CRM data' }])
  })
  it('"Generate a professional report of my academy\'s performance" renders a Report with charts and tables from real data', async () => {
    run.runGenius.mockResolvedValue({ kind: 'answer', text: 'Most fees are paid.', references: ['Fees'] })
    await sendToStudio(WS, "Generate a professional report of my academy's performance.")
    const p = last()!.presentation
    expect(p.type).toBe('report')
    expect(p.kpis.map((k: any) => [k.label, k.value])).toEqual([['Students', '3'], ['Fees', '2'], ['Fees: total Amount', '140']])
    expect(p.charts[0].data).toEqual([{ label: 'Paid', value: 1 }, { label: 'Overdue', value: 1 }])
    expect(p.summary).toBe('Most fees are paid.')
  })
  it('a normal question stays a plain conversational answer (no presentation)', async () => {
    run.runGenius.mockResolvedValue({ kind: 'answer', text: 'A module is a table of records.', references: [] })
    await sendToStudio(WS, 'What is a module?')
    expect(last()!.presentation).toBeUndefined()
    expect(last()!.text).toContain('A module is a table')
  })
  it('summary of a module with no records is honest: zero, no chart, no invented numbers', async () => {
    useRecordStore.setState({ records: [] as never })
    run.runGenius.mockResolvedValue({ kind: 'answer', text: 'There are no students yet.', references: [] })
    await sendToStudio(WS, 'Summarize my Students data')
    const p = last()!.presentation
    expect(p.metrics).toEqual([{ label: 'Students', value: '0', note: 'No records' }]); expect(p.breakdown).toBeUndefined()
  })
  it('when the AI fails, a summary request still shows the real figures with an honest note', async () => {
    run.runGenius.mockRejectedValue(new Error('AI offline'))
    await sendToStudio(WS, 'Summarize my Students data')
    const m = last()!
    expect(m.tone).toBeUndefined(); expect(m.presentation.metrics[0]).toEqual({ label: 'Students', value: '3' }); expect(m.text).toContain('counted directly from your records')
    expect(useStudioStore.getState().sessions[WS]!.retryable).toBe(true)
  })
  it('the same failure for a non-data request is still an error', async () => {
    run.runGenius.mockRejectedValue(new Error('AI offline'))
    await sendToStudio(WS, 'What is a module?')
    expect(last()!.tone).toBe('error')
  })
})
