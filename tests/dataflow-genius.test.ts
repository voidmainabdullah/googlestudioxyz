import { describe, expect, it, vi } from 'vitest'
import { classifyCapability, isReadCapability, type CapabilityAgents } from '#/genius/plan/capabilities'
import type { PlannedAction } from '#/genius/plan/dag'
import { buildGenius, type GraphDeps } from '#/genius/plan/graph'
import { compileSchemaOps, SchemaOpsBody } from '#/server/genius/schemaOps'

/** Capability routing inside the one Genius orchestrator (LangGraph): read-only agents, update/struct planning, integration gating. */
const action = (type = 'field.add'): PlannedAction => ({ id: 'a1', type, workspaceId: 'ws', target: 'm', input: {}, dependsOn: [], permissions: ['schema.manage'], risk: 'low', sideEffects: 'internal', idempotencyKey: 'k' })

function setup(o: { capabilities?: Partial<CapabilityAgents> | null; integration?: { connected: boolean; missing?: string[] } } = {}) {
  const plan = vi.fn(async () => [action()])
  const read = vi.fn(async () => 'default read')
  const run = vi.fn(async () => ({ ok: true }))
  const capRead = vi.fn(async (c: string) => `agent:${c}`)
  const check = vi.fn(async () => ({ connected: o.integration?.connected ?? true, status: o.integration?.connected === false ? 'not_connected' : 'connected', missingScopes: o.integration?.missing ?? [] }))
  const capabilities: CapabilityAgents | undefined = o.capabilities === null ? undefined : {
    read: capRead,
    integration: { detect: (r) => (/whatsapp/i.test(r) ? { provider: 'whatsapp', scopes: ['messages.send'] } : null), check },
    ...(o.capabilities ?? {}),
  }
  const deps: GraphDeps = { hasModules: true, knownNames: ['Deals', 'Subscribers', 'Subscriptions'], plan, read, run, capabilities }
  const g = buildGenius(deps)
  const invoke = (request: string, approved = false) => g.invoke({ request, approved }, { configurable: { thread_id: crypto.randomUUID() } })
  return { invoke, plan, read, run, capRead, check }
}

describe('classifyCapability', () => {
  it.each([
    ['Give me a full report of the pipeline', false, 'full_report'],
    ['Report on deals closed this month', false, 'report'],
    ['What are the conversion metrics for deals?', false, 'analytics'],
    ['Summarise my subscribers', false, 'summary'],
    ['Why did revenue drop last week?', false, 'analyze'],
    ['Dry run the payment status flow', true, 'test'],
    ['Test the data flow on subscriptions', true, 'test'],
    ['Verify my data flows', false, 'verify'],
    ['Add a Priority field to Deals', true, 'struct'],
    ['Delete the Amount field from Subscriptions', true, 'struct'],
    ['Keep subscriber status in sync with payment status', true, 'update'],
    ['Keep subscriber status in sync with payment status', false, 'update'],
    ['Map subscription payment status to subscriber status', false, 'update'],
    ['Send a WhatsApp message to every unpaid subscriber', true, 'integration'],
    ['Send a WhatsApp message to every unpaid subscriber', false, 'integration'],
  ] as const)('%s -> %s', (text, mutating, want) => {
    expect(classifyCapability(text, { mutating })).toBe(want)
  })

  it('a reporting word inside a build request does not make it read-only', () => {
    expect(isReadCapability(classifyCapability('Create a dashboard with a full report widget', { mutating: true }))).toBe(false)
  })

  it('questions about syncing or integrations stay conversation', () => {
    expect(classifyCapability('How do I keep subscriber status in sync?', { mutating: false })).toBeUndefined()
    expect(classifyCapability('Can you send WhatsApp messages?', { mutating: false })).toBeUndefined()
  })
})

describe('orchestrator routing with capability agents', () => {
  it.each([
    ['Give me a full report of the pipeline', 'full_report'],
    ['Summarise my subscribers', 'summary'],
    ['Verify my data flows', 'verify'],
    ['Dry run the payment status flow', 'test'],
  ])('%s is answered by the read-only %s agent; nothing is planned or run', async (text, cap) => {
    const s = setup()
    const out = await s.invoke(text, true)
    expect(out.capability).toBe(cap)
    expect(out.route).toBe('read')
    expect(out.response).toBe(`agent:${cap}`)
    expect(s.capRead).toHaveBeenCalledWith(cap, text)
    expect(s.plan).not.toHaveBeenCalled()
    expect(s.run).not.toHaveBeenCalled()
  })

  it('a structural change is planned with the struct capability and waits for approval', async () => {
    const s = setup()
    const out = await s.invoke('Add a Priority field to Deals')
    expect(out.capability).toBe('struct')
    expect(out.lifecycle).toBe('awaiting_approval')
    expect(s.plan).toHaveBeenCalledWith('Add a Priority field to Deals', 'modify', 'struct')
    expect(s.run).not.toHaveBeenCalled()
  })

  it('an update (data flow) request is planned with the update capability; only approval runs it', async () => {
    const s = setup()
    const out = await s.invoke('Keep subscriber status in sync with payment status', true)
    expect(out.capability).toBe('update')
    expect(s.plan).toHaveBeenCalledWith(expect.any(String), 'modify', 'update')
    expect(s.run).toHaveBeenCalledTimes(1)
  })

  it('integration: blocked when the provider is not connected; nothing is planned', async () => {
    const s = setup({ integration: { connected: false } })
    const out = await s.invoke('Send a WhatsApp message to every unpaid subscriber', true)
    expect(out.capability).toBe('integration')
    expect(out.lifecycle).toBe('blocked')
    expect(out.response).toMatch(/not connected/)
    expect(s.check).toHaveBeenCalledWith({ provider: 'whatsapp', scopes: ['messages.send'] })
    expect(s.plan).not.toHaveBeenCalled()
    expect(s.run).not.toHaveBeenCalled()
  })

  it('integration: blocked when a required scope is missing', async () => {
    const s = setup({ integration: { connected: true, missing: ['messages.send'] } })
    const out = await s.invoke('Send a WhatsApp message to every unpaid subscriber', true)
    expect(out.lifecycle).toBe('blocked')
    expect(out.response).toMatch(/missing the permission messages\.send/)
    expect(s.plan).not.toHaveBeenCalled()
  })

  it('integration: with connection and scopes it is planned and still requires approval', async () => {
    const s = setup()
    const out = await s.invoke('Send a WhatsApp message to every unpaid subscriber')
    expect(out.lifecycle).toBe('awaiting_approval')
    expect(s.plan).toHaveBeenCalledWith(expect.any(String), 'modify', 'integration')
    expect(s.run).not.toHaveBeenCalled()
  })

  it('without capability agents, routing is unchanged (read | write)', async () => {
    const s = setup({ capabilities: null })
    const out = await s.invoke('Give me a full report of the pipeline')
    expect(out.capability).toBeUndefined()
    expect(s.read).toHaveBeenCalled()
    expect(s.capRead).not.toHaveBeenCalled()
  })

  it('Discuss Only never plans a change, even for update/struct capabilities', async () => {
    const plan = vi.fn(async () => [action()])
    const g = buildGenius({ discussOnly: true, hasModules: true, plan, read: async () => 'explained', capabilities: { read: async (c) => `agent:${c}` } })
    const out = await g.invoke({ request: 'Add a Priority field to Deals', approved: true }, { configurable: { thread_id: 't' } })
    expect(plan).not.toHaveBeenCalled()
    expect(out.capability).toBeUndefined()
  })
})

describe('data flow and structural schema ops', () => {
  const flow = { id: 'f1', name: 'Pay', source: { objectId: 'subscriptions', fieldId: 'pay_status' }, target: { objectId: 'subscribers', fieldId: 'sub_status' }, path: [{ fieldId: 'subscriber', objectId: 'subscribers', direction: 'forward' }], value: { kind: 'copy' } }

  it('compiles dataflow.create / dataflow.activate / field.delete with permissions, risk and ordering', () => {
    const ops = SchemaOpsBody.parse([
      { id: 'c', op: 'dataflow.create', flow },
      { id: 'a', op: 'dataflow.activate', flowId: 'f1' },
      { id: 'd', op: 'field.delete', moduleId: 'subscriptions', fieldId: 'amount' },
    ])
    const [c, a, d] = compileSchemaOps(ops, 'ws')
    expect(c).toMatchObject({ type: 'dataflow.create', target: 'f1', permissions: ['workflows.manage'], risk: 'medium' })
    expect(a).toMatchObject({ type: 'dataflow.activate', dependsOn: ['c'], risk: 'high' })
    expect(a.permissions).toContain('records.update')
    expect(d).toMatchObject({ type: 'field.delete', target: 'subscriptions.amount', permissions: ['schema.manage'], risk: 'high' })
  })

  it('rejects a data flow op with unknown keys or a malformed flow', () => {
    expect(SchemaOpsBody.safeParse([{ id: 'c', op: 'dataflow.create', flow: { ...flow, enabled: true } }]).success).toBe(false)
    expect(SchemaOpsBody.safeParse([{ id: 'c', op: 'dataflow.create', flow: { ...flow, source: { objectId: 'x' } } }]).success).toBe(false)
  })
})
