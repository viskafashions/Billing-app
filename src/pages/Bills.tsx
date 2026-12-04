import { useCallback, useEffect, useState } from 'react'
import { supabase } from '../lib/supabase'
import { useAuth } from '../lib/auth'
import { formatINR } from '../lib/money'
import { inputCls } from '../components/Field'
import InvoicePrint from '../components/InvoicePrint'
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

const todayIST = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })

export default function Bills() {
  const { role } = useAuth()
  const [date, setDate] = useState(todayIST())
  const [sales, setSales] = useState<Sale[]>([])
  const [error, setError] = useState('')
  const [open, setOpen] = useState<string | null>(null)
  const [items, setItems] = useState<Item[]>([])
  const [pays, setPays] = useState<Pay[]>([])
  const [printId, setPrintId] = useState<string | null>(null)
  const [returnId, setReturnId] = useState<string | null>(null)
  const [cnPrintId, setCnPrintId] = useState<string | null>(null)

  const load = useCallback(async () => {
    const from = new Date(`${date}T00:00:00+05:30`)
    const to = new Date(from.getTime() + 86400000)
    const { data, error: e } = await supabase
      .from('sales')
      .select('id, invoice_no, sale_date, channel, customer_name, customer_phone, total_paise, status, cancel_reason')
      .gte('sale_date', from.toISOString())
      .lt('sale_date', to.toISOString())
      .order('sale_date', { ascending: false })
      .limit(500)
    if (e) setError(e.message)
    else { setError(''); setSales((data ?? []) as Sale[]) }
  }, [date])

  useEffect(() => { load() }, [load])

  const toggle = async (id: string) => {
    if (open === id) return setOpen(null)
    setOpen(id)
    const [a, b] = await Promise.all([
      supabase.from('sale_items')
        .select('id, product_name, size, colour, qty, unit_price_paise, line_discount_paise, bill_discount_share_paise, line_total_paise')
        .eq('sale_id', id).order('line_no'),
      supabase.from('payments').select('id, mode, amount_paise').eq('sale_id', id).order('id'),
    ])
    setItems((a.data ?? []) as Item[])
    setPays((b.data ?? []) as Pay[])
  }

  const cancel = async (s: Sale) => {
    const reason = window.prompt(`Cancel bill ${s.invoice_no}? Stock will be put back. Reason:`)
    if (!reason) return
    const { error: e } = await supabase.rpc('cancel_sale', { p_sale_id: s.id, p_reason: reason })
    if (e) return setError(e.message)
    setOpen(null)
    load()
  }

  const total = sales.filter((s) => s.status === 'completed').reduce((t, s) => t + s.total_paise, 0)

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <h1 className="text-2xl font-semibold">Bills</h1>
        <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className={`${inputCls} !w-auto`} />
      </div>
      <p className="text-sm text-gray-600">
        {sales.length} bill(s). Sales total (cancelled bills excluded): <b>{formatINR(total)}</b>
      </p>
      {error && <p className="text-sm text-red-600">{error}</p>}
      {printId && <InvoicePrint saleId={printId} onClose={() => setPrintId(null)} />}
      {returnId && <ReturnModal saleId={returnId} onClose={() => setReturnId(null)} onDone={load} onPrint={(id) => { setReturnId(null); setCnPrintId(id) }} />}
      {cnPrintId && <CreditNotePrint cnId={cnPrintId} onClose={() => setCnPrintId(null)} />}

      <div className="overflow-x-auto rounded border bg-white">
        <table className="w-full text-left text-sm">
          <thead className="bg-gray-50 text-gray-600">
            <tr>
              <th className="p-2">Invoice</th><th className="p-2">Time</th><th className="p-2">Customer</th>
              <th className="p-2">Channel</th><th className="p-2 text-right">Total</th><th className="p-2">Status</th>
            </tr>
          </thead>
          <tbody>
            {sales.map((s) => (
              <>
                <tr key={s.id} onClick={() => toggle(s.id)} className="cursor-pointer border-t hover:bg-gray-50">
                  <td className="p-2 font-medium whitespace-nowrap">{s.invoice_no}</td>
                  <td className="p-2 whitespace-nowrap">
                    {new Date(s.sale_date).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' })}
                  </td>
                  <td className="p-2">{s.customer_name || s.customer_phone || '-'}</td>
                  <td className="p-2 capitalize">{s.channel}</td>
                  <td className="p-2 text-right whitespace-nowrap">{formatINR(s.total_paise)}</td>
                  <td className="p-2">
                    <span className={`rounded px-2 py-0.5 ${s.status === 'cancelled' ? 'bg-red-100 text-red-700' : 'bg-green-100 text-green-700'}`}>
                      {s.status}
                    </span>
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
                              <td>{i.qty}</td>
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
              </>
            ))}
            {sales.length === 0 && <tr><td colSpan={6} className="p-4 text-gray-500">No bills on this date.</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  )
}
