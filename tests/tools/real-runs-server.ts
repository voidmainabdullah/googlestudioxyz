/** Local harness for the Cloudflare Workflows E2E: the REAL grant logic on a real (PGlite) Postgres behind the /api/genius-runs contract. Not shipped. */
import { createServer } from 'node:http'
import { CrmRepository } from '#/server/crm/repository'
import { approveRun, claimRun, finishRun, RunStore, runApprovedAction, signBootstrapToken } from '#/server/execution/grants'
import type { SchemaOp } from '#/server/genius/schemaOps'
import { createTestDb, rpcClient } from '../sql/harness'

const SECRET = 'test-signing-secret-0123456789abcdef-xyz'
const MACHINE = 'machine-token-machine-token-machine-0000'
const db = await createTestDb()
const owner = await db.addUser('o@example.com')
const repo = new CrmRepository(rpcClient(db, { user: owner }))
await repo.ensurePersonalWorkspace('ws_cf', 'CF')
const grants = { store: new RunStore(rpcClient(db, 'service_role')), repoFor: (u: string) => new CrmRepository(rpcClient(db, { user: u })) }
const f = (id: string, label: string, type: string, extra: Record<string, unknown> = {}) => ({ id, label, type, ...extra })
const OPS: SchemaOp[] = [
  { id: 'students', op: 'module.create', module: { id: 'students', name: 'Students', fields: [f('name', 'Name', 'shortText')] } },
  { id: 'fees', op: 'module.create', module: { id: 'fees', name: 'Fees', fields: [f('student', 'Student', 'relationship', { relation: { moduleId: 'students', cardinality: 'many-to-one' } }), f('status', 'Fee Status', 'dropdown', { options: [{ id: 'paid', label: 'Paid' }] })] } },
  { id: 'wf', op: 'workflow.create', workflow: { id: 'wf', moduleId: 'fees', name: 'Paid', trigger: { type: 'status_changed', fieldId: 'status', value: 'paid' }, actions: [] } },
  { id: 'ghost', op: 'field.add', moduleId: 'missing', field: f('x', 'X', 'shortText') },
]
const body = async (req: import('node:http').IncomingMessage) => { let s = ''; for await (const c of req) s += c; return s ? JSON.parse(s) : {} }
createServer(async (req, res) => {
  const send = (code: number, o: unknown) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)) }
  try {
    if (req.url === '/seed') {
      const { run, actions } = await approveRun(grants, { userId: owner, repo, workspaceId: 'ws_cf', ops: OPS, provider: 'cloudflare_workflows' })
      return send(200, { runId: run.execution_id, workspaceId: 'ws_cf', planHash: run.plan_hash, bootstrapToken: await signBootstrapToken(SECRET, { id: run.execution_id, ws: 'ws_cf', user: owner, hash: run.plan_hash }), actions: actions.map((a) => ({ id: a.id, type: a.type, dependsOn: a.dependsOn, idempotencyKey: a.idempotencyKey })) })
    }
    if (req.url?.startsWith('/state/')) return send(200, (await db.q('select state, lifecycle, action_status, claimed_at from public.execution_runs where execution_id = $1', [req.url.slice(7)]))[0])
    if (req.url === '/modules') return send(200, ((await repo.snapshot('ws_cf')).modules ?? []).map((m) => m.id))
    if (req.url === '/api/genius-runs') {
      if (req.headers.authorization !== `Bearer ${MACHINE}`) return send(401, { code: 'unauthorized' })
      const b = await body(req)
      try {
        const out = b.op === 'claim' ? await claimRun(grants, SECRET, b.token) : b.op === 'action' ? await runApprovedAction(grants, b) : await (async () => { const r = await finishRun(grants, b); return { state: r.state, lifecycle: r.lifecycle } })()
        return send(200, { ok: true, ...out })
      } catch (e: any) { return send(e.status ?? 500, { code: e.code }) }
    }
    send(404, {})
  } catch (e) { send(500, { error: String(e) }) }
}).listen(3999, () => console.log('ready'))
