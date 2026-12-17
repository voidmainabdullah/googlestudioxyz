import { useAccountStore } from '#/stores/accountStore'

export function CostHint() {
  const available = useAccountStore((s) => s.data?.wallet.available)

  if (available === undefined) return null

  return (
    <div
      title="Your remaining credits"
      className="inline-flex items-center gap-2 rounded-full border border-white/10 bg-[#252525] px-3 py-2 text-[12px] font-medium leading-none text-white/55 whitespace-nowrap"
    >
      <svg
        width="14"
        height="14"
        viewBox="0 0 16 16"
        fill="none"
        className="shrink-0"
      >
        <circle cx="8" cy="8" r="6.5" stroke="currentColor" strokeWidth="1.3" />
        <circle cx="8" cy="8" r="4.2" stroke="currentColor" strokeWidth="1" />
        <circle cx="8" cy="8" r="1.5" fill="currentColor" />
      </svg>

      <span className="tabular-nums">
        {available.toLocaleString()} credits left
      </span>
    </div>
  )
}