/** Small HTTP helpers shared by every API route. Errors carry a stable machine code the UI maps to a clear message. */
export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public extra: Record<string, unknown> = {},
  ) {
    super(message)
  }
}

export const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers } })

export const setupRequired = (missing: string[]) =>
  new ApiError(503, 'setup_required', `Setup required: set ${missing.join(' and ')} on the server.`, { missing })

/** Run a handler and turn thrown ApiErrors into JSON; anything unexpected becomes a generic 500 (details are logged, never returned). */
export async function respond(fn: () => Promise<Response | unknown>): Promise<Response> {
  try {
    const out = await fn()
    return out instanceof Response ? out : json(out ?? { ok: true })
  } catch (e) {
    if (e instanceof ApiError) return json({ ok: false, code: e.code, message: e.message, ...e.extra }, e.status)
    console.error('[api] unexpected error', e instanceof Error ? e.message : e)
    return json({ ok: false, code: 'server_error', message: 'Something went wrong on our side. Please try again.' }, 500)
  }
}

export async function readJson<T>(request: Request, parse: (v: unknown) => T): Promise<T> {
  let raw: unknown
  try {
    raw = await request.json()
  } catch {
    throw new ApiError(400, 'bad_request', 'The request body was not valid JSON.')
  }
  try {
    return parse(raw)
  } catch (e) {
    const detail = e instanceof Error ? e.message.slice(0, 200) : ''
    throw new ApiError(400, 'bad_request', `That request was not understood.${detail ? ` (${detail})` : ''}`)
  }
}

/**
 * A long server step (a model call can take a minute or more) answered as a stream: whitespace goes out every few seconds so
 * the connection never sits idle (browsers and proxies drop an idle HTTP/3 or HTTP/1 connection with
 * ERR_QUIC_PROTOCOL_ERROR.QUIC_NETWORK_IDLE_TIMEOUT), then the JSON follows. Leading whitespace is valid JSON, so the client's
 * `res.json()` reads it unchanged. Anything that can be refused up front (auth, size, validation) must run BEFORE this, so it
 * keeps its real status code; a failure inside the step arrives as `{ ok: false, code, message }`, which the client already treats as an error.
 */
export function keepAliveJson(fn: () => Promise<unknown>, heartbeatMs = 4000): Response {
  const enc = new TextEncoder()
  let timer: ReturnType<typeof setInterval> | undefined
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      controller.enqueue(enc.encode(' '))
      timer = setInterval(() => {
        try {
          controller.enqueue(enc.encode(' '))
        } catch {
          /* the client went away */
        }
      }, heartbeatMs)
      let out: unknown
      try {
        out = (await fn()) ?? { ok: true }
      } catch (e) {
        if (e instanceof ApiError) out = { ok: false, code: e.code, message: e.message, ...e.extra }
        else {
          console.error('[api] unexpected error', e instanceof Error ? e.message : e)
          out = { ok: false, code: 'server_error', message: 'Something went wrong on our side. Please try again.' }
        }
      }
      clearInterval(timer)
      try {
        controller.enqueue(enc.encode(JSON.stringify(out)))
        controller.close()
      } catch {
        /* the client went away */
      }
    },
    cancel() {
      if (timer) clearInterval(timer)
    },
  })
  return new Response(stream, { status: 200, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-accel-buffering': 'no' } })
}
