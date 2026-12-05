import { useEffect, useMemo, useState } from 'react'
import Modal from './Modal'
import { Field, inputCls } from './Field'
import { supabase } from '../lib/supabase'
import { fetchPaged } from '../lib/fetchPaged'
import { formatINR, parseMoney, toPaise } from '../lib/money'
import { CHANNELS } from '../lib/billing'
import { STATES } from '../lib/states'
import { useSettings } from '../lib/settings'
import type { Variant } from '../lib/types'

type Line = { v: Variant; qty: number }
const ORDER_CHANNELS = CHANNELS.filter(([k]) => k !== 'shop')

export default function NewOrderModal({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const { settings } = useSettings()
  const [catalog, setCatalog] = useState<Variant[]>([])
  const [lines, setLines] = useState<Line[]>([])
  const [q, setQ] = useState('')
  const [f, setF] = useState({
    phone: '', name: '', address: '', city: '', pincode: '', state: '', channel: 'website',
    payment: 'prepaid', shipping: '', courier: '', note: '',
  })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [created, setCreated] = useState<string | null>(null)

  const stateCode = f.state || settings?.state_code || ''
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value })

  useEffect(() => {
    fetchPaged<Variant>((a, b) =>
      supabase.from('variants').select('*, products(id, name, brand, category, hsn_code, gst_rate)').eq('active', true).eq('is_service', false).order('id').range(a, b)
    ).then(setCatalog).catch((e) => setError((e as Error).message))
  }, [])

  // Known customer: fill the name from the phone number
  useEffect(() => {
    const digits = f.phone.replace(/\D/g, '').slice(-10)
    if (digits.length !== 10) return
    supabase.from('customers').select('name').eq('phone', digits).maybeSingle().then(({ data }) => {
      if (data?.name) setF((cur) => (cur.name ? cur : { ...cur, name: data.name as string }))
    })
  }, [f.phone])

  const avail = (v: Variant) => v.stock - v.reserved
  const results = useMemo(() => {
    const t = q.trim().toLowerCase()
    if (!t) return []
    return catalog
      .filter((v) => [v.products.name, v.products.brand, v.size, v.colour, v.sku, v.barcode].some((x) => (x ?? '').toLowerCase().includes(t)))
      .slice(0, 8)
  }, [catalog, q])

  const add = (v: Variant) => {
    if (avail(v) < 1) return setError(`${v.products.name} ${v.size} ${v.colour} has no free stock (some may be reserved for other orders).`)
    setError('')
    if (!lines.some((l) => l.v.id === v.id)) setLines([...lines, { v, qty: 1 }])
    setQ('')
  }
  const submitScan = () => {
    const t = q.trim().toLowerCase()
    const exact = catalog.find((v) => v.barcode.toLowerCase() === t || v.sku.toLowerCase() === t)
    if (exact) add(exact)
    else if (results.length === 1) add(results[0])
  }
  const setQty = (id: string, n: number) =>
    setLines(lines.map((l) => (l.v.id === id ? { ...l, qty: Math.max(1, Math.min(Math.floor(n) || 1, avail(l.v))) } : l)))

  const goods = lines.reduce((s, l) => s + l.qty * l.v.selling_price_paise, 0)

  const save = async () => {
    setError('')
    if (lines.length === 0) return setError('Add at least one item.')
    const ship = f.shipping.trim() === '' ? 0 : parseMoney(f.shipping)
    if (ship === null || ship < 0) return setError('Shipping charge must be a number.')
    setBusy(true)
    const { data, error: e } = await supabase.rpc('create_order', {
      p_customer_phone: f.phone, p_customer_name: f.name, p_address: f.address, p_city: f.city, p_pincode: f.pincode,
      p_state_code: stateCode, p_channel: f.channel, p_payment_type: f.payment, p_shipping_paise: toPaise(f.shipping),
      p_courier: f.courier, p_note: f.note,
      p_items: lines.map((l) => ({ variant_id: l.v.id, qty: l.qty })),
    })
    setBusy(false)
    if (e) return setError(e.message)
    setCreated((data as { order_no: string }).order_no)
    onDone()
  }

  if (created) {
    return (
      <Modal title="Order saved" onClose={onClose}>
        <p className="mb-3">Order <b>{created}</b> was saved and the stock is reserved for it.</p>
        <button onClick={onClose} className="rounded bg-gray-900 px-4 py-2 text-white">Done</button>
      </Modal>
    )
  }

  return (
    <Modal title="New online order" onClose={onClose} wide>
      <div className="space-y-3">
        <div className="grid gap-3 md:grid-cols-3">
          <Field label="Customer phone *"><input className={inputCls} inputMode="tel" value={f.phone} onChange={set('phone')} /></Field>
          <Field label="Customer name *"><input className={inputCls} value={f.name} onChange={set('name')} /></Field>
          <Field label="Sold through">
            <select className={inputCls} value={f.channel} onChange={set('channel')}>
              {ORDER_CHANNELS.map(([k, label]) => <option key={k} value={k}>{label}</option>)}
            </select>
          </Field>
        </div>
        <Field label="Delivery address *"><textarea className={inputCls} rows={2} value={f.address} onChange={set('address')} /></Field>
        <div className="grid gap-3 md:grid-cols-3">
          <Field label="City"><input className={inputCls} value={f.city} onChange={set('city')} /></Field>
          <Field label="Pincode"><input className={inputCls} inputMode="numeric" value={f.pincode} onChange={set('pincode')} /></Field>
          <Field label="State *" hint="Decides CGST + SGST or IGST on the invoice">
            <select className={inputCls} value={stateCode} onChange={set('state')}>
              {STATES.map(([c, n]) => <option key={c} value={c}>{c} - {n}</option>)}
            </select>
          </Field>
        </div>
        <div className="grid gap-3 md:grid-cols-4">
          <Field label="Payment">
            <select className={inputCls} value={f.payment} onChange={set('payment')}>
              <option value="prepaid">Prepaid (already paid)</option>
              <option value="cod">Cash on delivery (COD)</option>
            </select>
          </Field>
          <Field label="Shipping charge (Rs)" hint="What the customer pays, GST included">
            <input className={inputCls} inputMode="decimal" value={f.shipping} onChange={set('shipping')} />
          </Field>
          <Field label="Courier (optional)"><input className={inputCls} value={f.courier} onChange={set('courier')} /></Field>
          <Field label="Note (optional)"><input className={inputCls} value={f.note} onChange={set('note')} /></Field>
        </div>

        <div className="relative">
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && submitScan()}
            placeholder="Scan or type name / size / colour to add an item"
            className="w-full rounded border-2 border-gray-400 px-3 py-2"
            autoComplete="off"
          />
          {results.length > 0 && (
            <div className="absolute z-10 mt-1 w-full overflow-hidden rounded border bg-white shadow">
              {results.map((v) => (
                <button key={v.id} onClick={() => add(v)} disabled={avail(v) < 1} className="flex w-full items-center justify-between gap-2 border-b px-3 py-2 text-left hover:bg-gray-50 disabled:opacity-40">
                  <span><b>{v.products.name}</b> <span className="text-gray-600">{[v.size, v.colour].filter(Boolean).join(' / ')}</span></span>
                  <span className="whitespace-nowrap text-sm">{formatINR(v.selling_price_paise)} · {avail(v) < 1 ? 'no free stock' : `${avail(v)} free`}</span>
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="overflow-x-auto rounded border">
          <table className="w-full text-left text-sm">
            <thead className="bg-gray-50 text-gray-600"><tr><th className="p-2">Item</th><th className="p-2">Qty</th><th className="p-2 text-right">Price</th><th className="p-2"></th></tr></thead>
            <tbody>
              {lines.map((l) => (
                <tr key={l.v.id} className="border-t">
                  <td className="p-2">
                    <div className="font-medium">{l.v.products.name}</div>
                    <div className="text-xs text-gray-500">{[l.v.size, l.v.colour].filter(Boolean).join(' / ')} · {avail(l.v)} free</div>
                  </td>
                  <td className="p-2"><input value={l.qty} inputMode="numeric" onFocus={(e) => e.target.select()} onChange={(e) => setQty(l.v.id, parseInt(e.target.value))} className="w-16 rounded border px-2 py-1" /></td>
                  <td className="p-2 text-right whitespace-nowrap">{formatINR(l.qty * l.v.selling_price_paise)}</td>
                  <td className="p-2"><button onClick={() => setLines(lines.filter((x) => x.v.id !== l.v.id))} className="rounded border px-2 py-1">✕</button></td>
                </tr>
              ))}
              {lines.length === 0 && <tr><td colSpan={4} className="p-3 text-gray-500">No items yet.</td></tr>}
            </tbody>
          </table>
        </div>
        <p className="text-sm text-gray-600">
          Goods at today's prices: <b>{formatINR(goods)}</b>. Discounts and the GST rate are set when you make the invoice.
        </p>
        {error && <p className="text-sm text-red-600">{error}</p>}
        <button onClick={save} disabled={busy || lines.length === 0} className="rounded bg-gray-900 px-4 py-2 text-white disabled:opacity-40">
          {busy ? 'Saving...' : 'Save order and reserve stock'}
        </button>
      </div>
    </Modal>
  )
}
