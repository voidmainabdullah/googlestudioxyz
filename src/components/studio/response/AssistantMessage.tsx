import { RotateCcw } from 'lucide-react'
import type { Presentation } from '#/genius/present/contract'
import { ConversationalResponse } from './ConversationalResponse'
import { ExecutionResultCard } from './ExecutionResultCard'
import { ReportResponse } from './ReportResponse'
import { SummaryResponse } from './SummaryResponse'
import { Markdown } from '#/components/ui/ai-agent-response'
import { CopyButton } from './CopyButton'

/**
 * Picks the interface from the VALIDATED presentation type; with none (or an invalid one) it shows ordinary markdown. Nothing here
 * renders HTML: every field is text or the app's own safe markdown.
 */
export function AssistantMessage({ text, presentation, live, onStreamed, onRetry, onApprove, onCancel, busy }: {
  text: string; presentation?: Presentation; live?: boolean; onStreamed?: () => void; onRetry?: () => void; onApprove?: () => void; onCancel?: () => void; busy?: boolean
}) {
  const p = presentation
  const retry = onRetry && (
    <button type="button" onClick={onRetry} className="mt-1 inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-[12px] text-muted transition hover:bg-subtle hover:text-fg focus-visible:outline focus-visible:outline-2 focus-visible:outline-link" data-testid="retry-response"><RotateCcw size={12} aria-hidden="true" />Try again</button>
  )
  if (!p) return <><ConversationalResponse text={text} live={live} onStreamed={onStreamed} />{retry}</>
  switch (p.type) {
    case 'conversation': case 'answer': case 'explanation':
      return <><ConversationalResponse text={p.markdown} live={live} onStreamed={onStreamed} sources={p.sources} />{retry}</>
    case 'summary': return <SummaryResponse p={p} />
    case 'report': return <ReportResponse p={p} />
    case 'analysis': return <article className="group/msg max-w-[96%] space-y-2" data-testid="analysis-response"><h3 className="text-[16px] font-semibold">{p.title}</h3><Markdown text={p.markdown} /><div className="flex h-7 items-center"><CopyButton text={p.markdown} /></div></article>
    case 'execution_plan': case 'execution_result': return <ExecutionResultCard p={p} busy={busy} onApprove={onApprove} onCancel={onCancel} />
  }
}
