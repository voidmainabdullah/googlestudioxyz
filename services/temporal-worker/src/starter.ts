import { createServer } from 'node:http'
import { timingSafeEqual } from 'node:crypto'
import { connect, startRun } from './client.ts'
import type { ExecuteInput } from './contracts.ts'

/** Tiny authenticated HTTP front for the Worker Zedue runs on Cloudflare (which cannot speak Temporal's gRPC). */
const token = process.env.ZEDUE_SERVICE_TOKEN ?? ''
if (token.length < 32) throw new Error('ZEDUE_SERVICE_TOKEN (32+ chars) is required')
const ok = (h: string | undefined) => { const a = Buffer.from((h ?? '').replace(/^Bearer\s+/i, '')), b = Buffer.from(token); return a.length === b.length && timingSafeEqual(a, b) }
const client = await connect()
createServer(async (req, res) => {
  const send = (code: number, body: unknown) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)) }
  if (!ok(req.headers.authorization)) return send(401, { error: 'unauthorized' })
  try {
    if (req.method === 'POST' && req.url === '/start') {
      let raw = ''
      for await (const c of req) { raw += c; if (raw.length > 1_000_000) return send(413, { error: 'too large' }) }
      const input = JSON.parse(raw) as ExecuteInput
      if (!input.runId || !input.planHash || !input.bootstrapToken || !Array.isArray(input.actions)) return send(400, { error: 'bad payload' })
      const h = await startRun(client, input)
      return send(200, { id: h.workflowId })
    }
    const m = req.url?.match(/^\/cancel\/(.+)$/)
    if (req.method === 'POST' && m) { await client.workflow.getHandle(decodeURIComponent(m[1]!)).cancel(); return send(200, { ok: true }) }
    send(404, { error: 'not found' })
  } catch (e) { send(500, { error: e instanceof Error ? e.message : 'error' }) }
}).listen(Number(process.env.PORT ?? 8788), () => console.log('temporal starter listening'))
