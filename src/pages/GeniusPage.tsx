import { executionFromProposal } from '#/genius/present/fromProposal'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Info } from 'lucide-react'
import { useModules, usePageTitle, usePerms, useWorkspace, useWsId } from '#/hooks/useData'
import { readConfig } from '#/genius/config/storePort'
import { OperateCard } from '#/components/studio/OperateCard'
import { BulkCard } from '#/components/studio/BulkCard'
import { RecordCard } from '#/components/studio/RecordCard'
import { AiMemoryPanel } from '#/components/studio/AiMemoryPanel'
import { applyProposal } from '#/genius/service/actions'
import { computePlanHash } from '#/genius/service/planHash'
import { confirmationsOfProposal } from '#/genius/service/architect-run'
import { fetchHealth } from '#/genius/service/transport'
import { useGeniusStore } from '#/genius/state/geniusStore'
import type { HealthInfo } from '#/genius/server/handlers'
import { useGo } from '#/components/layout/AppLink'
import { StudioView } from '#/components/studio/StudioView'
import { ReviewPanel } from '#/components/studio/ReviewPanel'
import { fromBlueprint, fromProject, stashPreview, type PApp } from '#/components/studio/previewModel'
import { useStudioSelection } from '#/stores/studioSelectionStore'
import { approveServerRun, cancelServerRun, answerAsked, cancelBulk, cancelOperate, confirmOperate, cancelConfig, cancelRecord, confirmBulk, decideBulkField, cancelStudio, confirmConfig, confirmRecord, editConfig, sendToStudio, setDiscussOnly, skipAsked, useSession, useStudioStore, type ChatLink } from '#/stores/studioStore'
import { ConfigCard } from '#/components/studio/ConfigCard'
import { useConfigNav } from '#/stores/configNavStore'
import { useSelectionStore } from '#/stores/selectionStore'
import { useWorkspaceStore } from '#/stores/workspaceStore'
import { useDashboardStore, useFormStore, useViewStore } from '#/stores/collections'
import { useEngineStore } from '#/stores/engineStore'
import { useUiStore } from '#/stores/uiStore'
import { isHomeWorkspace } from '#/services/workspaceService'
import { confirmDialog, toast } from '#/utils/toast'
import { uid } from '#/utils/id'

/** Genius Studio: describe a CRM, see it appear on the right, publish it as its own project. */
export function GeniusPage() {
  const ws = useWsId()
  const workspace = useWorkspace()
  const all = useWorkspaceStore((s) => s.workspaces)
  const go = useGo()
  const perms = usePerms()
  const session = useSession(ws)
  const modules = useModules()
  const proposals = useGeniusStore((s) => s.proposals)
  // the preview of a published project is drawn from its real configuration: a change to any part of it (not only a module) redraws it
  const forms = useFormStore((s) => s.items)
  const views = useViewStore((s) => s.items)
  const dashboards = useDashboardStore((s) => s.items)
  const engineDocs = useEngineStore((s) => s.docs)
  const [health, setHealth] = useState<HealthInfo | 'unreachable' | null>(null)
  const [publishing, setPublishing] = useState(false)
  usePageTitle('Genius Studio · Zedue')

  useEffect(() => {
    let live = true
    fetchHealth().then((h) => live && setHealth(h)).catch(() => live && setHealth('unreachable'))
    return () => { live = false }
  }, [])

  const home = workspace ? isHomeWorkspace(workspace, all) : true
  const proposal = session.proposalId ? proposals.find((p) => p.id === session.proposalId) : undefined
  const published = [...session.chat].reverse().find((c) => c.kind === 'published')
  const canBuild = perms.can('manageFields')

  // the preview is built from the real compiled design: a new design as it will be created, a waiting change on top of the project, or the project itself
  const open = proposal && (proposal.state === 'draft' || proposal.state === 'validated')
  const app = useMemo<PApp | null>(() => {
    if (proposal?.blueprint) return fromBlueprint(proposal.blueprint)
    if (!home && modules.length) return fromProject(workspace?.name ?? 'Project', readConfig(ws), open && proposal.patch ? proposal.patch.ops : undefined)
    return null
  }, [proposal, open, home, modules, forms, views, dashboards, engineDocs, workspace?.name, ws])

  // pointers into the preview belong to one project's chat: leaving it clears them
  useEffect(() => {
    useStudioSelection.getState().clear()
    useStudioSelection.getState().setSelectMode(false)
  }, [ws])

  // the exact plan on screen: Publish carries this hash, so a plan that changes underneath the person is refused
  const reviewedRef = useRef<{ id: string; hash: string } | null>(null)
  if (proposal && proposal.state === 'validated' && reviewedRef.current?.id !== proposal.id) reviewedRef.current = { id: proposal.id, hash: computePlanHash(proposal) }
  const reviewedPlanHash = proposal && reviewedRef.current?.id === proposal.id ? reviewedRef.current.hash : undefined
  const publishable = !!proposal && proposal.state === 'validated' && canBuild
  const done = proposal?.state === 'accepted' || proposal?.state === 'superseded'

  const publish = async () => {
    if (!proposal || publishing) return
    // removals and archives, from the proposal's operations and from what the compiler will remove: always an explicit yes
    const destructive = confirmationsOfProposal(proposal)
    if (destructive.length && !(await confirmDialog({ title: 'This change removes parts of the project', message: `${destructive.map((c) => c.reason).slice(0, 5).join('; ')}. Your records are kept, but these definitions go away. You can undo it from History.`, confirmLabel: 'Apply', danger: true }))) return
    if (!reviewedPlanHash) { toast.error('Nothing was changed', 'Review the plan first, then apply it.'); return }
    setPublishing(true)
    const r = applyProposal(proposal.id, { confirmDestructive: destructive.length > 0, approvedPlanHash: reviewedPlanHash })
    setPublishing(false)
    if (!r.ok) {
      toast.error('Nothing was changed', r.error)
      return
    }
    // read back what was saved: the result is only "applied" when the saved configuration matches the approved plan
    const verification = useGeniusStore.getState().proposals.find((x) => x.id === proposal.id)?.verification
    if (verification && verification.status !== 'SUCCESS') {
      toast.error(verification.status === 'FAILURE' ? 'Applied, but the result did not check out' : 'Partly applied', `${verification.verified} of ${verification.checked} changes were confirmed in the saved project. Not confirmed: ${verification.failed.map((f) => f.change.label).slice(0, 4).join(', ')}. You can undo it from History.`)
    }
    // the real read-back, drawn as the execution card (published only when every change was found in the saved project)
    const card = executionFromProposal(useGeniusStore.getState().proposals.find((x) => x.id === proposal.id) ?? proposal)
    if (card) useStudioStore.getState().push(ws, { id: uid('chat'), kind: 'assistant', text: card.type === 'execution_result' ? card.summary : '', presentation: card })
    const newWs = (r as { workspaceId?: string }).workspaceId
    if (newWs && newWs !== ws) {
      const name = useWorkspaceStore.getState().workspaces.find((w) => w.id === newWs)?.name ?? 'New project'
      useStudioStore.getState().push(ws, { id: uid('chat'), kind: 'published', workspaceId: newWs, name })
      toast.success('Project published', `“${name}” is in My projects.`)
    } else if (proposal.kind === 'build') {
      const name = useWorkspaceStore.getState().workspaces.find((w) => w.id === ws)?.name ?? 'this workspace'
      useStudioStore.getState().push(ws, { id: uid('chat'), kind: 'assistant', text: `Saved in “${name}”. Its modules are in the sidebar under Modules.`, tone: 'muted' })
      toast.success('Project saved', `It is in “${name}”. You can undo it from History.`)
    } else toast.success(r.duplicate ? 'Already applied' : 'Change applied', 'You can undo it from History.')
  }

  const openPublished = () => {
    if (published?.kind !== 'published') return
    useWorkspaceStore.getState().setCurrent(published.workspaceId)
    go('/genius')
  }

  /** the button under "Saved the calculation…": the module's tab, or the dashboard that was just saved */
  const openLink = (l: ChatLink) => {
    if (l.moduleId && l.tab) useConfigNav.getState().set({ tab: { moduleId: l.moduleId, tab: l.tab } })
    if (l.dashboardId) useSelectionStore.getState().set({ dashboardId: l.dashboardId })
    go(l.to)
  }

  const projects = all.filter((w) => !isHomeWorkspace(w, all)).map((w) => ({ id: w.id, name: w.name, current: w.id === ws }))

  const pickProject = (id: string) => {
    if (id === 'new') {
      useUiStore.getState().setNewProjectOpen(true)
      return
    }
    useWorkspaceStore.getState().setCurrent(id)
  }

  // a preview that cannot be handed to another tab says so (it used to do nothing)
  const stashFailed = () => toast.error('Could not open the preview in a new tab', 'This browser has no room left to store it. The preview here still works; free some browser storage and try again.')
  const share = () => {
    if (!app || !app.world) return toast.error('Nothing to share yet', app?.error ?? 'The preview has not been drawn.')
    if (!stashPreview(app)) return stashFailed()
    void navigator.clipboard?.writeText(`${location.origin}/preview`)
    toast.info('Preview link copied', 'It opens the latest preview in this browser.')
  }
  const openTab = () => {
    if (!app || !app.world) return toast.error('Nothing to open yet', app?.error ?? 'The preview has not been drawn.')
    if (!stashPreview(app)) return stashFailed()
    if (!window.open('/preview', '_blank', 'noopener')) toast.info('Your browser blocked the new tab', 'Allow pop-ups for this site, or copy the link with Share.')
  }

  const notice =
    health === 'unreachable' ? (
      <Note>The AI service could not be reached. Renaming, explaining and undo still work.</Note>
    ) : health && !health.geminiConfigured ? (
      <Note>AI is not connected yet. Add GEMINI_API_KEY to the server to turn building on. Exact changes still work.</Note>
    ) : !canBuild ? (
      <Note>Your role can ask questions but cannot publish changes.</Note>
    ) : null

  return (
    <StudioView
      title={home ? 'New project' : (workspace?.name ?? 'Project')}
      projects={projects}
      onPickProject={pickProject}
      onHistory={() => go('/history')}
      onNewChat={() => { useStudioStore.getState().reset(ws) }}
      chat={session.chat}
      running={session.running}
      asking={session.asking}
      working={session.working}
      previewHint={session.previewHint}
      onSend={(t) => void sendToStudio(ws, t)}
      onCancel={() => cancelStudio(ws)}
      onAnswers={(a) => answerAsked(ws, a)}
      onSkip={() => skipAsked(ws)}
      notice={notice}
      onRetry={session.retryable && session.request ? () => void sendToStudio(ws, session.request, { echo: false, selections: session.selections ?? [] }) : undefined}
      published={published?.kind === 'published' ? { name: published.name, onOpen: openPublished } : null}
      app={app}
      config={!session.config && session.operatePlan ? { id: session.operatePlan.id, card: <OperateCard plan={session.operatePlan} busy={session.running} onConfirm={() => void confirmOperate(ws)} onCancel={() => cancelOperate(ws)} /> } : !session.config && session.bulkDraft ? { id: session.bulkDraft.id, card: <BulkCard draft={session.bulkDraft} module={modules.find((m) => m.id === session.bulkDraft!.moduleId)} onDecide={(k, d) => decideBulkField(ws, k, d)} onConfirm={() => confirmBulk(ws)} onCancel={() => cancelBulk(ws)} /> } : !session.config && session.recordDraft ? { id: session.recordDraft.id, card: <RecordCard draft={session.recordDraft} onConfirm={() => confirmRecord(ws)} onCancel={() => cancelRecord(ws)} /> } : session.config ? { id: session.config.id, card: <ConfigCard draft={session.config} modules={modules} onConfirm={() => void confirmConfig(ws)} onEdit={() => { const to = editConfig(ws); if (to) go(to) }} onCancel={() => cancelConfig(ws)} /> } : null}
      onLink={openLink}
      onServerRun={{ approve: (id) => void approveServerRun(ws, id), cancel: (id) => cancelServerRun(ws, id) }}
      review={proposal ? <ReviewPanel proposal={proposal} cfg={readConfig(ws)} /> : null}
      publish={{ label: done ? 'Published' : home || proposal?.kind === 'build' ? 'Publish' : 'Apply', disabled: !publishable || done, busy: publishing, onClick: () => void publish() }}
      onShare={share}
      onOpenTab={openTab}
      onMenu={() => useUiStore.getState().setMobileNav(true)}
      memory={<AiMemoryPanel workspaceId={ws} />}
      discussOnly={{ on: !!session.discussOnly, onToggle: () => setDiscussOnly(ws, !session.discussOnly) }}
    />
  )
}

function Note({ children }: { children: React.ReactNode }) {
  return <p className="flex items-start gap-2 px-1 text-xs leading-relaxed text-muted-2"><Info size={13} className="mt-0.5 shrink-0" />{children}</p>
}
