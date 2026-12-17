import { describe, expect, it } from 'vitest'
import { ROLE_PERMISSIONS } from '#/lib/crm/permissions'
import type { CrmModuleRow, CrmRecordRow } from '#/lib/crm/types'
import { GeniusDataBody, runPlan, runTool } from '#/server/genius/assistant'
import type { CrmRepository } from '#/server/crm/repository'
import { ApiError } from '#/server/http'

const WS = 'ws1'
const MODULE = { id: 'm1', workspaceId: WS, name: 'Leads', kind: 'custom', order: 0, version: 1, createdAt: '', updatedAt: '', deletedAt: null, fields: [{ id: 'f_name', name: 'name', label: 'Name', type: 'shortText' }, { id: 'f_city', name: 'city', label: 'City', type: 'shortText' }] } as CrmModuleRow

/** a repository that keeps rows in memory; `lie` makes writes report success without (or differently from) storing them */
function fakeRepo(o: { role?: keyof typeof ROLE_PERMISSIONS; lie?: 'drop' | 'alter' } = {}) {
  const rows = new Map<string, CrmRecordRow>()
  const repo = {
    listWorkspaces: async () => [{ id: WS, permissions: ROLE_PERMISSIONS[o.role ?? 'owner'] }],
    snapshot: async () => ({ modules: [MODULE] }),
    queryRecords: async () => ({ total: 0, records: [] }),
    getRecord: async (_ws: string, id: string) => {
      const r = rows.get(id)
      if (!r) throw new ApiError(404, 'not_found', 'No such record')
      return r
    },
    writeRecord: async (_ws: string, w: { op: string; id: string; moduleId?: string; data?: Record<string, unknown> }) => {
      const prev = rows.get(w.id)
      const row: CrmRecordRow = { id: w.id, workspaceId: WS, moduleId: w.moduleId ?? prev!.moduleId, data: { ...(prev?.data ?? {}), ...(w.data ?? {}) }, meta: {}, archived: false, version: (prev?.version ?? 0) + 1, createdBy: null, updatedBy: null, createdAt: '', updatedAt: '', deletedAt: w.op === 'delete' ? 'now' : null }
      if (o.lie !== 'drop') rows.set(w.id, o.lie === 'alter' ? { ...row, data: { ...row.data, f_name: 'Someone else' } } : row)
      return { value: row }
    },
  }
  return { repo: repo as unknown as CrmRepository, rows }
}

const plan = (steps: { id: string; name: string; arguments: Record<string, unknown> }[]) => GeniusDataBody.parse({ op: 'plan', workspaceId: WS, steps }) as Extract<GeniusDataBody, { op: 'plan' }>

describe('Genius data plans', () => {
  it('runs every step and confirms each write by reading it back', async () => {
    const { repo, rows } = fakeRepo()
    const r = await runPlan({ repo, userId: 'u1' }, plan([
      { id: 'a', name: 'create_record', arguments: { module: 'Leads', values: { Name: 'Ada', City: 'London' } } },
      { id: 'b', name: 'find_records', arguments: { module: 'Leads' } },
    ]))
    expect(r.steps.map((s) => s.status)).toEqual(['succeeded', 'succeeded'])
    expect(r.steps[0].verified).toBe(true)
    expect(r.verified).toBe(true)
    expect([...rows.values()][0].data).toMatchObject({ f_name: 'Ada', f_city: 'London' })
  })

  it('fails a write the database does not have, and does not run later steps', async () => {
    const { repo } = fakeRepo({ lie: 'drop' })
    const r = await runPlan({ repo, userId: 'u1' }, plan([
      { id: 'a', name: 'create_record', arguments: { module: 'Leads', values: { Name: 'Ada' } } },
      { id: 'b', name: 'create_record', arguments: { module: 'Leads', values: { Name: 'Bob' } } },
    ]))
    expect(r.steps[0]).toMatchObject({ status: 'failed', verified: false })
    expect(r.steps[0].error).toMatch(/^Not confirmed:/)
    expect(r.steps[1]).toMatchObject({ status: 'planned', error: 'Not run: an earlier step did not finish.' })
    expect(r.verified).toBe(false)
  })

  it('fails a write whose stored values differ from what it reported', async () => {
    const { repo } = fakeRepo({ lie: 'alter' })
    const r = await runPlan({ repo, userId: 'u1' }, plan([{ id: 'a', name: 'create_record', arguments: { module: 'Leads', values: { Name: 'Ada' } } }]))
    expect(r.steps[0].status).toBe('failed')
    expect(r.steps[0].error).toContain('differ')
  })

  it('refuses writes the role does not allow', async () => {
    const { repo, rows } = fakeRepo({ role: 'viewer' })
    const r = await runPlan({ repo, userId: 'u1' }, plan([{ id: 'a', name: 'create_record', arguments: { module: 'Leads', values: { Name: 'Ada' } } }]))
    expect(r.steps[0].status).toBe('failed')
    expect(rows.size).toBe(0)
    await expect(runTool({ repo, userId: 'u1' }, WS, { name: 'create_record', arguments: { module: 'Leads', values: { Name: 'Ada' } } })).rejects.toMatchObject({ status: 403 })
  })

  it('answers account tools with setup required when no account provider is configured', async () => {
    const { repo } = fakeRepo()
    const r = await runTool({ repo, userId: 'u1' }, WS, { name: 'get_credit_balance', arguments: {} })
    expect(r.outcome).toMatchObject({ status: 'error', code: 'setup_required' })
  })
})
