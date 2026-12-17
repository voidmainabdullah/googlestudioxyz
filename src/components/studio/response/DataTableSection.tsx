const NUM = /^[-+]?[\d,.]+%?$/
/** A real table: scrolls sideways on small screens instead of squashing; numeric columns align right under right-aligned headers. */
export function DataTableSection({ title, columns, rows }: { title: string; columns: string[]; rows: string[][] }) {
  const numeric = columns.map((_, j) => rows.length > 0 && rows.every((r) => NUM.test((r[j] ?? '').trim())))
  return (
    <section aria-label={title} className="min-w-0">
      <h4 className="mb-1.5 text-[13px] font-semibold">{title}</h4>
      {rows.length === 0 ? <p className="text-[13px] text-muted">No rows.</p> : (
        <div className="max-w-full overflow-x-auto rounded-xl border border-line" tabIndex={0} role="region" aria-label={`${title} table`}>
          <table className="w-full min-w-max border-collapse text-left text-[13px] leading-5">
            <caption className="sr-only">{title}</caption>
            <thead className="bg-subtle/60"><tr>{columns.map((c, j) => <th key={c} scope="col" className={`whitespace-nowrap px-3 py-2 text-[12px] font-semibold text-muted ${numeric[j] ? 'text-right' : ''}`}>{c}</th>)}</tr></thead>
            <tbody>{rows.map((r, i) => <tr key={i} className="border-t border-line transition-colors hover:bg-subtle/40">{r.map((c, j) => <td key={j} className={`px-3 py-2 align-top tabular-nums ${numeric[j] ? 'text-right' : ''}`}>{c}</td>)}</tr>)}</tbody>
          </table>
        </div>
      )}
    </section>
  )
}
