import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { inputCls } from '../components/Field'

type Item = { title: string; variant: string | null; sku: string | null; qty: number; price_paise: number }
type Row = {
  shopify_order_id: string; name: string; ordered_at: string | null; cancelled_at: string | null
  customer_name: string | null; phone: string | null; city: string | null; state: string | null
  total_paise: number; payment_status: string | null; fulfillment_status: string | null; items: Item[]
}

const rupees = (p: number) => '₹' + (p / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const day = (t: string | null) => (t ? new Date(t).toLocaleDateString('en-IN', { dateStyle: 'medium' }) : '')

export default function ShopifyHistory() {
  const [rows, setRows] = useState<Row[]>([])
  const [total, setTotal] = useState(0)
  const [q, setQ] = useState('')
  const [err, setErr] = useState('')
  const [impErr, setImpErr] = useState('')
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState('')
  const [note, setNote] = useState('')

  const load = useCallback(async () => {
    const term = q.trim().replace(/[%,()]/g, ' ')
    let query = supabase.from('shopify_order_history')
      .select('shopify_order_id, name, ordered_at, cancelled_at, customer_name, phone, city, state, total_paise, payment_status, fulfillment_status, items', { count: 'exact' })
      .order('ordered_at', { ascending: false }).limit(100)
    if (term) query = query.or(`name.ilike.%${term}%,customer_name.ilike.%${term}%,phone.ilike.%${term}%`)
    const { data, error, count } = await query
    if (error) { setErr(`${error.message}. Has migration 0010 been run in Supabase?`); return }
    setErr(''); setRows((data ?? []) as Row[]); setTotal(count ?? 0)
  }, [q])
  useEffect(() => { const t = setTimeout(load, 250); return () => clearTimeout(t) }, [load])

  const importAll = async () => {
    setBusy(true); setNote(''); setImpErr('')
    let cursor: string | null = null
    let n = 0
    try {
      for (let round = 0; round < 500; round++) {
        setProgress(`Copied ${n} orders so far... keep this page open.`)
        const { data, error } = await supabase.functions.invoke('shopify-sync', { body: { action: 'import-history', cursor } })
        if (error) {
          let detail = ''
          try { const c = (error as { context?: Response }).context; if (c) detail = ' ' + (await c.text()).slice(0, 300) } catch { /* ignore */ }
          throw new Error(error.message + detail)
        }
        const r = data as { ok?: boolean; error?: string; done?: boolean; cursor?: string | null; imported?: number; note?: string }
        if (!r.ok) throw new Error(r.error ?? 'Shopify did not answer')
        n += r.imported ?? 0
        if (r.note) setNote(r.note)
        if (r.done) { setProgress(`Done. ${n} orders copied.`); break }
        cursor = r.cursor ?? null
      }
    } catch (e) {
      setImpErr(`${(e as Error).message}. You can press the button again: orders already copied are not doubled, but it starts from the beginning.`)
      setProgress('')
    }
    setBusy(false)
    load()
  }

  return (
    <div className="space-y-4 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-xl font-semibold">Past Shopify orders</h1>
        <Link to="/shopify" className="text-sm underline">Back to Shopify</Link>
      </div>
      <p className="text-sm text-gray-600">
        A read-only copy of your old Shopify orders, to look up what a customer bought before. These do not change stock, bills, GST or reports.
      </p>
      <section className="space-y-2 rounded border bg-white p-3">
        <button onClick={importAll} disabled={busy} className="rounded bg-gray-900 px-3 py-2 text-sm text-white disabled:opacity-40">
          {busy ? 'Copying...' : 'Copy all past orders from Shopify'}
        </button>
        {progress && <p className="text-sm text-gray-700">{progress}</p>}
        {note && <p className="rounded bg-amber-50 p-2 text-sm text-amber-900">{note}</p>}
        {impErr && <p className="rounded bg-red-50 p-2 text-sm text-red-700">Copy failed: {impErr}</p>}
        {err && <p className="rounded bg-red-50 p-2 text-sm text-red-700">{err}</p>}
      </section>
      <input className={inputCls} placeholder="Search order no., customer name or phone" value={q} onChange={(e) => setQ(e.target.value)} />
      <p className="text-xs text-gray-500">{total} orders saved{q ? ' match your search' : ''}. Showing the latest {rows.length}.</p>
      <div className="overflow-x-auto rounded border bg-white">
        <table className="w-full text-left text-sm">
          <thead className="bg-gray-50"><tr>
            <th className="p-2">Order</th><th className="p-2">Date</th><th className="p-2">Customer</th>
            <th className="p-2">Items</th><th className="p-2 text-right">Total</th><th className="p-2">Status</th>
          </tr></thead>
          <tbody>
            {rows.length === 0 && <tr><td className="p-3 text-gray-500" colSpan={6}>No past orders saved yet.</td></tr>}
            {rows.map((r) => (
              <tr key={r.shopify_order_id} className="border-t align-top">
                <td className="p-2 font-medium">{r.name}</td>
                <td className="p-2">{day(r.ordered_at)}</td>
                <td className="p-2">{r.customer_name ?? '—'}<div className="text-xs text-gray-500">{r.phone ?? ''} {r.city ?? ''}</div></td>
                <td className="p-2 text-xs">
                  {r.items.map((i, k) => <div key={k}>{i.qty} × {i.title}{i.variant ? ` (${i.variant})` : ''}{i.sku ? ` [${i.sku}]` : ''}</div>)}
                </td>
                <td className="p-2 text-right">{rupees(r.total_paise)}</td>
                <td className="p-2 text-xs">
                  {r.cancelled_at ? 'Cancelled' : r.fulfillment_status ?? ''}
                  <div className="text-gray-500">{r.payment_status ?? ''}</div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}
