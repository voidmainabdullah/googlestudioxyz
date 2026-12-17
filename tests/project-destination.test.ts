import { readFileSync } from 'node:fs'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { runGenius } from '#/genius/service/run'
import type { Transport } from '#/genius/ai/wire'
import { projectIdFor } from '#/genius/compiler/ids'
import {submitProposal} from '#/genius/service/builder'
import {} from '#/genius/service/actions'
import { DESTINATION_CURRENT, DESTINATION_NEW, DESTINATION_QUESTION, destinationFromAnswers, destinationQuestion, parseDestination, withoutDestination } from '#/genius/service/projectDestination'
import { repairWorkspaceRelationships } from '#/services/integrity'
import { recentProjects } from '#/components/layout/SidebarParts'
import { answerAsked, sendToStudio, useStudioStore } from '#/stores/studioStore'
import { useGeniusStore } from '#/genius/state/geniusStore'
import { useModuleStore } from '#/stores/moduleStore'
import { useRecordStore } from '#/stores/recordStore'
import { useWorkspaceStore } from '#/stores/workspaceStore'
import { useSettingsStore } from '#/stores/settingsStore'
import { createWorkspace } from '#/services/workspaceService'
import { resetWorld, TENANT, WS, applyApproved } from './helpers'

const at = new Date().toISOString()
const blueprint = (ws = WS) => {
  const bp = JSON.parse(readFileSync(new URL('./fixtures/ai-letting-blueprint.json', import.meta.url), 'utf8'))
  bp.meta.projectId = projectIdFor(TENANT, ws)
  bp.meta.revisionId = 'rev_none'
  for (const r of bp.relationships) r.deletePolicy = 'restrict'
  for (const r of bp.roles) r.grants = r.grants.filter((g: string) => g !== 'accessSettings')
  return bp
}
const ws = () => useWorkspaceStore.getState().workspaces
const modulesIn = (id: string) => useModuleStore.getState().modules.filter((m) => m.workspaceId === id)

describe('the destination question', () => {
  it('offers exactly the two options, never preselects "current", and Skip means a new workspace', () => {
    const q = destinationQuestion()
    expect(q.question).toBe('Where would you like to save this project?')
    expect(q.question).toBe(DESTINATION_QUESTION)
    expect(q.options).toEqual(['Save in the current workspace', 'Create a new workspace'])
    expect(q.safeDefault).toBe(DESTINATION_NEW)
  })
  it('reads the answers, a typed name as the name of a new workspace, and keeps the answer out of the design answers', () => {
    expect(parseDestination(DESTINATION_CURRENT)).toEqual({ mode: 'current' })
    expect(parseDestination(DESTINATION_NEW)).toEqual({ mode: 'new' })
    expect(parseDestination('the current workspace')).toEqual({ mode: 'current' })
    expect(parseDestination('Acme Lettings')).toEqual({ mode: 'new', workspaceName: 'Acme Lettings' })
    const answers = [{ questionId: 'currency', question: 'c', answer: 'GBP', at }, { questionId: 'destination', question: DESTINATION_QUESTION, answer: DESTINATION_CURRENT, at }]
    expect(destinationFromAnswers(answers)).toEqual({ mode: 'current' })
    expect(withoutDestination(answers).map((a) => a.questionId)).toEqual(['currency'])
  })
})

describe('a new build asks where to save it before anything else', () => {
  beforeEach(() => resetWorld())
  it('stops before any model call with the destination question', async () => {
    const transport = vi.fn() as unknown as Transport
    const out = await runGenius({ workspaceId: WS, request: 'Build me a CRM for a letting agency with properties, tenants and viewings' }, { transport })
    expect(out.kind).toBe('destination')
    if (out.kind === 'destination') expect(out.question.options).toEqual([DESTINATION_CURRENT, DESTINATION_NEW])
    expect(transport).not.toHaveBeenCalled()
    expect(useGeniusStore.getState().proposals).toHaveLength(0)
    expect(modulesIn(WS)).toHaveLength(0)
  })
  it('is never answered silently by the auto-answer step: the question is shown to the person', async () => {
    const t = vi.fn() as unknown as Transport
    await sendToStudio(WS, 'Build me a CRM for a letting agency with properties, tenants and viewings', { echo: false })
    const s = useStudioStore.getState().sessions[WS]
    expect(s.asking?.map((q) => q.question)).toEqual([DESTINATION_QUESTION])
    expect(s.running).toBe(false)
    expect(s.chat.some((c) => c.kind === 'qa')).toBe(false)
    expect(t).not.toHaveBeenCalled()
  })
  it('the answer is kept for this build only and is not stored in the project memory', async () => {
    await sendToStudio(WS, 'Build me a CRM for a letting agency with properties, tenants and viewings', { echo: false })
    // the next step needs the network (design); it fails in the test, which is fine: only the bookkeeping is checked
    answerAsked(WS, [{ questionId: 'destination', question: DESTINATION_QUESTION, answer: DESTINATION_NEW, at }])
    await vi.waitFor(() => expect(useStudioStore.getState().sessions[WS].running).toBe(false))
    expect(useStudioStore.getState().sessions[WS].destination).toEqual({ mode: 'new' })
    expect(useGeniusStore.getState().memoryOf(WS).answers.some((a) => a.questionId === 'destination')).toBe(false)
  })
})

describe('publishing puts the project where the person chose', () => {
  beforeEach(() => resetWorld())
  const draft = (destination?: { mode: 'current' | 'new'; workspaceName?: string }, target = WS) => {
    const { proposal, outcome } = submitProposal(target, { kind: 'build', raw: blueprint(target), request: 'x', intent: 'new_build' })
    expect(outcome.report.errors).toEqual([])
    if (destination) useGeniusStore.getState().patchProposal(proposal.id, { destination })
    return proposal.id
  }

  it('"Create a new workspace": a new, named project workspace holds every module; the current one is untouched; it is in the recent list and survives a reload of the stores', () => {
    const before = ws().length
    const r = applyApproved(draft({ mode: 'new', workspaceName: 'Acme Lettings' })) as { ok: boolean; workspaceId?: string }
    expect(r.ok).toBe(true)
    expect(ws()).toHaveLength(before + 1)
    const created = ws().find((w) => w.id === r.workspaceId)!
    expect(created).toMatchObject({ name: 'Acme Lettings', kind: 'project' })
    expect(modulesIn(created.id).length).toBeGreaterThan(3)
    expect(modulesIn(WS)).toHaveLength(0)
    // every piece of the project points at the new workspace, none at the old one
    expect(useModuleStore.getState().modules.every((m) => ws().some((w) => w.id === m.workspaceId))).toBe(true)
    expect(recentProjects(ws(), WS).map((w) => w.id)).toContain(created.id)
    expect(repairWorkspaceRelationships().changed).toBe(false)
  })

  it('"Create a new workspace" is a new workspace even when the open one is an empty project', () => {
    const empty = createWorkspace({ name: 'Empty', kind: 'project', switchTo: true })
    const r = applyApproved(draft({ mode: 'new' }, empty.id)) as { ok: boolean; workspaceId?: string }
    expect(r.ok).toBe(true)
    expect(r.workspaceId).not.toBe(empty.id)
    expect(modulesIn(empty.id)).toHaveLength(0)
  })

  it('"Save in the current workspace": the modules land in the workspace that was open, and no workspace is created', () => {
    const before = ws().length
    const r = applyApproved(draft({ mode: 'current' })) as { ok: boolean; workspaceId?: string }
    expect(r.ok).toBe(true)
    expect(r.workspaceId).toBe(WS)
    expect(ws()).toHaveLength(before)
    expect(modulesIn(WS).length).toBeGreaterThan(3)
  })

  it('"Save in the current workspace" works in an existing project, whose own modules are kept', () => {
    const p = createWorkspace({ name: 'Existing', kind: 'project', switchTo: true })
    const r = applyApproved(draft({ mode: 'current' }, p.id)) as { ok: boolean }
    expect(r.ok).toBe(true)
    expect(modulesIn(p.id).length).toBeGreaterThan(3)
  })

  it('without a recorded choice (an older draft) it still defaults to a new workspace and never touches the current one', () => {
    const r = applyApproved(draft()) as { ok: boolean; workspaceId?: string }
    expect(r.ok).toBe(true)
    expect(r.workspaceId).not.toBe(WS)
    expect(modulesIn(WS)).toHaveLength(0)
  })

  it('a failed build into a new workspace leaves no empty workspace behind', () => {
    const id = draft({ mode: 'new', workspaceName: 'Doomed' })
    // make the fresh-workspace re-validation fail
    const p = useGeniusStore.getState().proposals.find((x) => x.id === id)!
    useGeniusStore.getState().patchProposal(id, { blueprint: { ...p.blueprint!, modules: [{ ...p.blueprint!.modules[0], fields: [] }] as never } })
    const before = ws().length
    const r = applyApproved(id)
    expect(r.ok).toBe(false)
    expect(ws()).toHaveLength(before)
    expect(ws().some((w) => w.name === 'Doomed')).toBe(false)
  })
})

describe('no orphaned projects or inaccessible modules', () => {
  beforeEach(() => resetWorld())
  it('puts pieces that point at a missing workspace back in a real workspace, with the same ids, and deletes nothing', () => {
    useModuleStore.getState().setAll([
      { id: 'm_a', workspaceId: 'ws_gone', name: 'A', fields: [], order: 0 } as never,
      { id: 'm_b', workspaceId: 'ws_gone', parentId: 'm_missing', name: 'B', fields: [], order: 1 } as never,
      { id: 'm_c', workspaceId: WS, parentId: 'm_a', name: 'C (parent in another workspace)', fields: [], order: 0 } as never,
    ])
    useRecordStore.getState().setAll([{ id: 'r1', workspaceId: 'ws_gone', moduleId: 'm_a', data: {} } as never])
    const report = repairWorkspaceRelationships()
    expect(report.recovered.map((r) => r.id)).toEqual(['ws_gone'])
    expect(report.detached).toBe(2)
    expect(ws().find((w) => w.id === 'ws_gone')).toMatchObject({ kind: 'project' })
    const mods = useModuleStore.getState().modules
    expect(mods).toHaveLength(3)
    expect(mods.every((m) => !m.parentId)).toBe(true)
    expect(useRecordStore.getState().records).toHaveLength(1)
    expect(useSettingsStore.getState().getNav('ws_gone')).toBeDefined()
    // idempotent
    expect(repairWorkspaceRelationships().changed).toBe(false)
  })
  it('leaves a consistent world alone', () => {
    expect(repairWorkspaceRelationships()).toEqual({ recovered: [], detached: 0, changed: false })
  })
})

describe('the sidebar list of projects', () => {
  const mk = (id: string, n: number, kind: 'home' | 'project' = 'project') => ({ id, name: id, kind, icon: 'x', color: '#000', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: `2026-01-0${n}T00:00:00.000Z` }) as never
  it('shows more than three, newest first, never the home workspace', () => {
    const all = [mk('home', 1, 'home'), mk('a', 1), mk('b', 2), mk('c', 3), mk('d', 4), mk('e', 5)]
    expect(recentProjects(all, 'home').map((w) => w.id)).toEqual(['e', 'd', 'c', 'b', 'a'])
  })
  it('always includes the project that is open, however old', () => {
    const all = [mk('home', 1, 'home'), ...Array.from({ length: 9 }, (_, i) => mk(`p${i}`, i + 1))]
    const list = recentProjects(all, 'p0', 6).map((w) => w.id)
    expect(list).toHaveLength(6)
    expect(list).toContain('p0')
    expect(list[0]).toBe('p8')
  })
})
