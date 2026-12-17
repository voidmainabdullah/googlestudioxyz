import { createFileRoute } from '@tanstack/react-router'
import { PrefetchBody, handlePrefetch } from '#/server/ai/api'
import { requireUser } from '#/server/context'
import { readJson, respond } from '#/server/http'

/** POST: warm this isolate's AI working memory for the signed-in user (facts, recent summaries). Silent and cheap. */
export const Route = createFileRoute('/api/ai-prefetch')({
  server: {
    handlers: {
      POST: ({ request }: { request: Request }) =>
        respond(async () => {
          const ctx = await requireUser(request)
          const body = await readJson(request, (v) => PrefetchBody.parse(v ?? {}))
          return handlePrefetch(ctx, body)
        }),
    },
  },
})
