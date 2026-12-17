import { useRef } from 'react'
import { createPortal } from 'react-dom'
import { Search, X } from 'lucide-react'
import { useUiStore } from '#/stores/uiStore'
import { useDialogFocus, useEsc } from '#/components/ui/Modal'
import { SearchPanel } from '#/pages/SearchPage'

/**
 * "Advanced data search" as a popup: the full search tool (plain-words ask, exact filters, saved searches) in a tall modal.
 * Escape closes it, the search box has focus on open, Down moves into the results and Enter opens one.
 */
export function AdvancedSearchModal() {
  const state = useUiStore((s) => s.advancedSearch)
  const close = useUiStore((s) => s.closeAdvancedSearch)
  const showRecord = useUiStore((s) => s.showRecord)
  const box = useRef<HTMLDivElement | null>(null)
  const open = !!state && typeof document !== 'undefined'
  useEsc(open, close)
  useDialogFocus(open, box)
  if (!state || typeof document === 'undefined') return null
  return createPortal(
    <div className="fixed inset-0 z-[65] flex items-center justify-center p-0 sm:p-6" role="dialog" aria-modal="true" aria-label="Advanced data search">
      <div className="ui-fade absolute inset-0 bg-black/60" onClick={close} />
      <div ref={box} tabIndex={-1} className="ui-dialog relative flex h-full w-full max-w-6xl flex-col overflow-hidden border border-line bg-app shadow-pop outline-none sm:h-[calc(100vh-3rem)] sm:rounded-2xl">
        <div className="flex shrink-0 items-center justify-between gap-4 border-b border-line px-5 py-3.5">
          <div className="flex min-w-0 items-center gap-3">
            <span className="flex size-9 shrink-0 items-center justify-center rounded-lg border border-line bg-surface text-muted"><Search size={16} /></span>
            <div className="min-w-0">
              <h2 className="truncate text-base font-semibold">Advanced data search</h2>
              <p className="hidden text-[13px] text-muted sm:block">Find any record in this workspace. Searching runs on your own data, instantly.</p>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <kbd className="hidden rounded border border-line px-1.5 py-0.5 text-[10px] text-muted sm:inline">ESC</kbd>
            <button type="button" aria-label="Close" onClick={close} className="rounded-lg p-1.5 text-muted transition-colors hover:bg-subtle hover:text-fg"><X size={16} /></button>
          </div>
        </div>
        <div className="scroll-thin min-h-0 flex-1 overflow-y-auto p-4 sm:p-5">
          <SearchPanel autoFocus initialText={state.text} onOpenRecord={(moduleId, recordId) => { close(); showRecord(moduleId, recordId) }} />
        </div>
      </div>
    </div>,
    document.body,
  )
}
