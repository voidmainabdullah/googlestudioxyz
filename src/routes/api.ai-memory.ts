import { createFileRoute } from '@tanstack/react-router'
import { MemoryBody, handleMemory } from '#/server/ai/api'
import { requireUser } from '#/server/context'
import { readJson, respond } from '#/server/http'

/** POST { action: 'list' | 'export' | 'forget', confirm: true }: the signed-in user's own AI memory (right to access / forget). */
export const Route = createFileRoute('/api/ai-memory')({
  server: {
    handlers: {
      POST: ({ request }: { request: Request }) =>
        respond(async () => {
          const ctx = await requireUser(request)
          const body = await readJson(request, (v) => MemoryBody.parse(v))
          return handleMemory(ctx, body)
        }),
    },
  },
})
