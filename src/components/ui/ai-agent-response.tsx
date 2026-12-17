import * as React from 'react'
import {
  Bot,
  Brain,
  CheckCheck,
  ChevronDown,
  ChevronRight,
  Copy,
  ExternalLink,
  FileDiff as FileDiffIcon,
  FilePen,
  FilePlus2,
  FileText,
  FolderSearch,
  Globe,
  ListChecks,
  Plug,
  Search,
  Terminal,
  Wrench,
  Info,
} from 'lucide-react'
import { cn } from '#/utils/id'

/*
 * Agent response primitives: the activity rail (a tree of tool chips hanging off one trunk), the thought-process block,
 * read / diff / terminal detail blocks, a small markdown renderer and a streaming text reveal. Colours come from the
 * GeniCRM tokens (text-fg, text-muted, bg-subtle, border-line, success / danger) so it follows the light and dark themes.
 *
 * `ThinkingState` runs in two modes:
 *  - autoplay (`autoPlay`, the default when `working` is not given): reveals the nodes one by one on timers;
 *  - controlled (`working` given): every node is shown, the active one is the first node whose status is `running` or
 *    `pending`, and the header shimmers while `working` is true. Use this mode for real tool events.
 */

const TOOL_GROUP_HEADER_HEIGHT = 26
const TOOL_TREE_ROW_HEIGHT = 32
const CHIPS_TOP_PAD = 2
const ACTIVITY_TRUNK_X = 12.5
const ACTIVITY_BEND_RADIUS = 6
const ACTIVITY_BRANCH_END_X = 28
const ACTIVITY_ICON_LEFT = 32
const ACTIVITY_ICON_SIZE = 16
const ACTIVITY_GUTTER_WIDTH = 48
const ACTIVITY_TEXT_GAP = 8
const OUTPUT_LINE_HEIGHT = 18
const OUTPUT_DETAIL_MAX_LINES = 24
const DIFF_DETAIL_MAX_LINES = 600
const ROW_STAGGER_MS = 65
const FIRST_ROW_DELAY_MS = 90
const SHIMMER_DURATION_MS = 3400
const FOLD_CLS = 'duration-[140ms] ease-[cubic-bezier(0.23,1,0.32,1)]'
const ICON_CLS = 'size-4 shrink-0 text-muted'

function singleLine(text: string): string {
  return text.split(/\s+/).filter(Boolean).join(' ')
}
function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`
}
function basename(path: string): string {
  return path.split(/[/\\]/).filter(Boolean).pop() ?? path
}

/* ═══════════════ Types (public API) ═══════════════ */
export type TraceNodeType = 'reasoning' | 'step' | 'search' | 'tool' | 'terminal' | 'diffs' | (string & {})
export type DetailLine = { text: string; tone?: 'add' | 'del' | 'ctx' | 'muted' | 'error' }
export interface ToolDefinition<TArgs = any, TResult = any> {
  name: string
  label?: string | ((args: TArgs) => string)
  icon?: any
  iconClassName?: string
  formatChip?: (args: TArgs, result?: TResult) => string
  monoChip?: boolean
  renderCustomContent?: (props: { args?: TArgs; result?: TResult; node: TraceNode<TArgs, TResult> }) => React.ReactNode
}
export type TraceNode<TArgs = any, TResult = any> = {
  id?: string
  type: TraceNodeType
  toolName?: string
  sentences?: string[]
  durationSeconds?: number
  primary?: string
  secondary?: string
  mono?: boolean
  icon?: any
  iconClassName?: string
  status?: 'pending' | 'running' | 'completed' | 'failed'
  args?: TArgs
  result?: TResult
  command?: string
  output?: string
  exitCode?: number
  durationMs?: number
  add?: number
  del?: number
  diffRows?: DiffRow[]
  diffFile?: string
  codeSnippet?: string
  /** code the agent read: a highlighted excerpt numbered from `lineStart` */
  code?: string
  lineStart?: number
  lineEnd?: number
  lang?: string
  details?: DetailLine[]
  sources?: { name: string; url?: string }[]
  renderContent?: () => React.ReactNode
}
export type AgentPhase = { trace: TraceNode[]; message?: string }
export type DiffRow = { old?: number | null; cur?: number | null; type: 'add' | 'del' | 'ctx' | 'hunk'; text: string }

type Call = { kind: string; name?: string; path?: string; command?: string; pattern?: string; url?: string; query?: string; label?: string; detail?: string; description?: string; [k: string]: unknown }

function nodeToCall(node: TraceNode): Call {
  if (node.type === 'reasoning') return { kind: 'thought', name: 'Thought process' }
  if (node.command || node.type === 'terminal' || node.type === 'command') return { kind: 'exec', command: node.command ?? node.primary ?? '' }
  if (node.diffRows) return { kind: 'patch', path: node.diffFile ?? (typeof node.secondary === 'string' ? node.secondary : undefined) }
  const a = (typeof node.args === 'object' && node.args ? node.args : {}) as Record<string, unknown>
  const path = (a.path ?? a.file ?? (typeof node.secondary === 'string' ? node.secondary : undefined)) as string | undefined
  const kindMap: Record<string, string> = {
    exec: 'exec', execute_command: 'exec', run: 'exec', read: 'read', read_file: 'read', write: 'write', write_file: 'write',
    edit: 'edit', edit_file: 'edit', patch: 'patch', apply_patch: 'patch', search: 'search', search_web: 'search', glob: 'glob',
    fetch: 'fetch', webfetch: 'fetch', web: 'web', websearch: 'web', todo: 'todo', mcp: 'mcp', agent: 'agent', task: 'agent',
  }
  const kind = node.toolName ? (kindMap[node.toolName] ?? 'tool') : 'tool'
  return { kind, name: node.toolName ?? node.primary ?? node.type, path, ...a }
}

function toolChipContent(call: Call): [string, string] {
  switch (call.kind) {
    case 'exec': return ['Run', singleLine(call.command ?? '')]
    case 'read': return ['Read', singleLine(call.path ?? '')]
    case 'write': return ['Write', singleLine(call.path ?? '')]
    case 'edit': return ['Edit', singleLine(call.path ?? '')]
    case 'patch': return ['Patch', singleLine(call.path ?? 'workspace')]
    case 'search': return ['Search', singleLine(call.path ? `${call.pattern ?? ''} in ${call.path}` : (call.pattern ?? ''))]
    case 'glob': return ['Glob', singleLine(call.pattern ?? call.path ?? '')]
    case 'fetch': return ['Fetch', singleLine(call.url ?? call.path ?? '')]
    case 'web': return ['Web', singleLine(call.query ?? '')]
    case 'mcp': return ['MCP', singleLine(call.label ?? call.name ?? '')]
    case 'agent': return ['Agent', singleLine(call.detail ?? call.description ?? '')]
    case 'thought': return ['Thought process', '']
    default: {
      const name = call.name ?? 'Tool'
      if (name === 'Agent' || name.startsWith('Agent: ')) return ['Agent', singleLine(name.replace(/^Agent:\s*/, ''))]
      if (name === 'Thought process') return ['Thought process', '']
      return ['Tool', singleLine(name)]
    }
  }
}

/** "ran 2 commands · edited 1 file · read 3 files" — built from the revealed rows only */
export function toolGroupSummary(tools: { call: Call; is_error: boolean }[]): string {
  let commands = 0, reads = 0, searches = 0, fetches = 0, failed = 0
  const edited: string[] = []
  for (const { call, is_error } of tools) {
    if (is_error) failed++
    switch (call.kind) {
      case 'exec': commands++; break
      case 'write':
      case 'edit':
        if (call.path && !edited.includes(call.path)) edited.push(call.path)
        break
      case 'patch': {
        const p = call.path ?? 'patch'
        if (!edited.includes(p)) edited.push(p)
        break
      }
      case 'read': reads++; break
      case 'search':
      case 'glob':
      case 'web': searches++; break
      case 'fetch': fetches++; break
    }
  }
  const segments: string[] = []
  if (commands > 0) segments.push(`ran ${plural(commands, 'command', 'commands')}`)
  if (edited.length > 0) segments.push(`edited ${plural(edited.length, 'file', 'files')}`)
  if (reads > 0) segments.push(`read ${plural(reads, 'file', 'files')}`)
  if (searches > 0) segments.push(`searched ${plural(searches, 'time', 'times')}`)
  if (fetches > 0) segments.push(`fetched ${plural(fetches, 'page', 'pages')}`)
  if (failed > 0) segments.push(`${failed} failed`)
  return segments.join(' · ')
}

function railIcon(call: Call, label: string) {
  if (label === 'Thought process') return <Brain className={ICON_CLS} aria-hidden="true" />
  switch (call.kind) {
    case 'exec': return <Terminal className={ICON_CLS} aria-hidden="true" />
    case 'read': return <FileText className={ICON_CLS} aria-hidden="true" />
    case 'patch': return <FileDiffIcon className={ICON_CLS} aria-hidden="true" />
    case 'write': return <FilePlus2 className={ICON_CLS} aria-hidden="true" />
    case 'edit': return <FilePen className={ICON_CLS} aria-hidden="true" />
    case 'search': return <Search className={ICON_CLS} aria-hidden="true" />
    case 'glob': return <FolderSearch className={ICON_CLS} aria-hidden="true" />
    case 'fetch':
    case 'web': return <Globe className={ICON_CLS} aria-hidden="true" />
    case 'todo': return <ListChecks className={ICON_CLS} aria-hidden="true" />
    case 'mcp': return <Plug className={ICON_CLS} aria-hidden="true" />
    case 'agent': return <Bot className={ICON_CLS} aria-hidden="true" />
    default: return <Wrench className={ICON_CLS} aria-hidden="true" />
  }
}

/** Trunk + elbow + branch in ONE svg, so every segment shares a pixel grid and the joints never show a half-pixel step. */
function ActivityRail({ hasPredecessor, continues, failed }: { hasPredecessor: boolean; continues: boolean; failed: boolean }) {
  const stroke = failed ? 'stroke-danger' : 'stroke-line-strong'
  const branchY = TOOL_TREE_ROW_HEIGHT / 2
  const bendY = branchY - ACTIVITY_BEND_RADIUS
  return (
    <svg aria-hidden="true" width={ACTIVITY_BRANCH_END_X} height={TOOL_TREE_ROW_HEIGHT} className="pointer-events-none absolute inset-y-0 left-0 h-full flex-none overflow-visible">
      <line x1={ACTIVITY_TRUNK_X} y1={hasPredecessor ? 0 : -10} x2={ACTIVITY_TRUNK_X} y2={bendY} strokeWidth={1} className={stroke} />
      <path d={`M${ACTIVITY_TRUNK_X} ${bendY} Q${ACTIVITY_TRUNK_X} ${branchY} ${ACTIVITY_TRUNK_X + ACTIVITY_BEND_RADIUS} ${branchY} H${ACTIVITY_BRANCH_END_X}`} fill="none" strokeWidth={1} className={stroke} />
      {continues && <line x1={ACTIVITY_TRUNK_X} y1={bendY} x2={ACTIVITY_TRUNK_X} y2="100%" strokeWidth={1} className={stroke} />}
    </svg>
  )
}

export const DEFAULT_TOOL_REGISTRY: Record<string, ToolDefinition> = {
  exec: { name: 'exec', label: 'Run', icon: Terminal },
  execute_command: { name: 'execute_command', label: 'Run', icon: Terminal },
  read: { name: 'read', label: 'Read', icon: FileText },
  read_file: { name: 'read_file', label: 'Read', icon: FileText },
  write: { name: 'write', label: 'Write', icon: FilePlus2 },
  write_file: { name: 'write_file', label: 'Write', icon: FilePlus2 },
  edit: { name: 'edit', label: 'Edit', icon: FilePen },
  edit_file: { name: 'edit_file', label: 'Edit', icon: FilePen },
  patch: { name: 'patch', label: 'Patch', icon: FileDiffIcon },
  search: { name: 'search', label: 'Search', icon: Search },
  search_web: { name: 'search_web', label: 'Search', icon: Search },
  glob: { name: 'glob', label: 'Glob', icon: FolderSearch },
  fetch: { name: 'fetch', label: 'Fetch', icon: Globe },
  web: { name: 'web', label: 'Web', icon: Globe },
  todo: { name: 'todo', label: 'Todo', icon: ListChecks },
  mcp: { name: 'mcp', label: 'MCP', icon: Plug },
  agent: { name: 'agent', label: 'Agent', icon: Bot },
  task: { name: 'task', label: 'Agent', icon: Bot },
}

/* ═══════════════ detail bodies ═══════════════ */
function MoreLinesRow({ count }: { count: number }) {
  return <div className="flex items-center text-[12px] text-muted" style={{ height: OUTPUT_LINE_HEIGHT }}>… {count} more lines</div>
}

function OutputDetail({ lines: raw }: { lines: string[] }) {
  const lines = [...raw]
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop()
  const truncatedBy = Math.max(0, lines.length - OUTPUT_DETAIL_MAX_LINES)
  const shown = lines.slice(0, OUTPUT_DETAIL_MAX_LINES)
  if (!shown.length) return null
  return (
    <div className="flex flex-col overflow-x-auto py-[6px] font-mono text-[12px] text-muted select-text">
      {shown.map((line, i) => <div key={i} className="whitespace-pre" style={{ height: OUTPUT_LINE_HEIGHT, lineHeight: `${OUTPUT_LINE_HEIGHT}px` }}>{line || ' '}</div>)}
      {truncatedBy > 0 && <MoreLinesRow count={truncatedBy} />}
    </div>
  )
}

function callBlockLines(node: TraceNode, call: Call): string[] {
  const args = (typeof node.args === 'object' && node.args ? node.args : {}) as Record<string, unknown>
  let text: string
  switch (call.kind) {
    case 'exec': text = call.command ?? ''; break
    case 'read':
    case 'edit': text = call.path ?? ''; break
    case 'write': text = args.content ? `${call.path}\n${String(args.content)}` : (call.path ?? ''); break
    case 'patch': text = call.path ?? 'workspace'; break
    case 'search': text = call.path ? `${call.pattern ?? ''} in ${call.path}` : (call.pattern ?? ''); break
    case 'glob': text = call.pattern ?? ''; break
    case 'fetch': text = args.prompt ? `${call.url ?? ''}\n${String(args.prompt)}` : (call.url ?? ''); break
    case 'web': text = call.query ?? ''; break
    case 'mcp':
    case 'tool': text = node.toolName && Object.keys(args).length ? JSON.stringify(args, null, 2) : ''; break
    default: text = node.secondary ?? ''
  }
  return text.split('\n').filter((l) => l.length)
}

export function PixelDotsLoader({ className }: { className?: string }) {
  const delays = Array.from({ length: 9 }, (_, i) => {
    const r = Math.floor(i / 3), c = i % 3
    return (c + Math.abs(r - 1)) * 90
  })
  return (
    <span aria-hidden="true" className={cn('grid shrink-0 grid-cols-[repeat(3,3px)] items-center gap-[1.5px]', className)}>
      {delays.map((delay, i) => <span key={i} className="size-[3px] rounded-full bg-fg/80 motion-reduce:animate-none" style={{ opacity: 0.2, animation: `agent-pixel-on 650ms cubic-bezier(0.23,1,0.32,1) ${delay}ms infinite` }} />)}
    </span>
  )
}

/* ═══════════════ syntax highlighting (read excerpts) ═══════════════ */
const TOKEN_RE =
  /(\/\/.*$|\/\*[\s\S]*?\*\/|#.*$)|("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`)|\b(const|let|var|function|return|if|else|for|of|in|while|do|break|continue|new|class|extends|implements|interface|type|enum|import|export|from|as|default|async|await|try|catch|finally|throw|switch|case|typeof|instanceof|void|delete|public|private|protected|readonly|static|get|set|super|this|null|undefined|true|false|fn|struct|impl|pub|use|mut|match|def|self|None|Some|Ok|Err)\b|(\b\d+(?:\.\d+)?\b)|(\b[A-Z][A-Za-z0-9_]*\b)|([a-zA-Z_$][\w$]*(?=\s*\())/gm

const TOKEN_CLS: Record<number, string> = {
  1: 'italic text-muted/60',
  2: 'text-success',
  3: 'text-link',
  4: 'text-warning',
  5: 'text-st-progress',
  6: 'text-primary',
}

/** Single-pass tokenizer for read excerpts: strings, comments, keywords, numbers, types and calls. Not a parser. */
export function highlightCode(code: string): React.ReactNode {
  const out: React.ReactNode[] = []
  let last = 0
  let m: RegExpExecArray | null
  let key = 0
  TOKEN_RE.lastIndex = 0
  while ((m = TOKEN_RE.exec(code)) !== null) {
    if (m.index > last) out.push(code.slice(last, m.index))
    const group = m.slice(1).findIndex((g) => g !== undefined) + 1
    out.push(<span key={key++} className={TOKEN_CLS[group]}>{m[0]}</span>)
    last = m.index + m[0].length
    if (m[0].length === 0) TOKEN_RE.lastIndex++
  }
  if (last < code.length) out.push(code.slice(last))
  return out
}

export function CodeBlock({ code, lineStart = 1, lang, className }: { code: string; lineStart?: number; lang?: string; className?: string }) {
  void lang
  const lines = code.replace(/\n+$/, '').split('\n')
  return (
    <div className={cn('overflow-hidden rounded-lg border border-line bg-surface font-mono text-[12px] select-text', className)}>
      <div className="max-h-[300px] overflow-auto py-1" style={{ lineHeight: `${OUTPUT_LINE_HEIGHT}px` }}>
        {lines.map((line, i) => (
          <div key={i} className="flex items-start hover:bg-subtle">
            <span className="w-11 shrink-0 pr-2.5 text-right text-[10.5px] text-muted-2 tabular-nums select-none">{lineStart + i}</span>
            <pre className="min-w-0 flex-1 pr-3 whitespace-pre text-fg/90">{highlightCode(line)}</pre>
          </div>
        ))}
      </div>
    </div>
  )
}

function CopyButton({ label, text }: { label: string; text: () => string }) {
  const [copied, setCopied] = React.useState(false)
  return (
    <button
      type="button"
      aria-label={label}
      onClick={() => {
        void navigator.clipboard?.writeText(text())
        setCopied(true)
        setTimeout(() => setCopied(false), 1500)
      }}
      className="rounded-sm p-0.5 text-muted transition-colors hover:text-fg active:scale-95"
    >
      {copied ? <CheckCheck className="size-3 text-success" /> : <Copy className="size-3" />}
    </button>
  )
}

export function TerminalCommand({ command, output, exitCode = 0, durationMs, isRunning = false, className }: { command: string; output?: string; exitCode?: number; durationMs?: number; isRunning?: boolean; className?: string }) {
  const lines = (output ?? '').split('\n')
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop()
  const truncatedBy = Math.max(0, lines.length - OUTPUT_DETAIL_MAX_LINES)
  return (
    <div className={cn('flex w-full flex-col overflow-hidden rounded-lg border border-line bg-surface font-mono text-[12px] select-text', className)}>
      <div className="flex items-center justify-between border-b border-line bg-subtle px-2.5 py-1">
        <div className="flex min-w-0 flex-1 items-center gap-2 text-[12px]">
          <Terminal className="size-3.5 shrink-0 text-muted" aria-hidden="true" />
          <span className="truncate text-fg/90">{command}</span>
        </div>
        <div className="ml-2 flex shrink-0 items-center gap-2 text-[11px]">
          {durationMs !== undefined && <span className="text-muted tabular-nums">{durationMs}ms</span>}
          {isRunning ? (
            <span className="inline-flex items-center gap-1 rounded-md bg-app px-1.5 py-0.5 text-muted"><span className="size-1.5 animate-pulse rounded-full bg-muted" />running</span>
          ) : exitCode === 0 ? (
            <span className="rounded-md bg-success/10 px-1.5 py-0.5 font-medium text-success tabular-nums">exit 0</span>
          ) : (
            <span className="rounded-md bg-danger/10 px-1.5 py-0.5 font-medium text-danger tabular-nums">exit {exitCode}</span>
          )}
          <CopyButton label="Copy command" text={() => (output ? `$ ${command}\n\n${output}` : `$ ${command}`)} />
        </div>
      </div>
      {lines.length > 0 && (
        <div className="overflow-x-auto px-2.5 py-[6px] text-[12px] text-muted">
          <pre className="font-mono whitespace-pre">
            {lines.slice(0, OUTPUT_DETAIL_MAX_LINES).map((l, i) => <div key={i} style={{ height: OUTPUT_LINE_HEIGHT, lineHeight: `${OUTPUT_LINE_HEIGHT}px` }}>{l || ' '}</div>)}
            {truncatedBy > 0 && <MoreLinesRow count={truncatedBy} />}
          </pre>
        </div>
      )}
    </div>
  )
}

export function FileDiff({ file, rows = [], className }: { file: string; rows: DiffRow[]; className?: string }) {
  const added = rows.filter((r) => r.type === 'add').length
  const removed = rows.filter((r) => r.type === 'del').length
  return (
    <div className={cn('flex w-full flex-col overflow-hidden rounded-lg border border-line bg-surface font-mono text-[11.5px] select-text', className)}>
      <div className="flex items-center justify-between border-b border-line bg-subtle px-2.5 py-1 text-[12px]">
        <span className="truncate text-fg/90">{file}</span>
        <div className="ml-2 flex shrink-0 items-center gap-2">
          <span className="flex gap-1.5 font-semibold tabular-nums">
            {added > 0 && <span className="text-success">+{added}</span>}
            {removed > 0 && <span className="text-danger">−{removed}</span>}
          </span>
          <CopyButton label="Copy diff" text={() => rows.map((r) => `${r.type === 'add' ? '+' : r.type === 'del' ? '-' : ' '} ${r.text}`).join('\n')} />
        </div>
      </div>
      <div className="relative flex flex-col overflow-x-auto py-1" style={{ lineHeight: `${OUTPUT_LINE_HEIGHT}px` }}>
        <span aria-hidden="true" className="pointer-events-none absolute top-0 bottom-0 left-[70px] z-[1] w-px bg-line" />
        {rows.slice(0, DIFF_DETAIL_MAX_LINES).map((r, i) =>
          r.type === 'hunk' ? (
            <div key={i} className="px-3 text-[11px] text-muted-2">{r.text}</div>
          ) : (
            <div key={i} className={cn('relative grid grid-cols-[34px_34px_20px_1fr] items-stretch', r.type === 'add' && 'bg-success/10', r.type === 'del' && 'bg-danger/10')}>
              {r.type === 'add' && <span aria-hidden="true" className="absolute top-0 bottom-0 left-0 w-[3px] bg-success" />}
              {r.type === 'del' && <span aria-hidden="true" className="absolute top-0 bottom-0 left-0 w-[3px] bg-danger" />}
              <span className={cn('pr-2 text-right text-[10.5px] tabular-nums select-none', r.type === 'del' ? 'font-semibold text-danger' : 'text-muted-2')}>{r.old ?? ''}</span>
              <span className={cn('pr-2 text-right text-[10.5px] tabular-nums select-none', r.type === 'add' ? 'font-semibold text-success' : 'text-muted-2')}>{r.cur ?? ''}</span>
              <span className={cn('text-center text-[11px] font-bold select-none', r.type === 'add' && 'text-success', r.type === 'del' && 'text-danger')}>{r.type === 'add' ? '+' : r.type === 'del' ? '−' : ''}</span>
              <code className={cn('pr-3 pl-1 whitespace-pre', r.type === 'ctx' ? 'text-muted' : 'text-fg/90')}>{r.text}</code>
            </div>
          ),
        )}
        {rows.length > DIFF_DETAIL_MAX_LINES && <div className="px-3 text-muted">… {rows.length - DIFF_DETAIL_MAX_LINES} more lines</div>}
      </div>
    </div>
  )
}

/** Reveals `text` a few characters at a time (a presentation of text that already exists; it never invents content). */
export function StreamingText({ text, speed = 18, chunkSize = 2, className, onComplete, ...props }: React.HTMLAttributes<HTMLDivElement> & { text: string; speed?: number; chunkSize?: number; onComplete?: () => void }) {
  const [shown, setShown] = React.useState('')
  const onCompleteRef = React.useRef(onComplete)
  onCompleteRef.current = onComplete
  React.useEffect(() => {
    if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      setShown(text)
      onCompleteRef.current?.()
      return
    }
    let i = chunkSize
    setShown(text.slice(0, chunkSize))
    if (i >= text.length) {
      onCompleteRef.current?.()
      return
    }
    const id = setInterval(() => {
      i += chunkSize
      setShown(text.slice(0, i))
      if (i >= text.length) {
        clearInterval(id)
        onCompleteRef.current?.()
      }
    }, speed)
    return () => clearInterval(id)
  }, [text, speed, chunkSize])
  return (
    <div aria-live="polite" aria-atomic="true" className={cn('font-sans text-[14px] leading-[22px] text-pretty text-fg/90 select-text', className)} {...props}>
      <Markdown text={shown} />
    </div>
  )
}

/* ═══════════════ Markdown ═══════════════
 * Paragraphs, #/##/### headings, `- ` / `1. ` lists, > quotes, ``` fences, and inline code / bold / italic / strike / links. */
const INLINE_RE = /(`[^`]+`)|(\*\*[^*]+\*\*)|(\*[^*\n]+\*)|(~~[^~]+~~)|(\[[^\]]+\]\([^)\s]+\))/g
const SAFE_URL = /^(https?:|mailto:|\/(?!\/)|#)/i

function renderInline(text: string, small = false): React.ReactNode[] {
  const out: React.ReactNode[] = []
  let last = 0
  let key = 0
  let m: RegExpExecArray | null
  const re = new RegExp(INLINE_RE.source, 'g')
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) out.push(text.slice(last, m.index))
    const [, code, bold, italic, strike, link] = m
    if (code) out.push(<code key={key++} className={cn('rounded-sm bg-subtle px-1 py-px font-mono', small ? 'text-[11px] text-muted' : 'text-[12.5px] text-fg/90')}>{code.slice(1, -1)}</code>)
    else if (bold) out.push(<strong key={key++} className={cn('font-semibold', small ? 'text-fg/80' : 'text-fg')}>{bold.slice(2, -2)}</strong>)
    else if (italic) out.push(<em key={key++}>{italic.slice(1, -1)}</em>)
    else if (strike) out.push(<s key={key++} className="opacity-70">{strike.slice(2, -2)}</s>)
    else if (link) {
      const lm = link.match(/^\[([^\]]+)\]\(([^)\s]+)\)$/)
      if (lm && SAFE_URL.test(lm[2])) out.push(<a key={key++} href={lm[2]} target="_blank" rel="noopener noreferrer" className="underline decoration-fg/30 underline-offset-2 transition-colors hover:decoration-fg/70">{lm[1]}</a>)
      else if (lm) out.push(lm[1])
    }
    last = m.index + m[0].length
    if (m[0].length === 0) re.lastIndex++
  }
  if (last < text.length) out.push(text.slice(last))
  return out
}

export type MdBlock =
  | { kind: 'p'; text: string }
  | { kind: 'h'; level: number; text: string }
  | { kind: 'code'; text: string; lang?: string }
  | { kind: 'quote'; text: string }
  | { kind: 'ul' | 'ol'; items: string[]; /** a nested list under item i, when there is one */ subs: (MdBlock | null)[] }
  | { kind: 'table'; head: string[]; rows: string[][]; align: ('left' | 'right' | 'center')[] }
  | { kind: 'hr' }

const splitRow = (l: string) => l.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim())
const SEP_ROW = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?\s*$/
const LI = /^(\s*)([-*]|\d+[.)])\s+(.*)$/
const indentOf = (l: string) => l.match(/^\s*/)![0].replace(/\t/g, '  ').length

/** Parses the markdown subset Genius writes: headings, paragraphs, nested lists, quotes, fences, tables and rules. Never produces HTML. */
export function parseBlocks(src: string): MdBlock[] {
  const lines = src.split('\n')
  const blocks: MdBlock[] = []
  let para: string[] = []
  const flush = () => {
    if (para.length) {
      blocks.push({ kind: 'p', text: para.join('\n') })
      para = []
    }
  }
  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    const fence = line.match(/^```\s*([\w+-]*)\s*$/)
    if (fence) {
      flush()
      const buf: string[] = []
      i++
      while (i < lines.length && !/^```/.test(lines[i])) buf.push(lines[i++])
      i++
      blocks.push({ kind: 'code', text: buf.join('\n'), lang: fence[1] || undefined })
      continue
    }
    const h = line.match(/^(#{1,6})\s+(.*)$/)
    if (h) { flush(); blocks.push({ kind: 'h', level: h[1].length, text: h[2] }); i++; continue }
    if (/^\s*([-*_])\1{2,}\s*$/.test(line)) { flush(); blocks.push({ kind: 'hr' }); i++; continue }
    if (/^>\s?/.test(line)) {
      flush()
      const buf: string[] = []
      while (i < lines.length && /^>\s?/.test(lines[i])) buf.push(lines[i++].replace(/^>\s?/, ''))
      blocks.push({ kind: 'quote', text: buf.join('\n') })
      continue
    }
    if (line.includes('|') && i + 1 < lines.length && SEP_ROW.test(lines[i + 1])) {
      flush()
      const head = splitRow(line)
      const align = splitRow(lines[i + 1]).map((c) => (/^:-+:$/.test(c) ? 'center' : /-:$/.test(c) ? 'right' : 'left') as 'left' | 'right' | 'center')
      const rows: string[][] = []
      i += 2
      while (i < lines.length && lines[i].includes('|') && lines[i].trim() !== '') rows.push(splitRow(lines[i++]))
      blocks.push({ kind: 'table', head, rows, align })
      continue
    }
    const li = line.match(LI)
    if (li) {
      flush()
      const base = indentOf(line)
      const ordered = /\d/.test(li[2])
      const items: string[] = []
      const subs: (MdBlock | null)[] = []
      while (i < lines.length) {
        const m = lines[i].match(LI)
        if (!m || indentOf(lines[i]) < base) break
        if (indentOf(lines[i]) > base) {
          // a deeper list belongs to the item above it
          const sub: string[] = []
          while (i < lines.length && (lines[i].match(LI) ? indentOf(lines[i]) > base : lines[i].trim() !== '' && indentOf(lines[i]) > base)) sub.push(lines[i++])
          const nested = parseBlocks(sub.join('\n'))
          if (items.length) subs[items.length - 1] = nested[0] ?? null
          continue
        }
        if (/\d/.test(m[2]) !== ordered) break
        items.push(m[3])
        subs.push(null)
        i++
      }
      blocks.push({ kind: ordered ? 'ol' : 'ul', items, subs })
      continue
    }
    if (line.trim() === '') { flush(); i++; continue }
    para.push(line)
    i++
  }
  flush()
  return blocks
}

const H_CLS = [
  '',
  'mt-1 text-[20px] leading-[28px] font-semibold tracking-[-0.01em] text-fg',
  'mt-2 text-[17px] leading-[26px] font-semibold tracking-[-0.005em] text-fg',
  'mt-1 text-[15px] leading-[24px] font-semibold text-fg',
  'mt-1 text-[13px] leading-[20px] font-semibold uppercase tracking-wide text-muted',
  'text-[13px] leading-[20px] font-semibold text-muted',
  'text-[13px] leading-[20px] font-medium text-muted',
]

function MdCode({ code, lang }: { code: string; lang?: string }) {
  const lines = code.replace(/\n+$/, '').split('\n')
  const numbered = lines.length > 8
  return (
    <div className="overflow-hidden rounded-lg border border-line bg-subtle/40 font-mono text-[12.5px] select-text">
      <div className="flex items-center justify-between border-b border-line bg-subtle/60 px-3 py-1 text-[11px] text-muted">
        <span className="uppercase tracking-wide">{lang || 'text'}</span>
        <CopyButton label="Copy code" text={() => code.replace(/\n+$/, '')} />
      </div>
      <div className="max-h-[320px] overflow-auto py-2 leading-[20px]" tabIndex={0} role="region" aria-label="Code">
        {lines.map((line, i) => (
          <div key={i} className="flex items-start">
            {numbered && <span className="w-10 shrink-0 pr-2 text-right text-[11px] text-muted-2 tabular-nums select-none">{i + 1}</span>}
            <pre className={cn('min-w-0 flex-1 pr-3 whitespace-pre text-fg/90', !numbered && 'pl-3')}>{highlightCode(line)}</pre>
          </div>
        ))}
      </div>
    </div>
  )
}

function MdList({ b, depth = 0 }: { b: Extract<MdBlock, { kind: 'ul' | 'ol' }>; depth?: number }) {
  const ordered = b.kind === 'ol'
  return (
    <ul className={cn('flex flex-col gap-1.5', depth > 0 && 'mt-1.5 ml-1')} role="list">
      {b.items.map((it, j) => {
        const sub = b.subs[j]
        return (
          <li key={j} className="flex gap-2.5">
            {ordered
              ? <span aria-hidden="true" className="w-5 shrink-0 text-right text-[13px] leading-[inherit] text-muted tabular-nums select-none">{j + 1}.</span>
              : <span aria-hidden="true" className={cn('mt-[0.62em] size-[5px] shrink-0 rounded-full select-none', depth > 0 ? 'border border-muted' : 'bg-muted')} />}
            <span className="min-w-0 flex-1">
              {renderInline(it)}
              {sub && (sub.kind === 'ul' || sub.kind === 'ol') && <MdList b={sub} depth={depth + 1} />}
            </span>
          </li>
        )
      })}
    </ul>
  )
}

function MdBlocks({ blocks }: { blocks: MdBlock[] }) {
  return (
    <>
      {blocks.map((b, i) => {
        switch (b.kind) {
          case 'h': return <p key={i} role="heading" aria-level={Math.min(6, b.level + 2)} className={H_CLS[Math.min(6, b.level)]}>{renderInline(b.text)}</p>
          case 'code': return <MdCode key={i} code={b.text} lang={b.lang} />
          case 'hr': return <hr key={i} className="my-1 border-line" />
          case 'quote':
            return (
              <blockquote key={i} className="flex gap-2.5 rounded-lg border border-line bg-subtle/50 px-3 py-2.5 text-[14px] leading-[22px] text-fg/80">
                <Info aria-hidden="true" className="mt-[3px] size-[14px] shrink-0 text-link" />
                <div className="min-w-0 flex-1"><MdBlocks blocks={parseBlocks(b.text)} /></div>
              </blockquote>
            )
          case 'ul': case 'ol': return <MdList key={i} b={b} />
          case 'table':
            return (
              <div key={i} className="max-w-full overflow-x-auto rounded-lg border border-line" tabIndex={0} role="region" aria-label="Table">
                <table className="w-full min-w-max border-collapse text-left text-[13px] leading-[20px]">
                  <thead className="bg-subtle/60"><tr>{b.head.map((c, j) => <th key={j} scope="col" style={{ textAlign: b.align[j] }} className="whitespace-nowrap px-3 py-2 text-[12px] font-semibold text-muted">{renderInline(c)}</th>)}</tr></thead>
                  <tbody>{b.rows.map((r, j) => <tr key={j} className="border-t border-line transition-colors hover:bg-subtle/40">{r.map((c, k) => <td key={k} style={{ textAlign: b.align[k] }} className="px-3 py-2 align-top tabular-nums">{renderInline(c)}</td>)}</tr>)}</tbody>
                </table>
              </div>
            )
          default: return <p key={i} className="whitespace-pre-line text-pretty">{renderInline(b.text)}</p>
        }
      })}
    </>
  )
}

export function Markdown({ text, className }: { text: string; className?: string }) {
  const blocks = React.useMemo(() => parseBlocks(text), [text])
  return (
    <div className={cn('flex flex-col gap-3.5 font-sans text-[14.5px] leading-[24px] text-fg/90 [overflow-wrap:anywhere]', className)}>
      <MdBlocks blocks={blocks} />
    </div>
  )
}

/* ═══════════════ Thought chip ═══════════════ */
const THOUGHT_MAX_H = 184
const THOUGHT_FADE = 18

export function NestedReasoningBlock({ sentences, delays, isActive, isFinished, durationSeconds = 4.2, onFinished, first, last, autoReveal = true }: {
  sentences: string[]
  delays?: number[]
  isActive: boolean
  isFinished: boolean
  durationSeconds?: number
  onFinished?: () => void
  first: boolean
  last: boolean
  /** reveal sentences on timers while active (demo playback); off for live traces, where sentences are shown as they exist */
  autoReveal?: boolean
}) {
  const [revealed, setRevealed] = React.useState(isFinished || !autoReveal ? sentences.length : 0)
  const [manualOpen, setManualOpen] = React.useState(false)
  const [fade, setFade] = React.useState({ top: false, bottom: true })
  const viewportRef = React.useRef<HTMLDivElement>(null)
  const onFinishedRef = React.useRef(onFinished)
  onFinishedRef.current = onFinished

  const contentRef = React.useRef<HTMLDivElement>(null)
  const [contentH, setContentH] = React.useState(0)
  React.useEffect(() => {
    const el = contentRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const measure = () => setContentH(el.offsetHeight)
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  React.useEffect(() => {
    if (!autoReveal || !isActive || isFinished) return
    const cadence = delays || sentences.map(() => 1800 + Math.floor(Math.random() * 400))
    let cumulative = 0
    const timers: ReturnType<typeof setTimeout>[] = []
    cadence.forEach((delay, idx) => {
      cumulative += delay
      timers.push(setTimeout(() => setRevealed(idx + 1), cumulative))
    })
    timers.push(setTimeout(() => onFinishedRef.current?.(), cumulative + 600))
    return () => timers.forEach(clearTimeout)
  }, [autoReveal, isActive, isFinished, delays, sentences])

  const [liveSecs, setLiveSecs] = React.useState(0)
  React.useEffect(() => {
    if (!isActive || isFinished) return
    const start = Date.now()
    const t = setInterval(() => setLiveSecs((Date.now() - start) / 1000), 100)
    return () => clearInterval(t)
  }, [isActive, isFinished])
  const shownSecs = isFinished ? (liveSecs > 0 ? liveSecs : durationSeconds) : liveSecs

  const open = isFinished ? manualOpen : true
  const count = isFinished || !autoReveal ? sentences.length : revealed
  const capped = contentH > THOUGHT_MAX_H
  const scrollable = isFinished && manualOpen
  React.useEffect(() => {
    const el = viewportRef.current
    if (!scrollable || !el) return
    el.scrollTop = el.scrollHeight
    setFade({ top: true, bottom: false })
  }, [scrollable])
  const translate = scrollable ? 0 : capped ? THOUGHT_MAX_H - THOUGHT_FADE - contentH : 0
  const mask = capped
    ? `linear-gradient(to bottom, transparent 0, #000 ${scrollable && fade.top ? THOUGHT_FADE : 0}px, #000 calc(100% - ${scrollable && fade.bottom ? THOUGHT_FADE : 0}px), transparent 100%)`
    : 'none'
  const hasBody = sentences.length > 0

  return (
    <ToolChipRow
      first={first}
      last={last}
      failed={false}
      label="Thought process"
      labelSuffix={Number.isFinite(shownSecs) && (isActive || shownSecs > 0) ? <span className="font-mono text-[11px] text-muted-2 tabular-nums">{shownSecs.toFixed(1)}s</span> : undefined}
      icon={<Brain className={ICON_CLS} aria-hidden="true" />}
      isActive={isActive}
      expandable={hasBody}
      open={hasBody && open}
      onToggle={hasBody ? () => isFinished && setManualOpen((v) => !v) : undefined}
      bodyPadLeft={ACTIVITY_ICON_LEFT + ACTIVITY_ICON_SIZE}
      body={
        <div className="py-1 pl-3">
          <div
            ref={viewportRef}
            onScroll={scrollable ? () => {
              const el = viewportRef.current
              if (!el) return
              setFade({ top: el.scrollTop > 1, bottom: el.scrollTop + el.clientHeight < el.scrollHeight - 1 })
            } : undefined}
            className={cn('overflow-hidden pr-1', scrollable && 'overflow-y-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden')}
            style={{ height: capped ? THOUGHT_MAX_H : undefined, WebkitMaskImage: mask, maskImage: mask }}
          >
            <div ref={contentRef} className="flex flex-col gap-1 transition-transform duration-300 will-change-transform" style={{ transform: `translateY(${translate}px)` }}>
              {sentences.slice(0, count).map((line, i) => (
                <p key={i} className="m-0 text-[12.5px] leading-[20px] tracking-normal text-pretty text-muted" style={{ animation: 'agent-fade 250ms cubic-bezier(0.23,1,0.32,1) both' }}>{renderInline(line, true)}</p>
              ))}
            </div>
          </div>
        </div>
      }
    />
  )
}

/* ═══════════════ the rail chip row ═══════════════ */
function ToolChipRow({ first, last, failed, label, labelSuffix, icon, detail, fileBadgeName, monoDetail, isActive, expandable, open, onToggle, body, extraTrail, index, bodyPadLeft = ACTIVITY_GUTTER_WIDTH + ACTIVITY_TEXT_GAP, commandPill }: {
  first: boolean
  last: boolean
  failed: boolean
  label: string
  labelSuffix?: React.ReactNode
  icon: React.ReactNode
  detail?: string
  fileBadgeName?: string
  monoDetail?: boolean
  isActive?: boolean
  expandable?: boolean
  open?: boolean
  onToggle?: () => void
  body?: React.ReactNode
  extraTrail?: React.ReactNode
  index?: number
  bodyPadLeft?: number
  commandPill?: string
}) {
  const failedCls = failed ? 'text-danger' : 'text-muted'
  return (
    <div className="relative flex w-full flex-col" style={{ animation: 'agent-row-in 360ms cubic-bezier(0.16,1,0.3,1) both', animationDelay: `${FIRST_ROW_DELAY_MS + (index ?? 0) * ROW_STAGGER_MS}ms` }}>
      <ActivityRail hasPredecessor={!first} continues={!last || !!open} failed={failed} />
      <span className={cn('absolute z-[1] flex items-center justify-center', failed && 'text-danger')} style={{ left: ACTIVITY_ICON_LEFT, top: TOOL_TREE_ROW_HEIGHT / 2 - ACTIVITY_ICON_SIZE / 2, width: ACTIVITY_ICON_SIZE, height: ACTIVITY_ICON_SIZE }}>
        {isActive ? <span aria-hidden="true" className="size-3.5 animate-spin rounded-full border-[1.5px] border-muted/30 border-t-fg/70" /> : icon}
      </span>
      <div className="flex min-w-0 flex-1 flex-col" style={{ marginLeft: ACTIVITY_GUTTER_WIDTH + ACTIVITY_TEXT_GAP }}>
        <button
          type="button"
          disabled={!expandable && !onToggle}
          aria-expanded={expandable ? open : undefined}
          onClick={onToggle}
          className={cn('group/chip flex w-full items-center gap-2 text-left', expandable || onToggle ? 'cursor-pointer active:scale-[0.995]' : 'cursor-default')}
          style={{ height: TOOL_TREE_ROW_HEIGHT }}
        >
          <span className={cn('flex h-[18px] shrink-0 items-center text-[12px] leading-[18px] font-medium tracking-tight transition-colors', failedCls, (expandable || onToggle) && !failed && 'group-hover/chip:text-fg')}>
            {label}
            {labelSuffix && <span className="ml-1.5">{labelSuffix}</span>}
          </span>
          {fileBadgeName ? (
            <span className="flex h-[22px] max-w-[55%] min-w-0 shrink items-center gap-1.5 overflow-hidden rounded-[5px] bg-subtle pr-1.5 pl-px text-[12px] text-fg/85 transition-colors group-hover/chip:bg-line">
              <span className="flex size-5 shrink-0 items-center justify-center rounded-[4px] bg-app"><FileText className="size-3.5 text-muted" aria-hidden="true" /></span>
              <span className="truncate">{fileBadgeName}</span>
            </span>
          ) : commandPill ? (
            <span className="inline-flex h-[22px] max-w-[55%] min-w-0 shrink items-center overflow-hidden rounded-[5px] bg-subtle px-2 font-mono text-[11.5px] text-fg/85 transition-colors group-hover/chip:bg-line"><span className="truncate">{commandPill}</span></span>
          ) : detail ? (
            <span className={cn('max-w-[55%] min-w-0 shrink truncate text-[12px] leading-[18px] text-fg/85', monoDetail && 'font-mono')}>{detail}</span>
          ) : null}
          {extraTrail}
          {expandable && (
            <span className="flex size-[18px] shrink-0 items-center justify-center text-muted opacity-0 transition-opacity duration-150 group-hover/chip:opacity-100 group-focus-visible/chip:opacity-100">
              {open ? <ChevronDown className="size-3" aria-hidden="true" /> : <ChevronRight className="size-3" aria-hidden="true" />}
            </span>
          )}
        </button>
      </div>
      {expandable && (
        <div className={cn('grid transition-[grid-template-rows,opacity]', FOLD_CLS, open ? 'grid-rows-[1fr] opacity-100' : 'pointer-events-none grid-rows-[0fr] opacity-0')}>
          <div className="min-h-0 overflow-hidden">
            <div style={{ paddingLeft: bodyPadLeft }}>
              <div className="h-px" />
              <div className="flex min-w-0 flex-col">{body}</div>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

/* ═══════════════ one node → one rail chip ═══════════════ */
function TracePillRow({ node, isActive, toolRegistry = DEFAULT_TOOL_REGISTRY, first, last, index }: { node: TraceNode; isActive: boolean; toolRegistry?: Record<string, ToolDefinition>; first: boolean; last: boolean; index: number }) {
  const [open, setOpen] = React.useState(false)
  const def = node.toolName ? toolRegistry[node.toolName] : undefined
  const call = nodeToCall(node)
  const [chipLabel, chipDetail] = toolChipContent(call)
  const defLabel = typeof def?.label === 'function' ? def.label(node.args) : def?.label
  const label = node.primary || (call.kind === 'tool' && defLabel ? defLabel : chipLabel)
  const isCmd = Boolean(node.command || node.type === 'terminal' || node.type === 'command')
  const failed = node.status === 'failed' || (node.exitCode !== undefined && node.exitCode > 0)
  const filePath = call.kind === 'read' || call.kind === 'write' || call.kind === 'edit' || call.kind === 'patch' ? call.path : undefined
  const formatted = def?.formatChip ? def.formatChip(node.args, node.result) : undefined
  const detailText = node.secondary ?? formatted ?? (isCmd ? undefined : chipDetail || (typeof node.args === 'string' ? node.args : undefined))
  const commandPill = isCmd && node.command ? singleLine(node.command.split('\n')[0] ?? '') : undefined
  const invocationLines = callBlockLines(node, call)
  const custom = node.renderContent ? node.renderContent() : def?.renderCustomContent ? def.renderCustomContent({ args: node.args, result: node.result, node }) : null
  const hasBody = Boolean(custom || (isCmd && (node.command || node.output)) || node.diffRows || node.code || node.codeSnippet || node.details?.length || node.sources?.length || invocationLines.length)
  const iconSrc = node.icon ?? def?.icon
  const iconCls = cn(ICON_CLS, node.iconClassName ?? def?.iconClassName)
  const icon = React.isValidElement(iconSrc) ? iconSrc : iconSrc && (typeof iconSrc === 'function' || typeof iconSrc === 'object') ? React.createElement(iconSrc, { className: iconCls, 'aria-hidden': true }) : railIcon(call, chipLabel)

  return (
    <ToolChipRow
      first={first}
      last={last}
      failed={failed}
      index={index}
      label={label}
      icon={icon}
      detail={filePath || commandPill ? undefined : detailText}
      fileBadgeName={filePath ? basename(filePath) : undefined}
      commandPill={commandPill}
      monoDetail={node.mono ?? (isCmd || def?.monoChip)}
      isActive={isActive}
      expandable={hasBody}
      open={open}
      onToggle={hasBody ? () => setOpen((v) => !v) : undefined}
      extraTrail={node.add !== undefined || node.del !== undefined ? (
        <span className="flex shrink-0 items-center gap-1 font-mono text-[11px] font-medium tabular-nums">
          {node.add ? <span className="text-success">+{node.add}</span> : null}
          {node.del ? <span className="text-danger">−{node.del}</span> : null}
        </span>
      ) : undefined}
      body={
        <>
          {custom}
          {!custom && node.code && !isCmd && <div className="py-1"><CodeBlock code={node.code} lineStart={node.lineStart ?? 1} lang={node.lang} /></div>}
          {!custom && !node.diffRows && !node.code && invocationLines.length > 0 && !isCmd && <OutputDetail lines={invocationLines} />}
          {!custom && isCmd && node.command && <div className="py-1"><TerminalCommand command={node.command} output={node.output} exitCode={node.exitCode ?? 0} durationMs={node.durationMs} isRunning={isActive} /></div>}
          {node.diffRows && <div className="py-1"><FileDiff file={node.diffFile || (typeof node.secondary === 'string' ? node.secondary : 'patch')} rows={node.diffRows} /></div>}
          {!isCmd && !node.diffRows && !node.code && node.codeSnippet && <OutputDetail lines={node.codeSnippet.split('\n')} />}
          {!isCmd && node.details && node.details.length > 0 && (
            <div className="flex flex-col py-[6px] font-mono text-[12px]">
              {node.details.map((line, i) => (
                <div key={i} className={cn('whitespace-pre-wrap', line.tone === 'add' && 'text-success', line.tone === 'del' && 'text-danger', line.tone === 'error' && 'font-medium text-danger', (!line.tone || line.tone === 'muted' || line.tone === 'ctx') && 'text-muted')} style={{ minHeight: OUTPUT_LINE_HEIGHT, lineHeight: `${OUTPUT_LINE_HEIGHT}px` }}>{line.text}</div>
              ))}
            </div>
          )}
          {node.sources && node.sources.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 py-1">
              {node.sources.map((src, i) => (
                <a key={i} href={src.url && SAFE_URL.test(src.url) ? src.url : '#'} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 rounded-full border border-line bg-app px-2.5 py-0.5 text-[11px] text-muted transition-colors hover:border-line-strong hover:text-fg">
                  <Globe className="size-2.5 opacity-70" aria-hidden="true" />
                  <span>{src.name}</span>
                  <ExternalLink className="size-2.5 opacity-50" aria-hidden="true" />
                </a>
              ))}
            </div>
          )}
        </>
      }
    />
  )
}

/* ═══════════════ ThinkingState — group header + rail tree ═══════════════ */
export interface ThinkingStateProps extends React.HTMLAttributes<HTMLDivElement> {
  nodes?: TraceNode[]
  tools?: Record<string, ToolDefinition>
  autoPlay?: boolean
  /** controlled mode: the group is live while true; node statuses decide which row is active */
  working?: boolean
  defaultExpanded?: boolean
  workingLabel?: string
  onSettled?: () => void
}

const isLiveStatus = (n: TraceNode) => n.status === 'running' || n.status === 'pending'

export const ThinkingState = React.forwardRef<HTMLDivElement, ThinkingStateProps>(({ nodes = [], tools = DEFAULT_TOOL_REGISTRY, autoPlay: autoPlayProp, working, defaultExpanded, workingLabel, onSettled, className, style, ...props }, ref) => {
  const controlled = working !== undefined
  const autoPlay = controlled ? false : (autoPlayProp ?? true)
  const total = nodes.length
  const [playIndex, setPlayIndex] = React.useState(autoPlay ? 0 : total)
  const [playWorking, setPlayWorking] = React.useState(autoPlay)
  const [manualExpanded, setManualExpanded] = React.useState<boolean | null>(defaultExpanded ?? null)
  const onSettledRef = React.useRef(onSettled)
  onSettledRef.current = onSettled

  const liveIndex = controlled ? nodes.findIndex(isLiveStatus) : -1
  const activeIndex = controlled ? (working ? (liveIndex >= 0 ? liveIndex : total) : total) : playIndex
  const isWorking = controlled ? !!working : playWorking

  const advanceStep = React.useCallback(() => {
    if (controlled) return
    setPlayIndex((prev) => {
      const next = prev + 1
      if (next >= total) setPlayWorking(false)
      return next
    })
  }, [total, controlled])

  React.useEffect(() => {
    if (!autoPlay || !playWorking || playIndex >= total) return
    if (nodes[playIndex]?.type === 'reasoning') return
    const delay = ['tool', 'terminal'].includes(nodes[playIndex]?.type ?? '') ? 2200 : nodes[playIndex]?.type === 'search' ? 2400 : 1700
    const timer = setTimeout(advanceStep, delay)
    return () => clearTimeout(timer)
  }, [playIndex, autoPlay, playWorking, total, nodes, advanceStep])

  const wasWorking = React.useRef(isWorking)
  React.useEffect(() => {
    if (wasWorking.current && !isWorking) onSettledRef.current?.()
    wasWorking.current = isWorking
  }, [isWorking])

  const shownCount = controlled ? total : Math.min(activeIndex + 1, total)
  const summary = React.useMemo(
    () => toolGroupSummary(nodes.slice(0, shownCount).map((n) => ({ call: nodeToCall(n), is_error: n.status === 'failed' || (n.exitCode ?? 0) > 0 }))),
    [nodes, shownCount],
  )
  const activeType = nodes[Math.min(activeIndex, total - 1)]?.type
  const hasThought = nodes.some((n) => n.type === 'reasoning')
  const title = workingLabel ?? (summary || (isWorking ? (activeType === 'reasoning' ? 'Thinking…' : 'Working…') : hasThought ? 'Thought it through' : 'Worked'))
  const expanded = manualExpanded !== null ? manualExpanded : isWorking

  return (
    <div ref={ref} className={cn('flex w-full flex-col font-sans text-fg select-none', className)} style={style} {...props}>
      <style>{`
        @keyframes agent-pixel-on { 0%,100%{opacity:.15;transform:scale(.9)} 50%{opacity:.95;transform:scale(1.1)} }
        @keyframes agent-fade { from{opacity:0;transform:translateY(2px)} to{opacity:1;transform:translateY(0)} }
        @keyframes agent-row-in { from{opacity:0;transform:translateY(4px)} to{opacity:1;transform:translateY(0)} }
        @keyframes agent-shimmer { 0%{background-position:200% 0} 100%{background-position:-200% 0} }
        @media (prefers-reduced-motion: reduce) { [style*="agent-row-in"], [style*="agent-fade"] { animation: none !important; } }
      `}</style>
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setManualExpanded((prev) => !(prev !== null ? prev : isWorking))}
        className="group flex w-full cursor-pointer items-center gap-1.5 rounded-xs pr-1 text-left text-[12px] leading-[18px] text-muted transition-colors duration-150 hover:text-fg focus-visible:outline-2 focus-visible:outline-[var(--primary)]"
        style={{ height: TOOL_GROUP_HEADER_HEIGHT }}
      >
        <span className="relative h-[18px] w-[22px] shrink-0">
          <ChevronDown aria-hidden="true" className={cn('absolute size-3.5 text-muted transition-transform ease-out', FOLD_CLS)} style={{ left: ACTIVITY_TRUNK_X - 7, top: 2, transform: `rotate(${expanded ? 0 : -90}deg)` }} />
        </span>
        <span className="min-w-0 truncate">
          {isWorking ? (
            <span
              className="bg-clip-text font-medium text-transparent motion-reduce:animate-none"
              style={{ backgroundImage: 'linear-gradient(100deg, var(--muted) 42%, var(--fg) 50%, var(--muted) 58%)', backgroundSize: '220% 100%', animation: `agent-shimmer ${SHIMMER_DURATION_MS}ms linear infinite` }}
            >
              {title}
            </span>
          ) : (
            <span className="font-normal">{title}</span>
          )}
        </span>
      </button>
      <div className={cn('grid transition-[grid-template-rows,opacity] ease-out', FOLD_CLS, expanded ? 'grid-rows-[1fr] opacity-100' : 'pointer-events-none grid-rows-[0fr] opacity-0')}>
        <div className="min-h-0 overflow-hidden">
          <div className="flex flex-col" style={{ paddingTop: CHIPS_TOP_PAD }}>
            {nodes.slice(0, shownCount).map((node, idx) => {
              const isNodeActive = idx === activeIndex && isWorking
              const isNodeFinished = controlled ? !isNodeActive : idx < activeIndex || !isWorking
              const isLast = idx === shownCount - 1
              if (node.type === 'reasoning' && node.sentences) {
                return (
                  <NestedReasoningBlock
                    key={node.id ?? idx}
                    sentences={node.sentences}
                    durationSeconds={node.durationSeconds}
                    isActive={isNodeActive}
                    isFinished={isNodeFinished}
                    onFinished={advanceStep}
                    autoReveal={!controlled}
                    first={idx === 0}
                    last={isLast}
                  />
                )
              }
              return <TracePillRow key={node.id ?? idx} node={node} isActive={isNodeActive} toolRegistry={tools} first={idx === 0} last={isLast} index={idx} />
            })}
          </div>
        </div>
      </div>
    </div>
  )
})
ThinkingState.displayName = 'ThinkingState'

/* ═══════════════ AgentWorkflow (multi-phase playback) ═══════════════ */
export function AgentWorkflow({ phases = [], tools, workingLabel, onComplete, className, ...props }: React.HTMLAttributes<HTMLDivElement> & { phases: AgentPhase[]; tools?: Record<string, ToolDefinition>; workingLabel?: string; onComplete?: () => void }) {
  const [currentPhase, setCurrentPhase] = React.useState(0)
  const [phaseStatus, setPhaseStatus] = React.useState<'trace' | 'message'>('trace')
  const onCompleteRef = React.useRef(onComplete)
  onCompleteRef.current = onComplete

  const traceSettled = React.useCallback((idx: number) => {
    if (idx !== currentPhase) return
    if (phases[idx]?.message) setPhaseStatus('message')
    else if (idx < phases.length - 1) {
      setCurrentPhase((p) => p + 1)
      setPhaseStatus('trace')
    } else onCompleteRef.current?.()
  }, [currentPhase, phases])

  const messageDone = React.useCallback((idx: number) => {
    if (idx !== currentPhase) return
    if (idx < phases.length - 1) {
      setCurrentPhase((p) => p + 1)
      setPhaseStatus('trace')
    } else onCompleteRef.current?.()
  }, [currentPhase, phases])

  return (
    <div className={cn('flex w-full flex-col gap-4', className)} {...props}>
      {phases.map((phase, idx) => {
        if (idx > currentPhase) return null
        const isCurrent = idx === currentPhase
        const play = isCurrent && phaseStatus === 'trace'
        const traceDone = !isCurrent || phaseStatus === 'message'
        return (
          <div key={idx} className="flex flex-col gap-1">
            <ThinkingState nodes={phase.trace} tools={tools} autoPlay={play} workingLabel={workingLabel} onSettled={() => traceSettled(idx)} />
            {traceDone && phase.message && (
              <div style={{ animation: 'agent-fade 300ms ease-out both' }}>
                {isCurrent && phaseStatus === 'message' ? <StreamingText text={phase.message} speed={18} chunkSize={2} onComplete={() => messageDone(idx)} /> : <Markdown text={phase.message} />}
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}
