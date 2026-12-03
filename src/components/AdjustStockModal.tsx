import { useEffect, useState } from 'react'
import Modal from './Modal'
import { Field, inputCls } from './Field'
import { supabase } from '../lib/supabase'
import type { Variant } from '../lib/types'

type Movement = { id: number; qty_change: number; stock_after: number; reason: string; note: string | null; created_at: string }

export default function AdjustStockModal({
  v, onClose, onDone,
}: { v: Variant; onClose: () => void; onDone: () => void }) {
  const [qty, setQty] = useState('')
  const [reason, setReason] = useState('adjustment')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [history, setHistory] = useState<Movement[]>([])
  const [current, setCurrent] = useState(v.stock)

  const loadHistory = async () => {
    const { data } = await supabase
      .from('stock_movements')
      .select('id, qty_change, stock_after, reason, note, created_at')
      .eq('variant_id', v.id)
      .order('created_at', { ascending: false })
      .limit(15)
    setHistory((data ?? []) as Movement[])
  }
  useEffect(() => { loadHistory() }, [])

  const save = async () => {
    setError('')
    const n = parseInt(qty)
    if (!n) return setError('Enter a number such as 5 or -2.')
    setBusy(true)
    const { data, error: e } = await supabase.rpc('adjust_stock', {
      p_variant_id: v.id, p_qty_change: n, p_reason: reason, p_note: note,
    })
    setBusy(false)
    if (e) return setError(e.message)
    setCurrent(data as number)
    setQty('')
    setNote('')
    onDone()
    loadHistory()
  }

  return (
    <Modal title="Change stock" onClose={onClose}>
      <div className="space-y-3">
        <p className="text-sm">
          <b>{v.products.name}</b> {[v.size, v.colour].filter(Boolean).join(' / ')}<br />
          Current stock: <b>{current}</b>
        </p>
        <div className="grid gap-3 md:grid-cols-2">
          <Field label="Change (+ to add, - to remove)">
            <input className={inputCls} inputMode="numeric" value={qty} onChange={(e) => setQty(e.target.value)} placeholder="e.g. 5 or -2" />
          </Field>
          <Field label="Reason">
            <select className={inputCls} value={reason} onChange={(e) => setReason(e.target.value)}>
              <option value="adjustment">Stock count correction</option>
              <option value="damage">Damaged / lost</option>
              <option value="opening">Opening stock</option>
            </select>
          </Field>
        </div>
        <Field label="Note (optional)"><input className={inputCls} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
        {error && <p className="text-sm text-red-600">{error}</p>}
        <button onClick={save} disabled={busy} className="rounded bg-gray-900 px-4 py-2 text-white disabled:opacity-50">
          {busy ? 'Saving...' : 'Save change'}
        </button>
        <h3 className="pt-2 text-sm font-semibold">Recent stock history</h3>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="text-gray-500"><tr><th className="py-1">When</th><th>Change</th><th>After</th><th>Reason</th><th>Note</th></tr></thead>
            <tbody>
              {history.map((m) => (
                <tr key={m.id} className="border-t">
                  <td className="py-1 pr-2 whitespace-nowrap">{new Date(m.created_at).toLocaleString('en-IN')}</td>
                  <td className={m.qty_change > 0 ? 'text-green-700' : 'text-red-700'}>{m.qty_change > 0 ? `+${m.qty_change}` : m.qty_change}</td>
                  <td>{m.stock_after}</td><td>{m.reason}</td><td>{m.note}</td>
                </tr>
              ))}
              {history.length === 0 && <tr><td colSpan={5} className="py-2 text-gray-500">No history yet.</td></tr>}
            </tbody>
          </table>
        </div>
      </div>
    </Modal>
  )
}
