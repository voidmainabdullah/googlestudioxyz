import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { ExecutionResultCard } from '#/components/studio/response/ExecutionResultCard'
import { actionTitle, readableId } from '#/components/studio/response/actionTitle'
import { executionFromProposal } from '#/genius/present/fromProposal'
import { Presentation } from '#/genius/present/contract'

describe('changes are named, not identified', () => {
  it('turns a store id into its name when there is nothing else', () => {
    expect(readableId('module:mod_0cd6c0_students')).toBe('Students')
    expect(readableId('mod_0cd6c0_parent_contacts')).toBe('Parent contacts')
    expect(readableId('form_ab12cd_new_tenant')).toBe('New tenant')
  })
  it('says what was done to which thing, using the real name when it has one', () => {
    expect(actionTitle({ type: 'module.add', id: 'module:mod_0cd6c0_students', label: 'Student Records' })).toEqual({ verb: 'Created module', name: 'Student Records' })
    expect(actionTitle({ type: 'field.update', id: 'field:phone' })).toEqual({ verb: 'Updated field', name: 'Phone' })
    expect(actionTitle({ type: 'workflow.add', id: 'x', label: 'Fee reminder' }).verb).toBe('Created automation')
  })
  it('the published card shows names and no internal ids; the id stays in the markup only as a test id', () => {
    const card = executionFromProposal({ kind: 'build', summary: 's', verification: { status: 'SUCCESS', checked: 1, verified: 1, failed: [], results: [{ status: 'verified', evidence: 'found', change: { kind: 'module', op: 'add', id: 'mod_0cd6c0_students', label: 'Students' } }] } } as never)!
    expect(Presentation.safeParse(card).success).toBe(true)
    const html = renderToStaticMarkup(<ExecutionResultCard p={card as never} />)
    expect(html).toContain('Created module')
    expect(html).toContain('Students')
    expect(html.replace(/data-testid="[^"]*"/g, '')).not.toMatch(/mod_0cd6c0/)
  })
})
