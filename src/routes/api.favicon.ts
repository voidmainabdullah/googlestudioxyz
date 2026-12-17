import { createFileRoute } from '@tanstack/react-router'
import { bearerToken, verifyAccessToken } from '#/genius/server/auth'
import { normalizeWebsite } from '#/lib/favicon/url'
import { missingForAuth, readConfig } from '#/server/env'
import { ApiError, respond, setupRequired } from '#/server/http'
import { findFavicon } from '#/server/favicon'

/**
 * Favicon proxy. GET ?url=<website> returns the site's icon bytes, fetched server-side so the browser never talks to the
 * site (no mixed content, no tracking pixels, no CORS). Signed-in users only, public http/https hosts only, capped reads.
 * 404 means "no icon": the client shows its globe fallback.
 */
export const Route = createFileRoute('/api/favicon')({
  server: {
    handlers: {
      GET: ({ request }: { request: Request }) =>
        respond(async () => {
          const config = readConfig()
          const missing = missingForAuth(config)
          if (missing.length) throw setupRequired(missing)
          const auth = await verifyAccessToken(bearerToken(request.headers.get('authorization')), { url: config.supabaseUrl, key: config.anonKey })
          if (!auth.ok) throw auth.reason === 'unavailable' ? new ApiError(503, 'auth_unavailable', 'Could not verify your session right now.') : new ApiError(401, 'unauthorized', 'Please sign in again.')
          const target = new URL(request.url).searchParams.get('url') ?? ''
          if (!normalizeWebsite(target)) throw new ApiError(400, 'bad_request', 'That is not a public website address.')
          const icon = await findFavicon(target)
          if (!icon) throw new ApiError(404, 'not_found', 'This website has no icon we could fetch.')
          return new Response(new Blob([icon.bytes as Uint8Array<ArrayBuffer>], { type: icon.contentType }), {
            status: 200,
            headers: {
              'content-type': icon.contentType,
              'cache-control': 'private, max-age=86400',
              'x-content-type-options': 'nosniff',
              // an SVG opened directly must not run anything
              'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
              'x-favicon-source': icon.source.slice(0, 500),
            },
          })
        }),
    },
  },
})
