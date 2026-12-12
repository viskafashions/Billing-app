import { Fragment, useCallback, useEffect, useRef, useState } from 'react'
import { supabase } from '../lib/supabase'
import { useAuth } from '../lib/auth'
import { formatINR } from '../lib/money'
import { inputCls } from '../components/Field'
import InvoicePrint from '../components/InvoicePrint'
import BulkInvoicePdf from '../components/BulkInvoicePdf'
import ReturnModal from '../components/ReturnModal'
import CreditNotePrint from '../components/CreditNotePrint'

type Sale = {
  id: string; invoice_no: string; sale_date: string; channel: string; customer_name: string | null
  customer_phone: string | null; total_paise: number; status: string; cancel_reason: string | null
}
type Item = {
  id: string; product_name: string; size: string; colour: string; qty: number; unit_price_paise: number
  line_discount_paise: number; bill_discount_share_paise: number; line_total_paise: number
}
type Pay = { id: number; mode: string; amount_paise: number }
type Cn = { id: string; sale_id: string; cn_no: string; total_paise: number }
const COLS = 'id, invoice_no, sale_date, channel, customer_name, customer_phone, total_paise, status, cancel_reason'
// keep only characters that are safe inside a search filter
const clean = (t: string) => t.replace(/[%_,()*\\]/g, ' ').trim()

// Remember the last choice on this computer (safe if the browser blocks storage)
const mem = (k: string, ok: RegExp, fallback: string) => { try { const v = localStorage.getItem(k); return v && ok.test(v) ? v : fallback } catch { return fallback } }
const remember = (k: string, v: string) => { try { localStorage.setItem(k, v) } catch { /* ignore */ } }

const todayIST = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })

export default function Bills() {
  const { role } = useAuth()
  const [date, setDate] = useState(() => mem('billsDate', /^\d{4}-\d{2}-\d{2}$/, todayIST()))
  const [view, setView] = useState<'day' | 'month'>(() => (mem('billsView', /^(day|month)$/, 'day') as 'day' | 'month'))
  const [month, setMonth] = useState(() => mem('billsMonth', /^\d{4}-\d{2}$/, todayIST().slice(0, 7))) // YYYY-MM
  useEffect(() => { remember('billsDate', date) }, [date])
  useEffect(() => { remember('billsView', view) }, [view])
  useEffect(() => { remember('billsMonth', month) }, [month])
  const [sales, setSales] = useState<Sale[]>([])
  const [error, setError] = useState('')
  const [open, setOpen] = useState<string | null>(null)
  const [items, setItems] = useState<Item[]>([])
  const [pays, setPays] = useState<Pay[]>([])
  const [printId, setPrintId] = useState<string | null>(null)
  const [bulkOpen, setBulkOpen] = useState(false)
  const [returnId, setReturnId] = useState<string | null>(null)
  const [cnPrintId, setCnPrintId] = useState<string | null>(null)
  const [cns, setCns] = useState<Cn[]>([])
  const [returned, setReturned] = useState<Record<string, number>>({}) // sale_item_id -> qty returned
  const [scan, setScan] = useState('')
  const [searchNote, setSearchNote] = useState('')
  const [searching, setSearching] = useState(false)
  const scanRef = useRef<HTMLInputElement>(null)

  const load = useCallback(async () => {
    let from: Date, to: Date
    if (view === 'month' && /^\d{4}-\d{2}$/.test(month)) {
      from = new Date(`${month}-01T00:00:00+05:30`)
      const y = Number(month.slice(0, 4)), m = Number(month.slice(5, 7))
      const next = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`
      to = new Date(`${next}-01T00:00:00+05:30`)
    } else {
      from = new Date(`${date}T00:00:00+05:30`)
      to = new Date(from.getTime() + 86400000)
    }
    // read in pages of 1000 (a month can have more bills than one page)
    const all: Sale[] = []
    for (let a = 0; a < 5000; a += 1000) {
      const { data, error: e } = await supabase
        .from('sales')
        .select('id, invoice_no, sale_date, channel, customer_name, customer_phone, total_paise, status, cancel_reason')
        .gte('sale_date', from.toISOString())
        .lt('sale_date', to.toISOString())
        .order('sale_date', { ascending: false })
        .order('id')
        .range(a, a + 999)
      if (e) { setError(e.message); return }
      all.push(...((data ?? []) as Sale[]))
      if ((data ?? []).length < 1000) break
    }
    setError(''); setSales(all); loadCns(all.map((x) => x.id))
  }, [date, view, month])

  // Which of these bills have credit notes (returns)? Used to mark them "Returned" / "Part returned".
  const loadCns = async (ids: string[]) => {
    if (ids.length === 0) return setCns([])
    const all: Cn[] = []
    for (let i = 0; i < ids.length; i += 100) {
      const r = await supabase.from('credit_notes').select('id, sale_id, cn_no, total_paise').in('sale_id', ids.slice(i, i + 100))
      all.push(...((r.data ?? []) as Cn[]))
    }
    setCns(all)
  }

  useEffect(() => { if (!searching) load() }, [load, searching])
  useEffect(() => { scanRef.current?.focus() }, [])

  // Scan or type: an invoice number (the barcode printed on the bill), an item barcode / SKU, or a customer phone / name.
  const runSearch = async (text: string) => {
    const t = clean(text)
    if (!t) { clearSearch(); return }
    setSearching(true); setError(''); setOpen(null)
    let found: Sale[] = []
    let note = ''
    const inv = await supabase.from('sales').select(COLS).ilike('invoice_no', t).limit(5)
    if (inv.error) { setError(inv.error.message); return }
    if ((inv.data ?? []).length > 0) {
      found = inv.data as Sale[]; note = `Invoice ${t}`
    } else {
      const [a, b] = await Promise.all([
        supabase.from('sale_items').select('sale_id').eq('barcode', t).order('id', { ascending: false }).limit(60),
        supabase.from('sale_items').select('sale_id').ilike('sku', t).order('id', { ascending: false }).limit(60),
      ])
      const ids = [...new Set([...(a.data ?? []), ...(b.data ?? [])].map((x: { sale_id: string }) => x.sale_id))]
      if (ids.length > 0) {
        const r = await supabase.from('sales').select(COLS).in('id', ids).order('sale_date', { ascending: false }).limit(60)
        found = (r.data ?? []) as Sale[]; note = `Bills that include the item ${t}`
      } else {
        const r = await supabase.from('sales').select(COLS)
          .or(`customer_phone.ilike.%${t}%,customer_name.ilike.%${t}%`).order('sale_date', { ascending: false }).limit(60)
        found = (r.data ?? []) as Sale[]; note = `Customer "${t}"`
      }
    }
    setSales(found)
    setSearchNote(found.length ? `${note}: ${found.length} bill(s) found.` : `Nothing found for "${t}". Try the invoice number, an item barcode, or a phone number.`)
    loadCns(found.map((x) => x.id))
    if (found.length === 1) toggle(found[0].id)
  }
  const clearSearch = () => { setScan(''); setSearchNote(''); setSearching(false); setOpen(null); scanRef.current?.focus() }

  const toggle = async (id: string) => {
    if (open === id) return setOpen(null)
    setOpen(id)
    const [a, b] = await Promise.all([
      supabase.from('sale_items')
        .select('id, product_name, size, colour, qty, unit_price_paise, line_discount_paise, bill_discount_share_paise, line_total_paise')
        .eq('sale_id', id).order('line_no'),
      supabase.from('payments').select('id, mode, amount_paise').eq('sale_id', id).order('id'),
    ])
    const list = (a.data ?? []) as Item[]
    setItems(list)
    setPays((b.data ?? []) as Pay[])
    const c = list.length
      ? await supabase.from('credit_note_items').select('sale_item_id, qty').in('sale_item_id', list.map((x) => x.id))
      : { data: [] as { sale_item_id: string; qty: number }[] }
    const m: Record<string, number> = {}
    ;((c.data ?? []) as { sale_item_id: string; qty: number }[]).forEach((r) => { m[r.sale_item_id] = (m[r.sale_item_id] ?? 0) + r.qty })
    setReturned(m)
  }

  const cancel = async (s: Sale) => {
    const reason = window.prompt(`Cancel bill ${s.invoice_no}? Stock will be put back. Reason:`)
    if (!reason) return
    const { error: e } = await supabase.rpc('cancel_sale', { p_sale_id: s.id, p_reason: reason })
    if (e) return setError(e.message)
    setOpen(null)
    refresh()
  }

  const refresh = () => { if (searching && scan.trim()) runSearch(scan); else load() }

  const returnState = (s: Sale) => {
    const mine = cns.filter((c) => c.sale_id === s.id)
    if (mine.length === 0) return null
    const value = mine.reduce((t, c) => t + c.total_paise, 0)
    return { label: value >= s.total_paise ? 'Returned' : 'Part returned', cns: mine, value }
  }

  const total = sales.filter((s) => s.status === 'completed').reduce((t, s) => t + s.total_paise, 0)

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-2xl font-semibold">Bills</h1>
          <button onClick={() => setBulkOpen(true)} className="rounded border px-3 py-1.5 text-sm">Export bills as PDF</button>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex overflow-hidden rounded border text-sm">
            <button onClick={() => { setView('day'); clearSearch() }} className={'px-3 py-1.5 ' + (view === 'day' ? 'bg-gray-900 text-white' : 'bg-white')}>One day</button>
            <button onClick={() => { setView('month'); clearSearch() }} className={'px-3 py-1.5 ' + (view === 'month' ? 'bg-gray-900 text-white' : 'bg-white')}>One month</button>
          </div>
          {view === 'day'
            ? <input type="date" value={date} onChange={(e) => { setDate(e.target.value); clearSearch() }} className={`${inputCls} !w-auto`} />
            : <input type="month" value={month} onChange={(e) => { setMonth(e.target.value); clearSearch() }} className={`${inputCls} !w-auto`} />}
        </div>
      </div>
      <div className="space-y-1">
        <input
          ref={scanRef}
          value={scan}
          onChange={(e) => setScan(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); runSearch(scan) } }}
          placeholder="Scan the barcode on the bill, or an item barcode, or type a phone / name, then press Enter"
          className={inputCls}
        />
        {searchNote && (
          <p className="text-sm text-gray-700">{searchNote} <button onClick={clearSearch} className="ml-2 underline">Back to the date list</button></p>
        )}
      </div>
      <p className="text-sm text-gray-600">
        {sales.length} bill(s). Sales total (cancelled bills excluded, returns not deducted): <b>{formatINR(total)}</b>
      </p>
      {error && <p className="text-sm text-red-600">{error}</p>}
      {printId && <InvoicePrint saleId={printId} onClose={() => setPrintId(null)} />}
      {bulkOpen && <BulkInvoicePdf onClose={() => setBulkOpen(false)} />}
      {returnId && <ReturnModal saleId={returnId} onClose={() => setReturnId(null)} onDone={() => { setOpen(null); refresh() }} onPrint={(id) => { setReturnId(null); setCnPrintId(id) }} />}
      {cnPrintId && <CreditNotePrint cnId={cnPrintId} onClose={() => setCnPrintId(null)} />}

      <div className="overflow-x-auto rounded border bg-white">
        <table className="w-full text-left text-sm">
          <thead className="bg-gray-50 text-gray-600">
            <tr>
              <th className="p-2">Invoice</th><th className="p-2">Date</th><th className="p-2">Customer</th>
              <th className="p-2">Channel</th><th className="p-2 text-right">Total</th><th className="p-2">Status</th>
            </tr>
          </thead>
          <tbody>
            {sales.map((s) => (
              <Fragment key={s.id}>
                <tr key={s.id} onClick={() => toggle(s.id)} className="cursor-pointer border-t hover:bg-gray-50">
                  <td className="p-2 font-medium whitespace-nowrap">{s.invoice_no}</td>
                  <td className="p-2 whitespace-nowrap">
                    {new Date(s.sale_date).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' })}
                  </td>
                  <td className="p-2">{s.customer_name || s.customer_phone || '-'}</td>
                  <td className="p-2 capitalize">{s.channel}</td>
                  <td className="p-2 text-right whitespace-nowrap">{formatINR(s.total_paise)}</td>
                  <td className="p-2">
                    <span className={`rounded px-2 py-0.5 ${s.status === 'cancelled' ? 'bg-red-100 text-red-700' : 'bg-green-100 text-green-700'}`}>
                      {s.status}
                    </span>
                    {returnState(s) && (
                      <span className="ml-1 rounded bg-amber-100 px-2 py-0.5 text-amber-900">{returnState(s)!.label}</span>
                    )}
                  </td>
                </tr>
                {open === s.id && (
                  <tr key={s.id + '-d'} className="border-t bg-gray-50">
                    <td colSpan={6} className="p-3">
                      <table className="mb-2 w-full text-left text-xs">
                        <thead className="text-gray-500">
                          <tr><th>Item</th><th>Qty</th><th>Price</th><th>Item disc.</th><th>Bill disc. share</th><th className="text-right">Amount</th></tr>
                        </thead>
                        <tbody>
                          {items.map((i) => (
                            <tr key={i.id} className="border-t">
                              <td className="py-1">{i.product_name} {[i.size, i.colour].filter(Boolean).join(' / ')}</td>
                              <td>{i.qty}{returned[i.id] ? <span className="ml-1 rounded bg-amber-100 px-1 text-amber-900">{returned[i.id]} returned</span> : null}</td>
                              <td>{formatINR(i.unit_price_paise)}</td>
                              <td>{formatINR(i.line_discount_paise)}</td>
                              <td>{formatINR(i.bill_discount_share_paise)}</td>
                              <td className="text-right">{formatINR(i.line_total_paise)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                      <p className="text-xs">
                        Paid by: {pays.map((p) => `${p.mode} ${formatINR(p.amount_paise)}`).join(', ') || '-'}
                      </p>
                      {s.status === 'cancelled' && <p className="text-xs text-red-700">Cancelled: {s.cancel_reason}</p>}
                      {returnState(s) && (
                        <p className="mt-1 text-xs text-amber-900">
                          {returnState(s)!.label}: {returnState(s)!.cns.map((c) => (
                            <button key={c.id} onClick={() => setCnPrintId(c.id)} className="mr-2 underline">{c.cn_no} ({formatINR(c.total_paise)})</button>
                          ))}
                        </p>
                      )}
                      <button onClick={() => setPrintId(s.id)} className="mr-2 mt-2 rounded border px-3 py-1 text-sm">
                        Print / share
                      </button>
                      {s.status === 'completed' && (
                        <button onClick={() => setReturnId(s.id)} className="mr-2 mt-2 rounded border px-3 py-1 text-sm">
                          Return / exchange
                        </button>
                      )}
                      {role === 'owner' && s.status === 'completed' && (
                        <button onClick={() => cancel(s)} className="mt-2 rounded border border-red-300 px-3 py-1 text-sm text-red-700">
                          Cancel bill
                        </button>
                      )}
                    </td>
                  </tr>
                )}
              </Fragment>
            ))}
            {sales.length === 0 && <tr><td colSpan={6} className="p-4 text-gray-500">No bills on this date.</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  )
}
