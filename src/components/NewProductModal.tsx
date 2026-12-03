import { useState, type ChangeEvent } from 'react'
import Modal from './Modal'
import { Field, inputCls } from './Field'
import { supabase } from '../lib/supabase'
import { toPaise, parseMoney } from '../lib/money'
import { useSettings } from '../lib/settings'

const list = (s: string) => s.split(',').map((x) => x.trim()).filter(Boolean)

export default function NewProductModal({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({
    name: '', brand: '', category: '', hsn: '', sizes: '', colours: '',
    mrp: '', price: '', cost: '', stock: '0', low: '2', gst: 'auto',
  })
  const [busy, setBusy] = useState(false)
  const { settings } = useSettings()
  const [errors, setErrors] = useState<string[]>([])
  const set = (k: keyof typeof f) => (e: ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value })

  const sizes = list(f.sizes).length ? list(f.sizes) : ['']
  const colours = list(f.colours).length ? list(f.colours) : ['']
  const count = sizes.length * colours.length

  const save = async () => {
    setErrors([])
    const mrp = parseMoney(f.mrp)
    const price = parseMoney(f.price)
    if (!f.name.trim()) return setErrors(['Enter the product name.'])
    if (mrp === null || mrp <= 0) return setErrors(['Enter a valid MRP.'])
    if (price === null || price <= 0) return setErrors(['Enter a valid selling price.'])
    if (price > mrp) return setErrors(['Selling price cannot be higher than MRP.'])

    setBusy(true)
    const { data: pid, error } = await supabase.rpc('get_or_create_product', {
      p_name: f.name, p_brand: f.brand, p_category: f.category, p_hsn: f.hsn,
    })
    if (error) {
      setBusy(false)
      return setErrors([error.message])
    }
    if (f.gst !== 'auto') {
      await supabase.from('products').update({ gst_rate: Number(f.gst) }).eq('id', pid as string)
    }
    const errs: string[] = []
    for (const s of sizes) {
      for (const c of colours) {
        const { error: e } = await supabase.rpc('save_variant', {
          p_id: null, p_product_id: pid, p_size: s, p_colour: c, p_sku: '', p_barcode: '',
          p_mrp_paise: toPaise(f.mrp), p_price_paise: toPaise(f.price), p_cost_paise: toPaise(f.cost),
          p_low_stock: parseInt(f.low) || 0, p_opening_stock: parseInt(f.stock) || 0,
        })
        if (e) errs.push(`${s || '-'} / ${c || '-'}: ${e.message}`)
      }
    }
    setBusy(false)
    onDone()
    if (errs.length) setErrors(errs)
    else onClose()
  }

  return (
    <Modal title="Add product" onClose={onClose}>
      <div className="space-y-3">
        <Field label="Product name *"><input className={inputCls} value={f.name} onChange={set('name')} placeholder="Cotton Shirt" /></Field>
        <div className="grid gap-3 md:grid-cols-3">
          <Field label="Brand"><input className={inputCls} value={f.brand} onChange={set('brand')} /></Field>
          <Field label="Category"><input className={inputCls} value={f.category} onChange={set('category')} placeholder="Shirts" /></Field>
          <Field label="HSN code"><input className={inputCls} value={f.hsn} onChange={set('hsn')} placeholder="6205" /></Field>
        </div>
        <Field label="GST rate" hint="Auto uses the garment slab (5% up to Rs 2,500 per piece, 18% above). Pick a fixed rate for items that do not follow that rule.">
          <select className={inputCls} value={f.gst} onChange={(e) => setF({ ...f, gst: e.target.value })}>
            <option value="auto">Auto (garment slab)</option>
            {(settings?.allowed_gst_rates ?? [0, 5, 18, 40]).map((r) => <option key={r} value={String(r)}>{r}%</option>)}
          </select>
        </Field>
        <div className="grid gap-3 md:grid-cols-2">
          <Field label="Sizes (comma separated)" hint="Example: S, M, L, XL. Leave empty for no size.">
            <input className={inputCls} value={f.sizes} onChange={set('sizes')} placeholder="S, M, L" />
          </Field>
          <Field label="Colours (comma separated)" hint="Example: Blue, White">
            <input className={inputCls} value={f.colours} onChange={set('colours')} placeholder="Blue, White" />
          </Field>
        </div>
        <div className="grid gap-3 md:grid-cols-3">
          <Field label="MRP (Rs) *"><input className={inputCls} inputMode="decimal" value={f.mrp} onChange={set('mrp')} /></Field>
          <Field label="Selling price (Rs) *"><input className={inputCls} inputMode="decimal" value={f.price} onChange={set('price')} /></Field>
          <Field label="Purchase cost (Rs)"><input className={inputCls} inputMode="decimal" value={f.cost} onChange={set('cost')} /></Field>
        </div>
        <div className="grid gap-3 md:grid-cols-2">
          <Field label="Opening stock per variant"><input className={inputCls} inputMode="numeric" value={f.stock} onChange={set('stock')} /></Field>
          <Field label="Low-stock alert at"><input className={inputCls} inputMode="numeric" value={f.low} onChange={set('low')} /></Field>
        </div>
        <p className="text-sm text-gray-600">
          This will create <b>{count}</b> variant(s). SKU and barcode are made automatically.
          You can edit each variant later.
        </p>
        {errors.length > 0 && (
          <ul className="list-disc space-y-1 pl-5 text-sm text-red-600">
            {errors.map((e, i) => <li key={i}>{e}</li>)}
          </ul>
        )}
        <button onClick={save} disabled={busy} className="rounded bg-gray-900 px-4 py-2 text-white disabled:opacity-50">
          {busy ? 'Saving...' : `Create ${count} variant(s)`}
        </button>
      </div>
    </Modal>
  )
}
