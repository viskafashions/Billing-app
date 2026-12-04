import { useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import Modal from './Modal'
import { Field, inputCls } from './Field'
import { supabase } from '../lib/supabase'
import { formatINR } from '../lib/money'
import { returnValue } from '../lib/returns'

type SaleRow = { id: string; invoice_no: string; status: string; customer_id: string | null; customer_name: string | null; customer_phone: string | null }
type SItem = { id: string; product_name: string; size: string; colour: string; qty: number; line_total_paise: number }
type Prior = Record<string, { qty: number; value: number }>
type Result = { credit_note_id: string; cn_no: string; total_paise: number }

export default function ReturnModal({
  saleId, onClose, onDone, onPrint,
}: { saleId: string; onClose: () => void; onDone: () => void; onPrint: (cnId: string) => void }) {
  const navigate = useNavigate()
  const [sale, setSale] = useState<SaleRow | null>(null)
  const [items, setItems] = useState<SItem[]>([])
  const [prior, setPrior] = useState<Prior>({})
  const [qtys, setQtys] = useState<Record<string, string>>({})
  const [restock, setRestock] = useState<Record<string, boolean>>({})
  const [reason, setReason] = useState('')
  const [mode, setMode] = useState('cash')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [result, setResult] = useState<Result | null>(null)

  useEffect(() => {
    ;(async () => {
      const s = await supabase
        .from('sales')
        .select('id, invoice_no, status, customer_id, customer_name, customer_phone')
        .eq('id', saleId)
        .single()
      const i = await supabase
        .from('sale_items')
        .select('id, product_name, size, colour, qty, line_total_paise')
        .eq('sale_id', saleId)
        .order('line_no')
      if (s.error || i.error) return setError((s.error ?? i.error)!.message)
      const list = (i.data ?? []) as SItem[]
      const c = await supabase
        .from('credit_note_items')
        .select('sale_item_id, qty, line_total_paise')
        .in('sale_item_id', list.map((x) => x.id))
      const p: Prior = {}
      ;((c.data ?? []) as { sale_item_id: string; qty: number; line_total_paise: number }[]).forEach((r) => {
        p[r.sale_item_id] = { qty: (p[r.sale_item_id]?.qty ?? 0) + r.qty, value: (p[r.sale_item_id]?.value ?? 0) + r.line_total_paise }
      })
      setSale(s.data as SaleRow)
      setItems(list)
      setPrior(p)
    })()
  }, [saleId])

  const lines = useMemo(
    () =>
      items.map((it) => {
        const pr = prior[it.id] ?? { qty: 0, value: 0 }
        const left = it.qty - pr.qty
        const q = Math.max(0, Math.min(parseInt(qtys[it.id] ?? '') || 0, left))
        return { it, left, q, value: q > 0 ? returnValue(it.line_total_paise, it.qty, pr.qty, pr.value, q) : 0 }
      }),
    [items, prior, qtys]
  )
  const total = lines.reduce((s, l) => s + l.value, 0)

  const submit = async () => {
    setError('')
    const chosen = lines.filter((l) => l.q > 0)
    if (chosen.length === 0) return setError('Enter the quantity to return for at least one item.')
    if (!reason.trim()) return setError('Please give a reason.')
    setBusy(true)
    const { data, error: e } = await supabase.rpc('create_return', {
      p_sale_id: saleId,
      p_items: chosen.map((l) => ({ sale_item_id: l.it.id, qty: l.q, restock: restock[l.it.id] ?? true })),
      p_reason: reason,
      p_refund_mode: mode,
    })
    setBusy(false)
    if (e) return setError(e.message)
    setResult(data as Result)
    onDone()
  }

  if (result) {
    return (
      <Modal title="Credit note created" onClose={onClose}>
        <div className="space-y-3">
          <p>
            Credit note <b>{result.cn_no}</b> for <b>{formatINR(result.total_paise)}</b> was saved and the stock was updated.
          </p>
          {mode === 'store_credit' && (
            <p className="text-sm text-gray-600">
              The amount is held as store credit. Add the new items on the billing screen and it will be taken off the bill.
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            {mode === 'store_credit' && (
              <button
                onClick={() => { onClose(); navigate(`/billing?cn=${result.credit_note_id}`) }}
                className="rounded bg-gray-900 px-4 py-2 text-white"
              >
                Make the new bill now
              </button>
            )}
            <button onClick={() => onPrint(result.credit_note_id)} className="rounded border px-4 py-2">Print credit note</button>
            <button onClick={onClose} className="rounded border px-4 py-2">Done</button>
          </div>
        </div>
      </Modal>
    )
  }

  return (
    <Modal title={`Return or exchange${sale ? ` - ${sale.invoice_no}` : ''}`} onClose={onClose} wide>
      {!sale && !error && <p className="text-gray-500">Loading...</p>}
      {sale && (
        <div className="space-y-4">
          <div className="overflow-x-auto rounded border">
            <table className="w-full text-left text-sm">
              <thead className="bg-gray-50 text-gray-600">
                <tr>
                  <th className="p-2">Item</th><th className="p-2">Sold</th><th className="p-2">Can return</th>
                  <th className="p-2">Return qty</th><th className="p-2">Back to stock</th><th className="p-2 text-right">Refund value</th>
                </tr>
              </thead>
              <tbody>
                {lines.map(({ it, left, value }) => (
                  <tr key={it.id} className="border-t">
                    <td className="p-2">
                      <div className="font-medium">{it.product_name}</div>
                      <div className="text-xs text-gray-500">{[it.size, it.colour].filter(Boolean).join(' / ')}</div>
                    </td>
                    <td className="p-2">{it.qty}</td>
                    <td className="p-2">{left}</td>
                    <td className="p-2">
                      <input
                        disabled={left === 0}
                        value={qtys[it.id] ?? ''}
                        inputMode="numeric"
                        placeholder="0"
                        onChange={(e) => setQtys({ ...qtys, [it.id]: e.target.value })}
                        className="w-16 rounded border px-2 py-1 disabled:opacity-40"
                      />
                    </td>
                    <td className="p-2">
                      <input
                        type="checkbox"
                        checked={restock[it.id] ?? true}
                        onChange={(e) => setRestock({ ...restock, [it.id]: e.target.checked })}
                      />
                    </td>
                    <td className="p-2 text-right whitespace-nowrap">{value > 0 ? formatINR(value) : '-'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="text-xs text-gray-500">
            Untick "Back to stock" for damaged pieces: they are refunded but not added back to stock. The refund is what the customer
            actually paid for the piece, after discounts, GST included.
          </p>

          <div className="grid gap-3 md:grid-cols-2">
            <Field label="Reason *">
              <input className={inputCls} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Size issue, defect, changed mind..." />
            </Field>
            <Field label="What happens to the money?">
              <select className={inputCls} value={mode} onChange={(e) => setMode(e.target.value)}>
                <option value="cash">Refund in cash</option>
                <option value="upi">Refund by UPI</option>
                <option value="card">Refund to card</option>
                {sale.customer_id && <option value="adjust_dues">Reduce what the customer owes</option>}
                <option value="store_credit">Exchange: keep as store credit for a new bill</option>
              </select>
            </Field>
          </div>

          <p className="text-lg font-semibold">Credit note total: {formatINR(total)}</p>
          {error && <p className="text-sm text-red-600">{error}</p>}
          <button onClick={submit} disabled={busy || total <= 0} className="rounded bg-gray-900 px-4 py-2 text-white disabled:opacity-40">
            {busy ? 'Saving...' : 'Create credit note'}
          </button>
        </div>
      )}
      {error && !sale && <p className="text-sm text-red-600">{error}</p>}
    </Modal>
  )
}
