import { Fragment, useCallback, useEffect, useMemo, useState } from 'react'
import { supabase } from '../lib/supabase'
import { fetchPaged } from '../lib/fetchPaged'
import { formatINR, parseMoney, toPaise, toRupees } from '../lib/money'
import type { Variant } from '../lib/types'
import { Field, inputCls } from '../components/Field'
import Modal from '../components/Modal'

type Supplier = { id: string; name: string; phone: string | null; gstin: string | null; address: string | null; active: boolean }
type PurchaseRow = {
  id: string; bill_no: string | null; bill_date: string; total_paise: number; paid_paise: number
  payment_mode: string | null; suppliers: { name: string } | null
}
type PItem = { id: string; qty: number; unit_cost_paise: number; line_total_paise: number; variants: { size: string; colour: string; products: { name: string } } | null }
type Line = { v: Variant; qty: string; cost: string }

const todayIST = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })

export default function Purchases() {
  const [suppliers, setSuppliers] = useState<Supplier[]>([])
  const [catalog, setCatalog] = useState<Variant[]>([])
  const [costs, setCosts] = useState<Record<string, number>>({})
  const [history, setHistory] = useState<PurchaseRow[]>([])
  const [error, setError] = useState('')
  const [supplierId, setSupplierId] = useState('')
  const [billNo, setBillNo] = useState('')
  const [billDate, setBillDate] = useState(todayIST())
  const [lines, setLines] = useState<Line[]>([])
  const [q, setQ] = useState('')
  const [paid, setPaid] = useState('')
  const [payMode, setPayMode] = useState('cash')
  const [note, setNote] = useState('')
  const [updateCost, setUpdateCost] = useState(true)
  const [busy, setBusy] = useState(false)
  const [okMsg, setOkMsg] = useState('')
  const [showSup, setShowSup] = useState(false)
  const [sup, setSup] = useState({ name: '', phone: '', gstin: '', address: '' })
  const [supErr, setSupErr] = useState('')
  const [openId, setOpenId] = useState<string | null>(null)
  const [openItems, setOpenItems] = useState<PItem[]>([])

  const load = useCallback(async () => {
    try {
      const s = await supabase.from('suppliers').select('*').eq('active', true).order('name')
      if (s.error) throw new Error(s.error.message)
      setSuppliers((s.data ?? []) as Supplier[])
      const variants = await fetchPaged<Variant>((a, b) =>
        supabase.from('variants').select('*, products(id, name, brand, category, hsn_code, gst_rate)').eq('active', true).eq('is_service', false).order('id').range(a, b)
      )
      setCatalog(variants)
      const c = await fetchPaged<{ variant_id: string; purchase_cost_paise: number }>((a, b) =>
        supabase.from('variant_costs').select('variant_id, purchase_cost_paise').order('variant_id').range(a, b)
      )
      const map: Record<string, number> = {}
      c.forEach((x) => (map[x.variant_id] = x.purchase_cost_paise))
      setCosts(map)
      const h = await supabase
        .from('purchases')
        .select('id, bill_no, bill_date, total_paise, paid_paise, payment_mode, suppliers(name)')
        .order('created_at', { ascending: false })
        .limit(30)
      if (h.error) throw new Error(h.error.message)
      setHistory((h.data ?? []) as unknown as PurchaseRow[])
      setError('')
    } catch (e) {
      setError((e as Error).message)
    }
  }, [])

  useEffect(() => { load() }, [load])

  const results = useMemo(() => {
    const t = q.trim().toLowerCase()
    if (!t) return []
    return catalog
      .filter((v) => [v.products.name, v.products.brand, v.size, v.colour, v.sku, v.barcode].some((x) => (x ?? '').toLowerCase().includes(t)))
      .slice(0, 8)
  }, [catalog, q])

  const addVariant = (v: Variant) => {
    if (!lines.some((l) => l.v.id === v.id)) {
      setLines([...lines, { v, qty: '1', cost: toRupees(costs[v.id] ?? 0) }])
    }
    setQ('')
  }
  const submitScan = () => {
    const t = q.trim().toLowerCase()
    const exact = catalog.find((v) => v.barcode.toLowerCase() === t || v.sku.toLowerCase() === t)
    if (exact) addVariant(exact)
    else if (results.length === 1) addVariant(results[0])
  }
  const setLine = (id: string, patch: Partial<Line>) => setLines(lines.map((l) => (l.v.id === id ? { ...l, ...patch } : l)))

  const total = lines.reduce((s, l) => s + (parseInt(l.qty) || 0) * toPaise(l.cost), 0)
  const paidPaise = toPaise(paid)

  const save = async () => {
    setError(''); setOkMsg('')
    if (!supplierId) return setError('Choose a supplier.')
    if (lines.length === 0) return setError('Add at least one item.')
    for (const l of lines) {
      if (!(parseInt(l.qty) >= 1)) return setError('Every quantity must be at least 1.')
      const c = parseMoney(l.cost)
      if (c === null || c < 0) return setError('Every cost must be a number.')
    }
    if (paidPaise > total) return setError('Paid amount is more than the purchase total.')
    setBusy(true)
    const { error: e } = await supabase.rpc('create_purchase', {
      p_supplier_id: supplierId,
      p_bill_no: billNo,
      p_bill_date: billDate,
      p_items: lines.map((l) => ({ variant_id: l.v.id, qty: parseInt(l.qty), unit_cost_paise: toPaise(l.cost) })),
      p_paid_paise: paidPaise,
      p_payment_mode: paidPaise > 0 ? payMode : null,
      p_note: note,
      p_update_cost: updateCost,
    })
    setBusy(false)
    if (e) return setError(e.message)
    setOkMsg(`Purchase saved. Stock increased for ${lines.length} item(s).`)
    setLines([]); setBillNo(''); setPaid(''); setNote('')
    load()
  }

  const addSupplier = async () => {
    setSupErr('')
    if (!sup.name.trim()) return setSupErr('Enter the supplier name.')
    const { data, error: e } = await supabase
      .from('suppliers')
      .insert({ name: sup.name.trim(), phone: sup.phone.trim() || null, gstin: sup.gstin.trim().toUpperCase() || null, address: sup.address.trim() || null })
      .select()
      .single()
    if (e) return setSupErr(e.message)
    setSup({ name: '', phone: '', gstin: '', address: '' })
    setShowSup(false)
    await load()
    setSupplierId((data as Supplier).id)
  }

  const toggle = async (id: string) => {
    if (openId === id) return setOpenId(null)
    setOpenId(id)
    const { data } = await supabase
      .from('purchase_items')
      .select('id, qty, unit_cost_paise, line_total_paise, variants(size, colour, products(name))')
      .eq('purchase_id', id)
    setOpenItems((data ?? []) as unknown as PItem[])
  }

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold">Purchases (stock in)</h1>
      {error && <p className="text-sm text-red-600">{error}</p>}
      {okMsg && <p className="rounded border border-green-300 bg-green-50 px-3 py-2 text-sm text-green-900">{okMsg}</p>}

      <section className="space-y-3 rounded border bg-white p-3">
        <h2 className="font-semibold">New purchase</h2>
        <div className="grid gap-3 md:grid-cols-4">
          <Field label="Supplier *">
            <div className="flex gap-1">
              <select className={inputCls} value={supplierId} onChange={(e) => setSupplierId(e.target.value)}>
                <option value="">Choose...</option>
                {suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
              <button onClick={() => setShowSup(true)} className="rounded border px-2 text-sm whitespace-nowrap">+ New</button>
            </div>
          </Field>
          <Field label="Supplier bill no."><input className={inputCls} value={billNo} onChange={(e) => setBillNo(e.target.value)} /></Field>
          <Field label="Bill date"><input type="date" className={inputCls} value={billDate} onChange={(e) => setBillDate(e.target.value)} /></Field>
        </div>

        <div className="relative">
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && submitScan()}
            placeholder="Scan barcode or type name / size / colour to add an item"
            className="w-full rounded border-2 border-gray-400 px-3 py-2"
            autoComplete="off"
          />
          {results.length > 0 && (
            <div className="absolute z-10 mt-1 w-full overflow-hidden rounded border bg-white shadow">
              {results.map((v) => (
                <button key={v.id} onClick={() => addVariant(v)} className="flex w-full items-center justify-between gap-2 border-b px-3 py-2 text-left hover:bg-gray-50">
                  <span><b>{v.products.name}</b> <span className="text-gray-600">{[v.size, v.colour].filter(Boolean).join(' / ')}</span></span>
                  <span className="text-sm text-gray-500">{v.stock} in stock</span>
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="overflow-x-auto rounded border">
          <table className="w-full text-left text-sm">
            <thead className="bg-gray-50 text-gray-600">
              <tr><th className="p-2">Item</th><th className="p-2">Qty</th><th className="p-2">Cost each (Rs)</th><th className="p-2 text-right">Amount</th><th className="p-2"></th></tr>
            </thead>
            <tbody>
              {lines.map((l) => (
                <tr key={l.v.id} className="border-t">
                  <td className="p-2">
                    <div className="font-medium">{l.v.products.name}</div>
                    <div className="text-xs text-gray-500">{[l.v.size, l.v.colour].filter(Boolean).join(' / ')} · {l.v.stock} in stock now</div>
                  </td>
                  <td className="p-2"><input value={l.qty} inputMode="numeric" onChange={(e) => setLine(l.v.id, { qty: e.target.value })} className="w-20 rounded border px-2 py-1" /></td>
                  <td className="p-2"><input value={l.cost} inputMode="decimal" onChange={(e) => setLine(l.v.id, { cost: e.target.value })} className="w-28 rounded border px-2 py-1" /></td>
                  <td className="p-2 text-right whitespace-nowrap">{formatINR((parseInt(l.qty) || 0) * toPaise(l.cost))}</td>
                  <td className="p-2"><button onClick={() => setLines(lines.filter((x) => x.v.id !== l.v.id))} className="rounded border px-2 py-1">✕</button></td>
                </tr>
              ))}
              {lines.length === 0 && <tr><td colSpan={5} className="p-3 text-gray-500">No items yet.</td></tr>}
            </tbody>
          </table>
        </div>

        <div className="grid gap-3 md:grid-cols-4">
          <Field label="Paid now (Rs)" hint="Leave empty if you will pay later"><input className={inputCls} inputMode="decimal" value={paid} onChange={(e) => setPaid(e.target.value)} /></Field>
          <Field label="Paid by">
            <select className={inputCls} value={payMode} onChange={(e) => setPayMode(e.target.value)}>
              <option value="cash">Cash</option><option value="upi">UPI</option><option value="card">Card</option><option value="bank">Bank transfer</option>
            </select>
          </Field>
          <Field label="Note"><input className={inputCls} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
          <label className="flex items-end gap-2 pb-2 text-sm">
            <input type="checkbox" checked={updateCost} onChange={(e) => setUpdateCost(e.target.checked)} /> Update item cost price
          </label>
        </div>
        <p className="text-lg font-semibold">
          Total {formatINR(total)}
          {total > 0 && <span className="ml-3 text-sm font-normal text-gray-600">Balance to pay supplier: {formatINR(Math.max(total - paidPaise, 0))}</span>}
        </p>
        <button onClick={save} disabled={busy || lines.length === 0} className="rounded bg-gray-900 px-4 py-2 text-white disabled:opacity-40">
          {busy ? 'Saving...' : 'Save purchase and add stock'}
        </button>
      </section>

      <section className="space-y-2">
        <h2 className="font-semibold">Recent purchases</h2>
        <div className="overflow-x-auto rounded border bg-white">
          <table className="w-full text-left text-sm">
            <thead className="bg-gray-50 text-gray-600">
              <tr><th className="p-2">Date</th><th className="p-2">Supplier</th><th className="p-2">Bill no.</th><th className="p-2 text-right">Total</th><th className="p-2 text-right">Paid</th><th className="p-2 text-right">Balance</th></tr>
            </thead>
            <tbody>
              {history.map((p) => (
                <Fragment key={p.id}>
                  <tr onClick={() => toggle(p.id)} className="cursor-pointer border-t hover:bg-gray-50">
                    <td className="p-2 whitespace-nowrap">{p.bill_date}</td>
                    <td className="p-2">{p.suppliers?.name}</td>
                    <td className="p-2">{p.bill_no || '-'}</td>
                    <td className="p-2 text-right whitespace-nowrap">{formatINR(p.total_paise)}</td>
                    <td className="p-2 text-right whitespace-nowrap">{formatINR(p.paid_paise)}</td>
                    <td className={`p-2 text-right whitespace-nowrap ${p.total_paise > p.paid_paise ? 'font-medium text-red-700' : ''}`}>{formatINR(p.total_paise - p.paid_paise)}</td>
                  </tr>
                  {openId === p.id && (
                    <tr key={p.id + '-d'} className="border-t bg-gray-50">
                      <td colSpan={6} className="p-3">
                        {openItems.map((i) => (
                          <div key={i.id} className="text-xs">
                            {i.variants?.products.name} {[i.variants?.size, i.variants?.colour].filter(Boolean).join(' / ')} · {i.qty} x {formatINR(i.unit_cost_paise)} = {formatINR(i.line_total_paise)}
                          </div>
                        ))}
                      </td>
                    </tr>
                  )}
                </Fragment>
              ))}
              {history.length === 0 && <tr><td colSpan={6} className="p-3 text-gray-500">No purchases yet.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>

      {showSup && (
        <Modal title="New supplier" onClose={() => setShowSup(false)}>
          <div className="space-y-3">
            <Field label="Name *"><input className={inputCls} value={sup.name} onChange={(e) => setSup({ ...sup, name: e.target.value })} /></Field>
            <div className="grid gap-3 md:grid-cols-2">
              <Field label="Phone"><input className={inputCls} value={sup.phone} onChange={(e) => setSup({ ...sup, phone: e.target.value })} /></Field>
              <Field label="GSTIN"><input className={inputCls} value={sup.gstin} onChange={(e) => setSup({ ...sup, gstin: e.target.value })} /></Field>
            </div>
            <Field label="Address"><input className={inputCls} value={sup.address} onChange={(e) => setSup({ ...sup, address: e.target.value })} /></Field>
            {supErr && <p className="text-sm text-red-600">{supErr}</p>}
            <button onClick={addSupplier} className="rounded bg-gray-900 px-4 py-2 text-white">Save supplier</button>
          </div>
        </Modal>
      )}
    </div>
  )
}
