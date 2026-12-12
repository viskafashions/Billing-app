import { useState } from 'react'
import { createPortal } from 'react-dom'
import Modal from './Modal'
import { Field, inputCls } from './Field'
import { supabase } from '../lib/supabase'
import { useSettings } from '../lib/settings'
import { A4Doc, type Doc, type Sale, type Item, type Pay } from './InvoicePrint'

const MAX_BILLS = 500
const todayIST = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })

// Many bills, one PDF: every bill is drawn on its own A4 page and the print window is opened
// so that it can be saved as a single PDF file.
export default function BulkInvoicePdf({ onClose }: { onClose: () => void }) {
  const { settings } = useSettings()
  const t = todayIST()
  const [from, setFrom] = useState(t.slice(0, 8) + '01')
  const [to, setTo] = useState(t)
  const [withCancelled, setWithCancelled] = useState(false)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState('')
  const [error, setError] = useState('')
  const [docs, setDocs] = useState<Doc[] | null>(null)

  const load = async () => {
    setError(''); setMsg(''); setDocs(null)
    if (!from || !to) return setError('Choose both dates.')
    if (from > to) return setError('The "from" date is after the "to" date.')
    setBusy(true)
    try {
      const start = new Date(`${from}T00:00:00+05:30`)
      const end = new Date(new Date(`${to}T00:00:00+05:30`).getTime() + 86400000)
      let q = supabase.from('sales').select('*').gte('sale_date', start.toISOString()).lt('sale_date', end.toISOString())
        .order('sale_date', { ascending: true }).order('invoice_no', { ascending: true }).limit(MAX_BILLS + 1)
      if (!withCancelled) q = q.eq('status', 'completed')
      const { data: sales, error: e } = await q
      if (e) throw new Error(e.message)
      const list = (sales ?? []) as Sale[]
      if (list.length === 0) { setMsg('No bills in these dates.'); return }
      if (list.length > MAX_BILLS) throw new Error(`More than ${MAX_BILLS} bills in this range. Please choose a shorter range (for example one month at a time).`)

      const items = new Map<string, Item[]>()
      const pays = new Map<string, Pay[]>()
      for (let i = 0; i < list.length; i += 20) {
        const ids = list.slice(i, i + 20).map((s) => s.id)
        setMsg(`Reading bills ${Math.min(i + 20, list.length)} of ${list.length}...`)
        const [it, pa] = await Promise.all([
          supabase.from('sale_items').select('*').in('sale_id', ids).order('line_no').limit(5000),
          supabase.from('payments').select('sale_id, mode, amount_paise').in('sale_id', ids).order('id').limit(5000),
        ])
        if (it.error) throw new Error(it.error.message)
        if (pa.error) throw new Error(pa.error.message)
        for (const r of (it.data ?? []) as (Item & { sale_id: string })[]) items.set(r.sale_id, [...(items.get(r.sale_id) ?? []), r])
        for (const r of (pa.data ?? []) as (Pay & { sale_id: string })[]) pays.set(r.sale_id, [...(pays.get(r.sale_id) ?? []), r])
      }
      setDocs(list.map((s) => ({ sale: s, items: items.get(s.id) ?? [], pays: pays.get(s.id) ?? [], footer: settings?.footer_text ?? '', upiId: settings?.upi_id ?? '' })))
      setMsg('')
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const savePdf = () => {
    const old = document.title
    document.title = `Bills ${from} to ${to}`
    window.print()
    document.title = old
  }

  return (
    <>
      <Modal title="Export bills as one PDF" onClose={onClose}>
        <div className="space-y-3">
          <div className="flex flex-wrap items-end gap-3">
            <Field label="From"><input type="date" value={from} max={t} onChange={(e) => { setFrom(e.target.value); setDocs(null) }} className={inputCls} /></Field>
            <Field label="To"><input type="date" value={to} max={t} onChange={(e) => { setTo(e.target.value); setDocs(null) }} className={inputCls} /></Field>
          </div>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={withCancelled} onChange={(e) => { setWithCancelled(e.target.checked); setDocs(null) }} />
            Include cancelled bills (they are marked CANCELLED)
          </label>
          <button onClick={load} disabled={busy} className="rounded bg-gray-900 px-4 py-2 text-white disabled:opacity-40">
            {busy ? 'Please wait...' : 'Get the bills'}
          </button>
          {msg && <p className="text-sm text-gray-600">{msg}</p>}
          {error && <p className="text-sm text-red-600">{error}</p>}
          {docs && (
            <div className="space-y-2 rounded border border-green-300 bg-green-50 p-3">
              <p className="text-sm text-green-900"><b>{docs.length}</b> bill(s) ready, one on each A4 page.</p>
              <button onClick={savePdf} className="rounded bg-green-600 px-4 py-2 font-semibold text-white hover:bg-green-700">Save as PDF</button>
              <p className="text-xs text-gray-600">In the window that opens, choose "Save as PDF" as the printer, then Save. Bills are in date order.</p>
            </div>
          )}
        </div>
      </Modal>
      {docs && createPortal(
        <div id="invoice-sheet">
          <style>{'@media print { @page { size: A4; margin: 15mm; } }'}</style>
          {docs.map((d, i) => (
            <div key={d.sale.id} style={{ breakAfter: i < docs.length - 1 ? 'page' : 'auto', pageBreakAfter: i < docs.length - 1 ? 'always' : 'auto' }}>
              <A4Doc d={d} />
            </div>
          ))}
        </div>,
        document.body
      )}
    </>
  )
}
