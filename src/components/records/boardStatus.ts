/** Board column tone: maps a status label onto the theme's status tokens (gray / blue / green) so it reads in light and dark. */
export type StatusTone = 'todo' | 'progress' | 'done'

const DONE = /\b(done|complete|completed|closed|won|resolved|shipped|finished|delivered|paid)\b/i
const PROGRESS = /(progress|doing|review|active|ongoing|started|working|negotiat|qualified|proposal|testing|blocked)/i
const NOT_STARTED = /not[\s_-]?started|to[\s_-]?do|backlog/i
const TODO = /(to[\s_-]?do|backlog|open|new|not[\s_-]?started|planned|lead|queued|pending|draft)/i

export function statusTone(label: string): StatusTone | undefined {
  if (DONE.test(label)) return 'done'
  if (NOT_STARTED.test(label)) return 'todo'
  if (PROGRESS.test(label)) return 'progress'
  if (TODO.test(label)) return 'todo'
  return undefined
}

/** tailwind classes for the pill header (token-based, so the active theme decides the actual colour) */
export const TONE_PILL: Record<StatusTone, string> = {
  todo: 'bg-st-todo-bg text-st-todo',
  progress: 'bg-st-progress-bg text-st-progress',
  done: 'bg-st-done-bg text-st-done',
}

export const TONE_DOT: Record<StatusTone, string> = {
  todo: 'bg-st-todo',
  progress: 'bg-st-progress',
  done: 'bg-st-done',
}

export type PriorityTone = 'urgent' | 'high' | 'medium' | 'low'

export function priorityTone(label: string): PriorityTone | undefined {
  if (/urgent|critical|p0/i.test(label)) return 'urgent'
  if (/high|p1/i.test(label)) return 'high'
  if (/medium|normal|p2/i.test(label)) return 'medium'
  if (/low|p3/i.test(label)) return 'low'
  return undefined
}

export const PRIORITY_CLASS: Record<PriorityTone, string> = {
  urgent: 'text-danger',
  high: 'text-warning',
  medium: 'text-link',
  low: 'text-muted',
}
