import { useState, type ChangeEvent } from 'react'
import Modal from './Modal'
import { Field, inputCls } from './Field'
import { supabase } from '../lib/supabase'
import { toPaise, toRupees, parseMoney } from '../lib/money'
import { useSettings } from '../lib/settings'
import type { Variant } from '../lib/types'

export default function EditVariantModal({
  v, cost, onClose, onDone,
}: { v: Variant; cost: number; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({
    name: v.products.name, brand: v.products.brand ?? '', category: v.products.category ?? '', hsn: v.products.hsn_code ?? '',
    size: v.size, colour: v.colour, sku: v.sku, barcode: v.barcode,
    mrp: toRupees(v.mrp_paise), price: toRupees(v.selling_price_paise), cost: toRupees(cost),
    low: String(v.low_stock_level),
    gst: v.products.gst_rate == null ? 'auto' : String(v.products.gst_rate),
  })
  const [busy, setBusy] = useState(false)
  const { settings } = useSettings()
  const [error, setError] = useState('')
  const set = (k: keyof typeof f) => (e: ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value })

  const save = async () => {
    setError('')
    const mrp = parseMoney(f.mrp)
    const price = parseMoney(f.price)
    if (!f.name.trim()) return setError('Product name is required.')
    if (mrp === null || price === null) return setError('Enter valid prices.')
    if (price > mrp) return setError('Selling price cannot be higher than MRP.')
    setBusy(true)
    const { error: pe } = await supabase
      .from('products')
      .update({ name: f.name.trim(), brand: f.brand.trim() || null, category: f.category.trim() || null, hsn_code: f.hsn.trim() || null, gst_rate: f.gst === 'auto' ? null : Number(f.gst) })
      .eq('id', v.product_id)
    if (pe) { setBusy(false); return setError(pe.message) }
    const { error: ve } = await supabase.rpc('save_variant', {
      p_id: v.id, p_product_id: v.product_id, p_size: f.size, p_colour: f.colour, p_sku: f.sku, p_barcode: f.barcode,
      p_mrp_paise: toPaise(f.mrp), p_price_paise: toPaise(f.price), p_cost_paise: toPaise(f.cost),
      p_low_stock: parseInt(f.low) || 0, p_opening_stock: 0,
    })
    setBusy(false)
    if (ve) return setError(ve.message)
    onDone()
    onClose()
  }

  return (
    <Modal title="Edit item" onClose={onClose}>
      <div className="space-y-3">
        <p className="text-xs text-gray-500">Name, brand, category and HSN apply to all sizes and colours of this product.</p>
        <Field label="Product name"><input className={inputCls} value={f.name} onChange={set('name')} /></Field>
        <div className="grid gap-3 md:grid-cols-3">
          <Field label="Brand"><input className={inputCls} value={f.brand} onChange={set('brand')} /></Field>
          <Field label="Category"><input className={inputCls} value={f.category} onChange={set('category')} /></Field>
          <Field label="HSN code"><input className={inputCls} value={f.hsn} onChange={set('hsn')} /></Field>
        </div>
        <Field label="GST rate" hint="Auto uses the garment slab (5% up to Rs 2,500 per piece, 18% above). Pick a fixed rate for items that do not follow that rule.">
          <select className={inputCls} value={f.gst} onChange={(e) => setF({ ...f, gst: e.target.value })}>
            <option value="auto">Auto (garment slab)</option>
            {(settings?.allowed_gst_rates ?? [0, 5, 18, 40]).map((r) => <option key={r} value={String(r)}>{r}%</option>)}
          </select>
        </Field>
        <div className="grid gap-3 md:grid-cols-2">
          <Field label="Size"><input className={inputCls} value={f.size} onChange={set('size')} /></Field>
          <Field label="Colour"><input className={inputCls} value={f.colour} onChange={set('colour')} /></Field>
        </div>
        <div className="grid gap-3 md:grid-cols-2">
          <Field label="SKU"><input className={inputCls} value={f.sku} onChange={set('sku')} /></Field>
          <Field label="Barcode"><input className={inputCls} value={f.barcode} onChange={set('barcode')} /></Field>
        </div>
        <div className="grid gap-3 md:grid-cols-4">
          <Field label="MRP (Rs)"><input className={inputCls} inputMode="decimal" value={f.mrp} onChange={set('mrp')} /></Field>
          <Field label="Selling price (Rs)"><input className={inputCls} inputMode="decimal" value={f.price} onChange={set('price')} /></Field>
          <Field label="Purchase cost (Rs)"><input className={inputCls} inputMode="decimal" value={f.cost} onChange={set('cost')} /></Field>
          <Field label="Low-stock alert at"><input className={inputCls} inputMode="numeric" value={f.low} onChange={set('low')} /></Field>
        </div>
        <p className="text-xs text-gray-500">To change the quantity use the Stock button, so the change is logged.</p>
        {error && <p className="text-sm text-red-600">{error}</p>}
        <button onClick={save} disabled={busy} className="rounded bg-gray-900 px-4 py-2 text-white disabled:opacity-50">
          {busy ? 'Saving...' : 'Save'}
        </button>
      </div>
    </Modal>
  )
}
