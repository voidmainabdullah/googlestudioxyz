import type { Proposal } from '#/genius/state/types'
import type { Presentation } from './contract'

/**
 * The execution card for a Studio proposal that was just applied, built only from its read-back (`proposal.verification`).
 * "Published" means the Studio's Publish ran AND every change was found in the saved configuration; anything less is shown as
 * failed with the exact changes that did not check out. Returns null when there is no read-back to report from.
 */
export function executionFromProposal(p: Pick<Proposal, 'verification' | 'summary' | 'kind'>): Presentation | null {
  const v = p.verification
  if (!v || !v.results.length) return null
  const actions = v.results.slice(0, 100).map((r) => ({
    id: `${r.change.kind}:${r.change.id}`.slice(0, 160),
    type: `${r.change.kind}.${r.change.op}`.slice(0, 60),
    ...(r.change.label ? { label: r.change.label.slice(0, 160) } : {}),
    dependsOn: [] as string[],
    status: (r.status === 'verified' ? 'done' : r.status === 'unverifiable' ? 'planned' : 'failed') as 'done' | 'planned' | 'failed',
    ...(r.status === 'verified' ? {} : { error: (r.status === 'unverifiable' ? 'Could not be confirmed: ' : 'Not found after saving: ') + (r.change.label || r.evidence).slice(0, 200) }),
  }))
  const ok = v.status === 'SUCCESS'
  return {
    type: 'execution_result', lifecycle: ok ? 'published' : 'failed', verified: ok, published: ok,
    summary: ok ? `Published. ${v.verified} of ${v.checked} changes were found in the saved project.` : `${v.verified} of ${v.checked} changes were confirmed in the saved project. The others were not.`,
    actions,
  }
}

/** The card for a saved calculation, rule or dashboard: applied once the saved item was read back from the stored configuration. */
export function executionFromConfig(kind: string, savedId: string, message: string): Presentation {
  return { type: 'execution_result', lifecycle: 'applied', verified: true, published: false, summary: message.slice(0, 1000), actions: [{ id: savedId.slice(0, 160), type: `${kind}.save`, dependsOn: [], status: 'done' }] }
}
