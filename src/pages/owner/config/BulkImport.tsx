import { useState } from 'react'
import { Button } from '#/components/ui/Button'
import { Textarea } from '#/components/ui/controls'
import { Badge, Card, Notice } from '#/components/ui/misc'
import { errorMessage } from '#/lib/api'
import { OwnerCheck } from '../ui'
import { BLUE, cfgPost, GREEN, RED, type BulkOutput, type KeyStatus } from './shared'

const ACTION_COLOR: Record<string, string | undefined> = { add: GREEN, replace: BLUE, error: RED }

/**
 * Paste a .env snippet, preview it (dry run: which keys are added or replaced, every validation error by line), then apply it as
 * one atomic change. Secrets are never echoed back; the textarea is cleared after a successful apply.
 */
export function BulkImport({ keys, example, onChanged }: { keys: KeyStatus[]; example: string; onChanged: () => void }) {
  const [text, setText] = useState('')
  const [testFirst, setTestFirst] = useState(true)
  const [preview, setPreview] = useState<{ text: string; out: BulkOutput } | null>(null)
  const [result, setResult] = useState<BulkOutput | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<'preview' | 'apply' | null>(null)

  const call = async (dryRun: boolean) => {
    setBusy(dryRun ? 'preview' : 'apply')
    setError(null)
    setResult(null)
    const expected = Object.fromEntries(keys.filter((k) => k.editable).map((k) => [k.key, k.activeVersionId ?? '']))
    try {
      const out = await cfgPost<BulkOutput>('bulk', { text, dryRun, activate: testFirst ? 'after_test' : 'now', expected })
      if (dryRun) setPreview({ text, out })
      else {
        setResult(out)
        setPreview(null)
        if (out.applied) setText('')
        onChanged()
      }
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setBusy(null)
    }
  }

  const fresh = preview && preview.text === text
  const shown = result ?? (fresh ? preview.out : null)
  return (
    <Card className="p-4">
      <div className="mb-2 text-[13px] font-medium">Bulk environment import</div>
      <p className="mb-3 text-xs text-muted">Paste KEY=value lines (quotes and # comments are fine). Preview first: nothing changes until you apply, and then every key changes together or none does.</p>
      <Textarea aria-label="Environment variables to import" className="min-h-[140px] font-mono text-[12px]" spellCheck={false} autoComplete="off" placeholder={example} value={text} onChange={(e) => setText(e.target.value)} maxLength={32000} />
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <OwnerCheck checked={testFirst} onChange={setTestFirst} label="Test credentials before activating" hint="Gemini, Whop and webhook keys are checked; any failure cancels the whole import." />
        <span className="ml-auto flex gap-2">
          <Button size="sm" icon="Eye" disabled={!text.trim() || !!busy} onClick={() => call(true)}>{busy === 'preview' ? 'Checking…' : 'Preview (dry run)'}</Button>
          <Button size="sm" variant="primary" icon="Upload" disabled={!fresh || !preview?.out.ok || !!busy} onClick={() => call(false)}>{busy === 'apply' ? 'Applying…' : 'Apply all'}</Button>
        </span>
      </div>
      {preview && !fresh && !result && <p className="mt-2 text-xs text-muted">The text changed since the preview. Preview again before applying.</p>}
      {error && <div className="mt-3"><Notice tone="danger">{error}</Notice></div>}
      {shown && (
        <div className="mt-3 space-y-2">
          <Notice tone={shown.ok ? 'success' : 'danger'}>{shown.message}</Notice>
          {(shown.items.length > 0 || shown.errors.length > 0) && (
            <ul className="divide-y divide-line rounded-lg border border-line text-xs">
              {shown.errors.map((e, i) => <li key={`e${i}`} className="px-3 py-2 text-danger">{e.line ? `Line ${e.line}: ` : ''}{e.key ? <code>{e.key}</code> : null} {e.error}</li>)}
              {shown.items.map((it) => (
                <li key={it.key} className="flex flex-wrap items-center gap-2 px-3 py-2">
                  <span className="w-12 text-muted">Line {it.line}</span>
                  <code className="font-mono font-medium">{it.key}</code>
                  <Badge color={ACTION_COLOR[it.action]}>{it.action === 'error' ? 'rejected' : it.action}</Badge>
                  <span className="text-muted">{it.secret ? 'secret (hidden)' : it.preview}</span>
                  {it.error && <span className="text-danger">{it.error}</span>}
                  {it.test && <span style={{ color: it.test.ok ? GREEN : RED }}>{it.test.message}</span>}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </Card>
  )
}
