import { useEffect, useMemo, useState } from 'react'
import { Modal } from '#/components/ui/Modal'
import { Button } from '#/components/ui/Button'
import { Field, Input, NumberInput, SearchInput, Select, Switch, Textarea } from '#/components/ui/controls'
import { Segmented } from '#/components/ui/misc'
import { confirmDialog, toast } from '#/utils/toast'
import type { Ref } from '../../types'
import { formatMoney } from '../../billing/math'
import { deleteProduct, saveProduct, useProductStore } from '../../billing/store'
import { associate, syncLinks } from '../../relations/store'
import { useWsCollection } from '../../persist'
import { useIdsLinkedTo, useRefsOf } from '../hooks'
import { LinksField } from '../LinksField'
import { CURRENCIES } from './LineItemsEditor'

/**
 * Create / edit a product, or — opened from a record — link an existing product to it (reuse before creating a new one).
 */
export function ProductDialog({ productId, links: initialLinks, onClose }: { productId?: string; links: Ref[]; onClose: () => void }) {
  const products = useWsCollection(useProductStore)
  const existing = products.find((p) => p.id === productId)
  const savedLinks = useRefsOf(productId ? { kind: 'product', id: productId } : null, 'record')
  const fromRecord = !productId && initialLinks.length > 0
  const alreadyLinked = useIdsLinkedTo(initialLinks, 'product')
  const [tab, setTab] = useState<'existing' | 'new'>(fromRecord && products.length ? 'existing' : 'new')
  const [q, setQ] = useState('')
  const [name, setName] = useState(existing?.name ?? '')
  const [description, setDescription] = useState(existing?.description ?? '')
  const [price, setPrice] = useState<number | ''>(existing?.price ?? '')
  const [currency, setCurrency] = useState(existing?.currency ?? 'USD')
  const [sku, setSku] = useState(existing?.sku ?? '')
  const [unit, setUnit] = useState(existing?.unit ?? '')
  const [taxRate, setTaxRate] = useState<number | ''>(existing?.taxRate ?? '')
  const [active, setActive] = useState(existing?.active ?? true)
  const [links, setLinks] = useState<Ref[]>(initialLinks)
  useEffect(() => { if (productId) setLinks(savedLinks) }, [productId, savedLinks.length]) // eslint-disable-line react-hooks/exhaustive-deps

  const list = useMemo(() => products.filter((p) => p.active && !alreadyLinked.has(p.id) && `${p.name} ${p.sku ?? ''} ${p.description ?? ''}`.toLowerCase().includes(q.toLowerCase())), [products, q, alreadyLinked])
  const dupe = !existing && name.trim() && products.find((p) => p.name.trim().toLowerCase() === name.trim().toLowerCase())

  const save = () => {
    if (!name.trim()) return void toast.warning('Give the product a name')
    if (price === '' || price < 0) return void toast.warning('Enter a price (0 or more)')
    const p = saveProduct({ id: existing?.id, name: name.trim(), description: description.trim() || undefined, price, currency, sku: sku.trim() || undefined, unit: unit.trim() || undefined, taxRate: taxRate === '' ? undefined : taxRate, active }, existing ? [] : links)
    if (existing) syncLinks({ kind: 'product', id: p.id }, links)
    toast.success(existing ? 'Product saved' : 'Product created', p.name)
    onClose()
  }
  const linkExisting = (id: string) => {
    for (const l of initialLinks) associate({ kind: 'product', id }, l)
    toast.success('Product linked')
  }

  return (
    <Modal open onClose={onClose} title={existing ? existing.name : fromRecord ? 'Products' : 'New product'} size="md"
      footer={
        tab === 'existing' && fromRecord ? <Button variant="primary" onClick={onClose}>Done</Button> : (
          <>
            {existing && <Button variant="ghost" icon="Trash2" className="mr-auto" onClick={async () => { if (await confirmDialog({ title: `Delete ${existing.name}?`, message: 'Invoices and quotes that use it keep their lines.', confirmLabel: 'Delete', danger: true })) { deleteProduct(existing.id); onClose() } }}>Delete</Button>}
            <Button onClick={onClose}>Cancel</Button>
            <Button variant="primary" onClick={save}>{existing ? 'Save' : 'Create product'}</Button>
          </>
        )
      }>
      <div className="space-y-3.5">
        {fromRecord && <Segmented value={tab} onChange={setTab} options={[{ id: 'existing', label: 'Link existing', icon: 'Link2' }, { id: 'new', label: 'Create new', icon: 'Plus' }]} />}
        {tab === 'existing' && fromRecord ? (
          <>
            <SearchInput value={q} onChange={setQ} placeholder="Search products…" />
            {list.length === 0 ? <p className="py-4 text-center text-[13px] text-muted">{products.length ? 'No other products match.' : 'No products yet — create one.'}</p> : (
              <ul className="space-y-1">
                {list.map((p) => (
                  <li key={p.id} className="flex items-center gap-2 rounded-lg border border-line px-3 py-2 text-[13px]">
                    <span className="min-w-0 flex-1 truncate font-medium">{p.name}</span>
                    <span className="text-muted tabular-nums">{formatMoney(p.price, p.currency)}{p.unit ? ` / ${p.unit}` : ''}</span>
                    <Button size="xs" variant="soft" icon="Link2" onClick={() => linkExisting(p.id)}>Link</Button>
                  </li>
                ))}
              </ul>
            )}
          </>
        ) : (
          <>
            <Field label="Name" required error={dupe ? `"${dupe.name}" already exists — link it instead of creating a duplicate.` : undefined}><Input data-autofocus value={name} onChange={(e) => setName(e.target.value)} /></Field>
            <Field label="Description"><Textarea value={description} onChange={(e) => setDescription(e.target.value)} rows={3} /></Field>
            <div className="grid gap-3 sm:grid-cols-3">
              <Field label="Price" required><NumberInput value={price} min={0} onChange={setPrice} /></Field>
              <Field label="Currency"><Select value={currency} onChange={(e) => setCurrency(e.target.value)} searchable>{CURRENCIES.map((c) => <option key={c} value={c}>{c}</option>)}</Select></Field>
              <Field label="Tax %"><NumberInput value={taxRate} min={0} max={100} onChange={setTaxRate} /></Field>
              <Field label="Unit"><Input value={unit} onChange={(e) => setUnit(e.target.value)} placeholder="hour, seat, item" /></Field>
              <Field label="SKU"><Input value={sku} onChange={(e) => setSku(e.target.value)} /></Field>
              <Field label="Available"><div className="pt-1.5"><Switch checked={active} onChange={setActive} label={active ? 'Active' : 'Archived'} /></div></Field>
            </div>
            <LinksField value={links} onChange={setLinks} />
          </>
        )}
      </div>
    </Modal>
  )
}
