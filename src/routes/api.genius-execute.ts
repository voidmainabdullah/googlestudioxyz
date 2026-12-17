import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'
import { readServerEnv } from '#/genius/server/env'
import { listConnectors } from '#/lib/integrations'
import { adminClient } from '#/server/context'
import { requireCrmUser } from '#/server/crm/context'
import { crmRespond } from '#/server/crm/http'
import { missingForAi } from '#/server/env'
import { checkpointerFor, grantDeps, runtimeDeps } from '#/server/execution/wiring'
import { capabilityAgents, readOnlyRepo } from '#/server/genius/capabilityAgents'
import { getConnection } from '#/server/integrations/store'
import { GeniusExecuteBody, handleGeniusExecute } from '#/server/genius/execute'
import { handleGeniusData } from '#/server/genius/http'
import { geminiProposeModel, proposeOps } from '#/server/genius/propose'
import { ApiError, readJson, setupRequired } from '#/server/http'
import { tracerFromEnv } from '#/genius/observability/tracing'
import { PostgresLedger } from '#/server/genius/ledger'
import { contextForPropose } from '#/server/genius/contextual'

const UserOp = z.discriminatedUnion('op', [
  z.object({ op: z.literal('status'), runId: z.string().max(80) }).strict(),
  z.object({ op: z.literal('cancel'), runId: z.string().max(80) }).strict(),
])

/**
 * Genius request path for the signed-in user: propose (model) -> review -> approve -> run. Also: { op: 'status' | 'cancel', runId }.
 * The caller is the verified user; runtimes never call this route (they use /api/genius-runs with a machine identity).
 */
export const Route = createFileRoute('/api/genius-execute')({
  server: {
    handlers: {
      POST: ({ request }: { request: Request }) =>
        crmRespond(async () => {
          const ctx = await requireCrmUser(request)
          const env = readServerEnv()
          const raw = await readJson(request, (v) => v)
          const { grants, secret } = grantDeps({ env, config: ctx.config })
          if ((raw as { op?: string }).op) {
            const b = UserOp.parse(raw)
            const run = await grants.store.get(b.runId)
            if (!run || run.user_id !== ctx.userId) throw new ApiError(404, 'run_not_found', 'No such execution run.', { details: {} }) // never reveals other users' runs
            if (b.op === 'cancel') {
              const cancelled = await grants.store.cancel(b.runId) // approval is revoked first: further actions are refused even if the runtime is slow to stop
              const provider = runtimeDeps({ env, config: ctx.config }).providers[run.provider]
              if (provider && run.provider_execution_id !== 'pending') await provider.cancel(run.provider_execution_id).catch(() => undefined)
              return { ok: true, run: cancelled } as unknown as Record<string, unknown>
            }
            return { ok: true, run: { id: run.execution_id, state: run.state, lifecycle: run.lifecycle, provider: run.provider, actions: run.action_status } } as unknown as Record<string, unknown>
          }
          const body = GeniusExecuteBody.parse(raw)
          const snap = (await ctx.repo.snapshot(body.workspaceId)) as unknown as { modules?: { id: string; name: string; fields: { id: string; label: string; type: string }[] }[] }
          const modules = snap.modules ?? []
          const missing = missingForAi(ctx.config)
          // MemStrata needs the service role (the ledger functions are service-role only); without it the ledger is simply absent
          const ledger = ctx.config.serviceRoleKey ? new PostgresLedger(adminClient(ctx.config) as never, ctx.repo) : undefined
          const taskId = body.threadId ?? 'task'
          return (await handleGeniusExecute({
            ledger, tracer: tracerFromEnv(env),
            repo: ctx.repo, userId: ctx.userId, grants, secret, hasModules: modules.length > 0, knownNames: modules.map((m) => m.name),
            answer: async (message) => {
              const r = (await handleGeniusData(ctx, { op: 'ask', workspaceId: body.workspaceId, message, discussOnly: true })) as { answer?: string; steps?: { tool: string; args?: Record<string, unknown>; result?: unknown; status?: string; summary?: string }[] }
              return { text: String(r.answer ?? ''), steps: (r.steps ?? []).map((s) => ({ tool: s.tool, args: s.args, result: s.result, status: s.status, summary: s.summary })) }
            },
            converse: async (message, history) => {
              if (missing.length) return ''
              const turns = history.slice(-8).map((l) => { const m = /^(user|assistant)\s*:\s*([\s\S]*)$/i.exec(l); return { role: (m?.[1].toLowerCase() ?? 'user') as 'user' | 'assistant', content: (m?.[2] ?? l).slice(0, 4000) } })
              const r = (await handleGeniusData(ctx, { op: 'ask', workspaceId: body.workspaceId, message, history: turns, discussOnly: true })) as { answer?: string }
              return String(r.answer ?? '')
            },
            proposeScoped: (a) => {
              if (missing.length) throw setupRequired(missing)
              return contextForPropose({ request: a.request, shape: a.shape, history: a.history, agent: undefined }, { ledger, workspaceId: body.workspaceId, taskId }).then((c) => proposeOps({ ...a, request: c.request, history: c.history, model: geminiProposeModel(ctx.config.ai) }))
            },
            propose: async (message, history) => {
              if (missing.length) throw setupRequired(missing)
              return proposeOps({ request: message, history, shape: { modules: modules.map((m) => ({ id: m.id, name: m.name, fields: m.fields.map((f) => ({ id: f.id, label: f.label, type: f.type })) })) }, model: geminiProposeModel(ctx.config.ai) })
            },
            ...runtimeDeps({ env, config: ctx.config }),
            checkpointer: checkpointerFor(ctx.config),
            capabilities: capabilityAgents({
              repo: ctx.repo, workspaceId: body.workspaceId,
              // the reporting/analysis agents use the data assistant over a repository that refuses every write
              answer: async (prompt) => {
                const r = (await handleGeniusData({ ...ctx, repo: readOnlyRepo(ctx.repo) }, { op: 'ask', workspaceId: body.workspaceId, message: prompt.slice(0, 4000), discussOnly: true })) as { answer?: string; steps?: { tool: string; args?: Record<string, unknown>; result?: unknown; status?: string; summary?: string }[] }
                return { text: String(r.answer ?? ''), steps: (r.steps ?? []).map((s) => ({ tool: s.tool, args: s.args, result: s.result, status: s.status, summary: s.summary })) }
              },
              connectors: listConnectors().map((c) => ({ id: c.id, name: c.name, scopes: c.oauth?.scopes ?? [] })),
              connection: (provider) => getConnection(adminClient(ctx.config), ctx.userId, provider),
            }),
          }, body)) as unknown as Record<string, unknown>
        }),
    },
  },
})
