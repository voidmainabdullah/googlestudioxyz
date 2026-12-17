import { useBlocker } from '@tanstack/react-router'
import { Button } from '#/components/ui/Button'
import { Modal } from '#/components/ui/Modal'
import { useOwner } from './OwnerDraft'

/**
 * Unsaved-changes guard for in-app navigation (the browser's own reload / close prompt is handled in OwnerDraftProvider).
 * Leaving is only offered after the owner chose between saving, discarding or staying.
 */
export function LeaveGuard() {
  const o = useOwner()
  const blocker = useBlocker({ shouldBlockFn: () => true, disabled: o.total === 0 || o.busy !== null, enableBeforeUnload: false, withResolver: true })
  const open = blocker.status === 'blocked'
  const stay = () => { if (blocker.status === 'blocked') blocker.reset() }
  const leave = () => { if (blocker.status === 'blocked') blocker.proceed() }
  const saveThenLeave = async () => {
    const ok = await o.saveAll()
    if (ok && blocker.status === 'blocked') blocker.proceed()
  }
  return (
    <Modal
      open={open}
      onClose={stay}
      size="sm"
      title="Leave without saving?"
      description={`You have ${o.total} unsaved change${o.total === 1 ? '' : 's'} in the owner console. They are lost if you leave this page.`}
      footer={
        <>
          <Button onClick={stay}>Stay here</Button>
          <Button onClick={leave}>Discard and leave</Button>
          <Button variant="primary" disabled={o.busy !== null} onClick={() => void saveThenLeave()}>{o.busy ? 'Saving…' : 'Save and leave'}</Button>
        </>
      }
    >
      <p className="text-[13px] text-muted">Choose “Save and leave” to keep them.</p>
    </Modal>
  )
}
