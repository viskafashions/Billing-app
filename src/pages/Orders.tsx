import { Fragment, useCallback, useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { formatINR } from '../lib/money'
import { STATE_NAME } from '../lib/states'
import { whatsappLink } from '../lib/share'
import { inputCls } from '../components/Field'
import NewOrderModal from '../components/NewOrderModal'
import InvoicePrint from '../components/InvoicePrint'

type Order = {
  id: string; order_no: string; order_date: string; channel: string; shopify_order_name: string | null
  customer_name: string; customer_phone: string; address: string; city: string | null; pincode: string | null; state_code: string
  payment_type: 'cod' | 'prepaid'; shipping_paise: number; courier: string | null; tracking_no: string | null
  status: string; cancel_reason: string | null; note: string | null; sale_id: string | null; cod_received_at: string | null
  sales: { invoice_no: string; total_paise: number } | null
  order_items: { qty: number; variants: { size: string; colour: string; products: { name: string } } | null }[]
}

const STATUSES = ['new', 'packed', 'shipped', 'delivered', 'returned'] as const
const TABS: ReadonlyArray<readonly [string, string]> = [
  ['active', 'To do'], ['new', 'New'], ['packed', 'Packed'], ['shipped', 'Shipped'],
  ['delivered', 'Delivered'], ['returned', 'Returned'], ['cancelled', 'Cancelled'], ['all', 'All'],
]
const BADGE: Record<string, string> = {
  new: 'bg-blue-100 text-blue-800', packed: 'bg-amber-100 text-amber-800', shipped: 'bg-indigo-100 text-indigo-800',
  delivered: 'bg-green-100 text-green-800', returned: 'bg-red-100 text-red-800', cancelled: 'bg-gray-200 text-gray-700',
}

export default function Orders() {
  const navigate = useNavigate()
  const [orders, setOrders] = useState<Order[]>([])
  const [tab, setTab] = useState('active')
  const [search, setSearch] = useState('')
  const [error, setError] = useState('')
  const [open, setOpen] = useState<string | null>(null)
  const [showNew, setShowNew] = useState(false)
  const [printId, setPrintId] = useState<string | null>(null)
  const [courier, setCourier] = useState('')
  const [tracking, setTracking] = useState('')
  const [codMode, setCodMode] = useState('cash')
  const [msg, setMsg] = useState('')
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    const { data, error: e } = await supabase
      .from('orders')
      .select(
        'id, order_no, order_date, channel, shopify_order_name, customer_name, customer_phone, address, city, pincode, state_code, payment_type, shipping_paise, courier, tracking_no, status, cancel_reason, note, sale_id, cod_received_at, sales(invoice_no, total_paise), order_items(qty, variants(size, colour, products(name)))'
      )
      .order('order_date', { ascending: false })
      .limit(300)
    if (e) return setError(e.message)
    setError('')
    setOrders((data ?? []) as unknown as Order[])
  }, [])

  useEffect(() => { load() }, [load])

  const shown = useMemo(() => {
    const t = search.trim().toLowerCase()
    return orders.filter((o) => {
      if (tab === 'active' && !['new', 'packed', 'shipped'].includes(o.status)) return false
      if (tab !== 'active' && tab !== 'all' && o.status !== tab) return false
      return !t || [o.order_no, o.customer_name, o.customer_phone, o.tracking_no ?? '', o.sales?.invoice_no ?? ''].some((x) => x.toLowerCase().includes(t))
    })
  }, [orders, tab, search])

  const toggle = (o: Order) => {
    if (open === o.id) return setOpen(null)
    setOpen(o.id); setCourier(o.courier ?? ''); setTracking(o.tracking_no ?? ''); setMsg(''); setCodMode('cash')
  }

  const call = async (fn: string, args: Record<string, unknown>, okText: string) => {
    setBusy(true); setMsg('')
    const { error: e } = await supabase.rpc(fn, args)
    setBusy(false)
    if (e) return setMsg(e.message)
    setMsg(okText)
    load()
  }

  const setStatus = (o: Order, status: string) =>
    call('update_order', { p_order_id: o.id, p_status: status, p_courier: courier, p_tracking: tracking }, `Marked ${status}.`)
  const saveShipping = (o: Order) =>
    call('update_order', { p_order_id: o.id, p_status: null, p_courier: courier, p_tracking: tracking }, 'Courier and tracking saved.')
  const cancel = (o: Order) => {
    const reason = window.prompt(`Cancel order ${o.order_no}? The reserved stock will be released. Reason:`)
    if (reason) call('cancel_order', { p_order_id: o.id, p_reason: reason }, 'Order cancelled.')
  }
  const codReceived = (o: Order) =>
    call('mark_cod_received', { p_order_id: o.id, p_mode: codMode }, 'COD amount marked as received.')

  const trackingText = (o: Order) =>
    `Hi ${o.customer_name}, your order ${o.order_no} has been shipped${o.courier ? ` with ${o.courier}` : ''}${o.tracking_no ? `. Tracking number: ${o.tracking_no}` : ''}. Thank you!`

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-2xl font-semibold">Online orders</h1>
        <button onClick={() => setShowNew(true)} className="rounded bg-gray-900 px-3 py-2 text-white">New order</button>
      </div>
      {error && <p className="text-sm text-red-600">{error}. Did you run the 0006 SQL file?</p>}

      <div className="flex flex-wrap gap-1">
        {TABS.map(([k, label]) => (
          <button key={k} onClick={() => setTab(k)} className={`rounded border px-3 py-1 text-sm ${tab === k ? 'bg-gray-900 text-white' : 'bg-white'}`}>
            {label}
          </button>
        ))}
      </div>
      <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search order no., customer, phone, tracking or invoice" className={inputCls} />

      <div className="overflow-x-auto rounded border bg-white">
        <table className="w-full text-left text-sm">
          <thead className="bg-gray-50 text-gray-600">
            <tr>
              <th className="p-2">Order</th><th className="p-2">Date</th><th className="p-2">Customer</th><th className="p-2">Channel</th>
              <th className="p-2">Payment</th><th className="p-2">Status</th><th className="p-2">Invoice</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((o) => (
              <Fragment key={o.id}>
                <tr onClick={() => toggle(o)} className="cursor-pointer border-t hover:bg-gray-50">
                  <td className="p-2 font-medium whitespace-nowrap">{o.order_no}{o.shopify_order_name && <div className="text-xs font-normal text-green-700">Shopify {o.shopify_order_name}</div>}</td>
                  <td className="p-2 whitespace-nowrap">{new Date(o.order_date).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' })}</td>
                  <td className="p-2">{o.customer_name}<div className="text-xs text-gray-500">{o.customer_phone}</div></td>
                  <td className="p-2 capitalize">{o.channel}</td>
                  <td className="p-2 whitespace-nowrap">
                    {o.payment_type === 'cod' ? 'COD' : 'Prepaid'}
                    {o.payment_type === 'cod' && o.sale_id && (
                      <div className={`text-xs ${o.cod_received_at ? 'text-green-700' : 'text-red-700'}`}>{o.cod_received_at ? 'received' : 'not received'}</div>
                    )}
                  </td>
                  <td className="p-2"><span className={`rounded px-2 py-0.5 ${BADGE[o.status]}`}>{o.status}</span></td>
                  <td className="p-2 whitespace-nowrap">{o.sales?.invoice_no ?? <span className="text-gray-400">not made</span>}</td>
                </tr>
                {open === o.id && (
                  <tr className="border-t bg-gray-50">
                    <td colSpan={7} className="space-y-3 p-3">
                      <div className="grid gap-3 md:grid-cols-2">
                        <div className="text-sm">
                          <div className="font-medium">Deliver to</div>
                          <div>{o.customer_name}, {o.customer_phone}</div>
                          <div>{o.address}{o.city ? `, ${o.city}` : ''}{o.pincode ? ` - ${o.pincode}` : ''}</div>
                          <div>{STATE_NAME[o.state_code] ?? o.state_code}</div>
                          {o.note && <div className="text-xs text-gray-600">Note: {o.note}</div>}
                          {o.cancel_reason && <div className="text-xs text-red-700">Cancelled: {o.cancel_reason}</div>}
                        </div>
                        <div className="text-sm">
                          <div className="font-medium">Items</div>
                          {o.order_items.map((i, k) => (
                            <div key={k}>
                              {i.qty} x {i.variants?.products.name} {[i.variants?.size, i.variants?.colour].filter(Boolean).join(' / ')}
                            </div>
                          ))}
                          <div className="text-xs text-gray-600">
                            Shipping charge {formatINR(o.shipping_paise)}{o.sales ? ` · Invoice total ${formatINR(o.sales.total_paise)}` : ''}
                          </div>
                        </div>
                      </div>

                      {o.status !== 'cancelled' && (
                        <div className="flex flex-wrap items-end gap-2">
                          <label className="text-xs text-gray-600">Courier
                            <input value={courier} onChange={(e) => setCourier(e.target.value)} className="mt-0.5 block w-40 rounded border px-2 py-1 text-sm text-black" />
                          </label>
                          <label className="text-xs text-gray-600">Tracking number
                            <input value={tracking} onChange={(e) => setTracking(e.target.value)} className="mt-0.5 block w-48 rounded border px-2 py-1 text-sm text-black" />
                          </label>
                          <button onClick={() => saveShipping(o)} disabled={busy} className="rounded border px-3 py-1 text-sm">Save</button>
                          {o.tracking_no && (
                            <a href={whatsappLink(o.customer_phone, trackingText(o))} target="_blank" rel="noreferrer" className="rounded border border-green-600 px-3 py-1 text-sm text-green-700">
                              Send tracking on WhatsApp
                            </a>
                          )}
                        </div>
                      )}

                      {o.status !== 'cancelled' && (
                        <div className="flex flex-wrap items-center gap-1">
                          <span className="text-xs text-gray-600">Status:</span>
                          {STATUSES.map((st) => (
                            <button key={st} onClick={() => setStatus(o, st)} disabled={busy || o.status === st} className={`rounded border px-3 py-1 text-sm capitalize disabled:opacity-100 ${o.status === st ? 'bg-gray-900 text-white' : 'bg-white'}`}>
                              {st}
                            </button>
                          ))}
                        </div>
                      )}

                      <div className="flex flex-wrap items-center gap-2">
                        {!o.sale_id && o.status !== 'cancelled' && (
                          <button onClick={() => navigate(`/billing?order=${o.id}`)} className="rounded bg-gray-900 px-3 py-1.5 text-sm text-white">Create invoice</button>
                        )}
                        {o.sale_id && <button onClick={() => setPrintId(o.sale_id!)} className="rounded border px-3 py-1.5 text-sm">Print / share invoice</button>}
                        {o.payment_type === 'cod' && o.sale_id && !o.cod_received_at && o.status !== 'cancelled' && (
                          <span className="flex items-center gap-1">
                            <select value={codMode} onChange={(e) => setCodMode(e.target.value)} className="rounded border px-1 py-1 text-sm">
                              <option value="cash">Cash</option><option value="upi">UPI</option><option value="card">Card</option>
                            </select>
                            <button onClick={() => codReceived(o)} disabled={busy} className="rounded border border-green-600 px-3 py-1.5 text-sm text-green-700">COD received</button>
                          </span>
                        )}
                        {!o.sale_id && o.status !== 'cancelled' && (
                          <button onClick={() => cancel(o)} className="rounded border border-red-300 px-3 py-1.5 text-sm text-red-700">Cancel order</button>
                        )}
                      </div>
                      {o.status === 'returned' && o.sale_id && (
                        <p className="text-xs text-gray-600">To put the pieces back in stock and refund, open the bill in Bills and use Return / exchange.</p>
                      )}
                      {!o.sale_id && o.status !== 'cancelled' && (
                        <p className="text-xs text-gray-600">Make the invoice before you ship. Shipped, delivered and returned need an invoice.</p>
                      )}
                      {msg && <p className="text-sm text-gray-800">{msg}</p>}
                    </td>
                  </tr>
                )}
              </Fragment>
            ))}
            {shown.length === 0 && <tr><td colSpan={7} className="p-4 text-gray-500">No orders here.</td></tr>}
          </tbody>
        </table>
      </div>

      {showNew && <NewOrderModal onClose={() => setShowNew(false)} onDone={load} />}
      {printId && <InvoicePrint saleId={printId} onClose={() => setPrintId(null)} />}
    </div>
  )
}
