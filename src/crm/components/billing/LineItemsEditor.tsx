import { Trash2 } from 'lucide-react'
import { Button } from '#/components/ui/Button'
import { Input, NumberInput, Select } from '#/components/ui/controls'
import type { LineItem } from '../../types'
import { formatMoney, lineNet, totals } from '../../billing/math'
import { lineFromProduct, newLineItem, useProductStore } from '../../billing/store'
import { useWsCollection } from '../../persist'

export const CURRENCIES = ['USD', 'EUR', 'GBP', 'CAD', 'AUD', 'CHF', 'JPY', 'INR', 'AED', 'SAR', 'BRL', 'MXN', 'ZAR', 'SGD', 'NZD', 'SEK', 'NOK', 'DKK', 'PLN', 'TRY']

/** Line items with product picker, quantity, price, discount and tax; totals underneath. */
export function LineItemsEditor({ items, onChange, currency, disabled }: { items: LineItem[]; onChange: (items: LineItem[]) => void; currency: string; disabled?: boolean }) {
  const products = useWsCollection(useProductStore).filter((p) => p.active)
  const t = totals(items)
  const set = (id: string, patch: Partial<LineItem>) => onChange(items.map((li) => (li.id === id ? { ...li, ...patch } : li)))
  const pickProduct = (id: string, productId: string) => {
    const p = products.find((x) => x.id === productId)
    if (!p) return set(id, { productId: undefined })
    const li = lineFromProduct(p)
    set(id, { productId: p.id, description: li.description, unitPrice: li.unitPrice, taxRate: li.taxRate })
  }
  return (
    <div className="space-y-2">
      <div className="scroll-thin overflow-x-auto rounded-lg border border-line">
        <table className="w-full min-w-[720px] text-[13px]">
          <thead className="bg-subtle/60 text-left text-xs text-muted">
            <tr>
              <th className="px-2 py-1.5 font-medium">Item</th>
              <th className="w-20 px-2 py-1.5 font-medium">Qty</th>
              <th className="w-32 px-2 py-1.5 font-medium">Unit price</th>
              <th className="w-24 px-2 py-1.5 font-medium">Disc. %</th>
              <th className="w-24 px-2 py-1.5 font-medium">Tax %</th>
              <th className="w-28 px-2 py-1.5 text-right font-medium">Amount</th>
              <th className="w-8" />
            </tr>
          </thead>
          <tbody>
            {items.map((li) => (
              <tr key={li.id} className="border-t border-line align-top">
                <td className="space-y-1 px-2 py-1.5">
                  {products.length > 0 && (
                    <Select aria-label="Product" disabled={disabled} value={li.productId ?? ''} onChange={(e) => pickProduct(li.id, e.target.value)} className="h-8 text-xs" searchable>
                      <option value="">Custom item</option>
                      {products.map((p) => <option key={p.id} value={p.id}>{p.name} · {formatMoney(p.price, p.currency)}</option>)}
                    </Select>
                  )}
                  <Input aria-label="Description" disabled={disabled} value={li.description} onChange={(e) => set(li.id, { description: e.target.value })} placeholder="Description" className="h-8" />
                </td>
                <td className="px-2 py-1.5"><NumberInput aria-label="Quantity" disabled={disabled} value={li.quantity} min={0} onChange={(v) => set(li.id, { quantity: v === '' ? 0 : v })} className="h-8" /></td>
                <td className="px-2 py-1.5"><NumberInput aria-label="Unit price" disabled={disabled} value={li.unitPrice} min={0} step={1} onChange={(v) => set(li.id, { unitPrice: v === '' ? 0 : v })} className="h-8" /></td>
                <td className="px-2 py-1.5"><NumberInput aria-label="Discount percent" disabled={disabled} value={li.discount} min={0} max={100} onChange={(v) => set(li.id, { discount: v === '' ? 0 : v })} className="h-8" /></td>
                <td className="px-2 py-1.5"><NumberInput aria-label="Tax percent" disabled={disabled} value={li.taxRate} min={0} max={100} onChange={(v) => set(li.id, { taxRate: v === '' ? 0 : v })} className="h-8" /></td>
                <td className="px-2 py-2.5 text-right tabular-nums">{formatMoney(lineNet(li), currency)}</td>
                <td className="py-1.5 pr-1">
                  {!disabled && <button type="button" aria-label="Remove line" onClick={() => onChange(items.filter((x) => x.id !== li.id))} className="mt-1 rounded p-1.5 text-muted hover:bg-danger/10 hover:text-danger"><Trash2 size={13} /></button>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="flex flex-wrap items-start justify-between gap-3">
        {!disabled ? <Button size="xs" icon="Plus" onClick={() => onChange([...items, newLineItem()])}>Add line</Button> : <span />}
        <dl className="min-w-[220px] space-y-1 text-[13px]">
          <div className="flex justify-between gap-6"><dt className="text-muted">Subtotal</dt><dd className="tabular-nums">{formatMoney(t.subtotal, currency)}</dd></div>
          {t.discount > 0 && <div className="flex justify-between gap-6"><dt className="text-muted">Discount</dt><dd className="tabular-nums">−{formatMoney(t.discount, currency)}</dd></div>}
          <div className="flex justify-between gap-6"><dt className="text-muted">Tax</dt><dd className="tabular-nums">{formatMoney(t.tax, currency)}</dd></div>
          <div className="flex justify-between gap-6 border-t border-line pt-1 font-semibold"><dt>Total</dt><dd className="tabular-nums">{formatMoney(t.total, currency)}</dd></div>
        </dl>
      </div>
    </div>
  )
}
