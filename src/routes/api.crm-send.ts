import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'
import { requireUser } from '#/server/context'
import { readServerEnv } from '#/server/env'
import { ApiError, readJson, respond, setupRequired } from '#/server/http'

/**
 * Sends a CRM document (invoice / quote) by email through Resend, with the PDF attached. Needs RESEND_API_KEY and EMAIL_FROM
 * (a verified sender address). GET tells the client which of them are missing.
 */
const Send = z.object({
  to: z.string().email(),
  cc: z.string().email().optional(),
  subject: z.string().min(1).max(200),
  text: z.string().max(20_000),
  attachment: z.object({ filename: z.string().min(1).max(160), base64: z.string().max(14_000_000) }).optional(),
})

const missingFor = (env: Record<string, string | undefined>) => [...(env.RESEND_API_KEY?.trim() ? [] : ['RESEND_API_KEY']), ...(env.EMAIL_FROM?.trim() ? [] : ['EMAIL_FROM'])]
const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

export const Route = createFileRoute('/api/crm-send')({
  server: {
    handlers: {
      GET: ({ request }: { request: Request }) =>
        respond(async () => {
          await requireUser(request)
          return { ok: true, missing: missingFor(readServerEnv()) }
        }),
      POST: ({ request }: { request: Request }) =>
        respond(async () => {
          const ctx = await requireUser(request)
          const env = readServerEnv()
          const missing = missingFor(env)
          if (missing.length) throw setupRequired(missing)
          const input = await readJson(request, (v) => Send.parse(v))
          const res = await fetch('https://api.resend.com/emails', {
            method: 'POST',
            headers: { 'content-type': 'application/json', authorization: `Bearer ${env.RESEND_API_KEY!.trim()}` },
            body: JSON.stringify({
              from: env.EMAIL_FROM!.trim(),
              to: [input.to],
              ...(input.cc ? { cc: [input.cc] } : {}),
              ...(ctx.email ? { reply_to: ctx.email } : {}),
              subject: input.subject,
              text: input.text,
              html: `<div style="font-family:system-ui,sans-serif;font-size:14px;line-height:1.5;white-space:pre-wrap">${escapeHtml(input.text)}</div>`,
              ...(input.attachment ? { attachments: [{ filename: input.attachment.filename, content: input.attachment.base64 }] } : {}),
            }),
          })
          if (!res.ok) {
            let detail = ''
            try {
              detail = String(((await res.json()) as { message?: string }).message ?? '').slice(0, 200)
            } catch {
              /* no body */
            }
            throw new ApiError(502, 'provider_error', `The email could not be sent (${res.status})${detail ? `: ${detail}` : ''}.`)
          }
          const out = (await res.json()) as { id?: string }
          return { ok: true, id: out.id }
        }),
    },
  },
})
