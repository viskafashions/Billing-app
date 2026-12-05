import { useCallback, useEffect, useState } from 'react'
import { supabase } from '../lib/supabase'
import { formatINR, toPaise, toRupees } from '../lib/money'
import { useSettings } from '../lib/settings'
import { inputCls } from '../components/Field'

type Row = {
  id: string; sku: string; selling_price_paise: number; active: boolean
  products: { name: string; hsn_code: string | null; gst_rate: number | null }
}
type Form = { id: string | null; name: string; price: string; cost: string; gst: string; sac: string; active: boolean }

// Names to tap so you do not have to type them. You still enter the price yourself.
const SUGGESTED = [
  'Blouse stitching', 'Blouse stitching (lined / padded)', 'Lehenga stitching', 'Lehenga blouse', 'Saree fall and pico',
  'Salwar suit stitching', 'Kurti stitching', 'Gown stitching', 'Petticoat stitching', 'Alteration', 'Embroidery / hand work',
]
const blank = (gst = '5'): Form => ({ id: null, name: '', price: '', cost: '', gst, sac: '9988', active: true })

export default function Services() {
  const { settings } = useSettings()
  const regular = (settings?.gst_scheme ?? 'regular') === 'regular'
  const rates = settings?.allowed_gst_rates ?? [0, 5, 12, 18]
  const [rows, setRows] = useState<Row[]>([])
  const [costs, setCosts] = useState<Record<string, number>>({})
  const [form, setForm] = useState<Form>(blank())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [ok, setOk] = useState('')

  const load = useCallback(async () => {
    const v = await supabase
      .from('variants')
      .select('id, sku, selling_price_paise, active, products(name, hsn_code, gst_rate)')
      .eq('is_service', true)
      .order('created_at')
    if (v.error) return setError(`${v.error.message}. Has migration 0014 been run in Supabase?`)
    const list = (v.data ?? []) as unknown as Row[]
    setRows(list)
    const c = await supabase.from('variant_costs').select('variant_id, purchase_cost_paise').in('variant_id', list.map((r) => r.id))
    const m: Record<string, number> = {}
    ;((c.data ?? []) as { variant_id: string; purchase_cost_paise: number }[]).forEach((x) => { m[x.variant_id] = x.purchase_cost_paise })
    setCosts(m)
  }, [])
  useEffect(() => { load() }, [load])

  const isOther = rows.some((r) => r.id === form.id && (r.sku === 'SRV-OTHER' || r.sku === 'ITEM-OTHER'))

  const edit = (r: Row) =>
    setForm({
      id: r.id, name: r.products.name, price: toRupees(r.selling_price_paise), cost: costs[r.id] ? toRupees(costs[r.id]) : '',
      gst: String(r.products.gst_rate ?? 5), sac: r.products.hsn_code ?? '', active: r.active,
    })

  const save = async () => {
    setError(''); setOk('')
    if (!form.name.trim()) return setError('Give the service a name.')
    if (toPaise(form.price) <= 0) return setError('Enter the price (more than zero).')
    setBusy(true)
    const { error: e } = await supabase.rpc('save_service', {
      p_id: form.id, p_name: form.name, p_price_paise: toPaise(form.price), p_cost_paise: toPaise(form.cost),
      p_gst_rate: Number(form.gst), p_sac: form.sac, p_active: form.active,
    })
    setBusy(false)
    if (e) return setError(e.message)
    setOk(`${form.name.trim()} saved.`)
    setForm(blank(form.gst))
    load()
  }

  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-semibold">Services</h1>
      <p className="text-sm text-gray-600">
        Stitching and other services you charge for. They appear on the billing screen as buttons. On a bill the price can be changed
        for each customer. Services have no stock.
      </p>

      <section className="space-y-3 rounded border bg-white p-3">
        <h2 className="font-medium">{form.id ? 'Edit service' : 'Add a service'}</h2>
        {!form.id && (
          <div className="flex flex-wrap gap-2">
            {SUGGESTED.map((n) => (
              <button key={n} onClick={() => setForm({ ...form, name: n })} className="rounded border px-2 py-1 text-xs hover:bg-gray-50">{n}</button>
            ))}
          </div>
        )}
        <div className="grid gap-3 md:grid-cols-3">
          <label className="text-sm md:col-span-3">Name
            <input className={inputCls} disabled={isOther} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="e.g. Blouse stitching" />
          </label>
          <label className="text-sm">Price (₹) *
            <input className={inputCls} disabled={isOther} inputMode="decimal" value={form.price} onChange={(e) => setForm({ ...form, price: e.target.value })} placeholder="e.g. 800" />
          </label>
          <label className="text-sm">Our own cost (₹), optional
            <input className={inputCls} inputMode="decimal" value={form.cost} onChange={(e) => setForm({ ...form, cost: e.target.value })} placeholder="e.g. tailor's charge" />
          </label>
          <label className="text-sm">GST %
            <select className={inputCls} disabled={!regular} value={form.gst} onChange={(e) => setForm({ ...form, gst: e.target.value })}>
              {Array.from(new Set([...rates, Number(form.gst)])).sort((a, b) => a - b).map((x) => <option key={x} value={x}>{x}%</option>)}
            </select>
          </label>
          <label className="text-sm">SAC code
            <input className={inputCls} value={form.sac} onChange={(e) => setForm({ ...form, sac: e.target.value })} />
          </label>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={form.active} onChange={(e) => setForm({ ...form, active: e.target.checked })} />
            Show on the billing screen
          </label>
        </div>
        <p className="text-xs text-gray-500">
          The GST % (5%) and SAC code (9988) filled in are only a starting point. The right rate depends on your work (for example whether
          you supply the cloth). Please confirm with your accountant. The price includes GST, like all prices in this app.
        </p>
        {error && <p className="rounded bg-red-50 p-2 text-sm text-red-700">{error}</p>}
        {ok && <p className="rounded bg-green-50 p-2 text-sm text-green-800">{ok}</p>}
        <div className="flex gap-2">
          <button onClick={save} disabled={busy} className="rounded bg-gray-900 px-4 py-2 text-white disabled:opacity-40">
            {busy ? 'Saving...' : form.id ? 'Save changes' : 'Add service'}
          </button>
          {form.id && <button onClick={() => setForm(blank(form.gst))} className="rounded border px-4 py-2">Cancel</button>}
        </div>
      </section>

      <div className="overflow-x-auto rounded border bg-white">
        <table className="w-full text-left text-sm">
          <thead className="bg-gray-50 text-gray-600">
            <tr>
              <th className="p-2">Service</th><th className="p-2 text-right">Price</th><th className="p-2 text-right">Our cost</th>
              <th className="p-2">GST</th><th className="p-2">SAC</th><th className="p-2">On billing screen</th><th className="p-2"></th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} className="border-t">
                <td className="p-2 font-medium">{r.products.name}{(r.sku === 'SRV-OTHER' || r.sku === 'ITEM-OTHER') && <span className="ml-2 text-xs font-normal text-gray-500">({r.sku === 'ITEM-OTHER' ? 'for small things without a SKU, like fabric' : 'for jobs not in your list'}: you type the name and price when billing)</span>}</td>
                <td className="p-2 text-right">{r.sku === 'SRV-OTHER' || r.sku === 'ITEM-OTHER' ? 'typed on each bill' : formatINR(r.selling_price_paise)}</td>
                <td className="p-2 text-right">{costs[r.id] ? formatINR(costs[r.id]) : '-'}</td>
                <td className="p-2">{r.products.gst_rate ?? '-'}%</td>
                <td className="p-2">{r.products.hsn_code ?? '-'}</td>
                <td className="p-2">{r.active ? 'Yes' : 'Hidden'}</td>
                <td className="p-2"><button onClick={() => edit(r)} className="rounded border px-2 py-1">Edit</button></td>
              </tr>
            ))}
            {rows.length === 0 && <tr><td colSpan={7} className="p-4 text-gray-500">No services yet. Tap a name above, enter the price and press Add service.</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  )
}
