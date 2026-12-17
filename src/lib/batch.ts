/** Small helpers for working through many things safely: in chunks, in pages, a few at a time. */

export function chunk<T>(items: readonly T[], size: number): T[][] {
  if (!Number.isInteger(size) || size < 1) throw new Error('chunk size must be a whole number of at least 1')
  const out: T[][] = []
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size))
  return out
}

/** Runs `fn` over `items` with at most `concurrency` running at once, keeping the order of the results. Never rejects: each result says how it went. */
export async function mapLimit<T, R>(items: readonly T[], concurrency: number, fn: (item: T, index: number) => Promise<R>): Promise<PromiseSettledResult<R>[]> {
  const out: PromiseSettledResult<R>[] = new Array(items.length)
  let next = 0
  const worker = async () => {
    for (;;) {
      const i = next++
      if (i >= items.length) return
      try { out[i] = { status: 'fulfilled', value: await fn(items[i], i) } } catch (reason) { out[i] = { status: 'rejected', reason } }
    }
  }
  await Promise.all(Array.from({ length: Math.min(Math.max(1, concurrency), Math.max(1, items.length)) }, worker))
  return out
}

export interface Page<T> { items: T[]; next: string | null }

/** Every item of a paginated source, one page at a time (a source says where the next page starts, or null at the end). */
export async function* paginate<T>(page: (cursor: string | null) => Promise<Page<T>>, o: { maxPages?: number } = {}): AsyncGenerator<T[]> {
  let cursor: string | null = null
  for (let n = 0; n < (o.maxPages ?? Number.MAX_SAFE_INTEGER); n++) {
    const p = await page(cursor)
    if (p.items.length) yield p.items
    if (!p.next || p.next === cursor) return
    cursor = p.next
  }
}

export async function collect<T>(gen: AsyncGenerator<T[]>): Promise<T[]> {
  const all: T[] = []
  for await (const p of gen) all.push(...p)
  return all
}
