import { useCallback, useEffect, useMemo, useState } from 'react'
import { supabase } from '../lib/supabase'
import { fetchPaged } from '../lib/fetchPaged'
import { formatINR, parseMoney, toPaise } from '../lib/money'
import { Field, inputCls } from '../components/Field'

type Bal = { id: string; phone: string; name: string | null; balance_paise: number }
type Entry = { id: number; entry_date: string; kind: string; amount_paise: number; mode: string | null; note: string | null }

const KIND: Record<string, string> = {
  sale_credit: 'Credit sale', payment: 'Payment received', return_adjust: 'Return adjusted', cancel_adjust: 'Bill cancelled',
}

export default function Customers() {
  const [rows, setRows] = useState<Bal[]>([])
  const [search, setSearch] = useState('')
  const [dueOnly, setDueOnly] = useState(false)
  const [error, setError] = useState('')
  const [sel, setSel] = useState<Bal | null>(null)
  const [entries, setEntries] = useState<Entry[]>([])
  const [amount, setAmount] = useState('')
  const [mode, setMode] = useState('cash')
  const [note, setNote] = useState('')
  const [msg, setMsg] = useState('')
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    try {
      const data = await fetchPaged<Bal>((a, b) =>
        supabase.from('customer_balances').select('id, phone, name, balance_paise').order('name').order('id').range(a, b)
      )
      setRows(data)
      setError('')
      return data
    } catch (e) {
      setError((e as Error).message)
      return []
    }
  }, [])

  const loadEntries = useCallback(async (id: string) => {
    const { data, error: e } = await supabase
      .from('ledger_entries')
      .select('id, entry_date, kind, amount_paise, mode, note')
      .eq('customer_id', id)
      .order('entry_date')
      .order('id')
      .limit(1000)
    if (e) setError(e.message)
    setEntries((data ?? []) as Entry[])
  }, [])

  useEffect(() => { load() }, [load])

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    return rows.filter((r) => {
      if (dueOnly && r.balance_paise <= 0) return false
      return !q || (r.name ?? '').toLowerCase().includes(q) || r.phone.includes(q)
    })
  }, [rows, search, dueOnly])

  const totalDue = rows.reduce((s, r) => s + Math.max(r.balance_paise, 0), 0)

  const open = (r: Bal) => {
    setSel(r); setAmount(''); setNote(''); setMsg(''); setMode('cash')
    loadEntries(r.id)
  }

  const receive = async () => {
    if (!sel) return
    setMsg('')
    const n = parseMoney(amount)
    if (n === null || n <= 0) return setMsg('Enter an amount above zero.')
    setBusy(true)
    const { error: e } = await supabase.rpc('record_customer_payment', {
      p_customer_id: sel.id, p_amount_paise: toPaise(amount), p_mode: mode, p_note: note,
    })
    setBusy(false)
    if (e) return setMsg(e.message)
    setAmount(''); setNote(''); setMsg('Payment recorded.')
    const fresh = await load()
    const upd = fresh.find((r) => r.id === sel.id)
    if (upd) setSel(upd)
    loadEntries(sel.id)
  }

  // running balance, oldest first
  let run = 0
  const withBalance = entries.map((e) => ({ ...e, after: (run += e.amount_paise) })).reverse()

  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-semibold">Customers and dues</h1>
      <p className="text-sm text-gray-600">Total owed to you: <b>{formatINR(totalDue)}</b></p>
      {error && <p className="text-sm text-red-600">{error}</p>}

      <div className="grid gap-4 lg:grid-cols-2">
        <div className="space-y-2">
          <div className="flex gap-2">
            <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search name or phone" className={inputCls} />
            <label className="flex items-center gap-1 whitespace-nowrap text-sm">
              <input type="checkbox" checked={dueOnly} onChange={(e) => setDueOnly(e.target.checked)} /> Dues only
            </label>
          </div>
          <div className="max-h-[70vh] overflow-y-auto rounded border bg-white">
            <table className="w-full text-left text-sm">
              <thead className="sticky top-0 bg-gray-50 text-gray-600">
                <tr><th className="p-2">Customer</th><th className="p-2">Phone</th><th className="p-2 text-right">Owes</th></tr>
              </thead>
              <tbody>
                {filtered.slice(0, 300).map((r) => (
                  <tr key={r.id} onClick={() => open(r)} className={`cursor-pointer border-t hover:bg-gray-50 ${sel?.id === r.id ? 'bg-gray-100' : ''}`}>
                    <td className="p-2">{r.name || '-'}</td>
                    <td className="p-2">{r.phone}</td>
                    <td className={`p-2 text-right ${r.balance_paise > 0 ? 'font-medium text-red-700' : ''}`}>{formatINR(r.balance_paise)}</td>
                  </tr>
                ))}
                {filtered.length === 0 && <tr><td colSpan={3} className="p-4 text-gray-500">No customers yet. They are added when you enter a phone number on a bill.</td></tr>}
              </tbody>
            </table>
          </div>
        </div>

        <div className="space-y-3">
          {!sel && <p className="text-gray-500">Click a customer to see their account.</p>}
          {sel && (
            <>
              <div className="rounded border bg-white p-3">
                <div className="text-lg font-semibold">{sel.name || sel.phone}</div>
                <div className="text-sm text-gray-600">{sel.phone}</div>
                <div className="mt-1 text-xl">
                  {sel.balance_paise > 0 ? <>Owes <b className="text-red-700">{formatINR(sel.balance_paise)}</b></> : sel.balance_paise < 0 ? <>In credit <b>{formatINR(-sel.balance_paise)}</b></> : 'Nothing owed'}
                </div>
              </div>

              {sel.balance_paise > 0 && (
                <div className="space-y-2 rounded border bg-white p-3">
                  <div className="font-medium">Receive payment</div>
                  <div className="grid gap-2 md:grid-cols-3">
                    <Field label="Amount (Rs)"><input className={inputCls} inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} /></Field>
                    <Field label="Paid by">
                      <select className={inputCls} value={mode} onChange={(e) => setMode(e.target.value)}>
                        <option value="cash">Cash</option><option value="upi">UPI</option><option value="card">Card</option>
                      </select>
                    </Field>
                    <Field label="Note"><input className={inputCls} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button onClick={receive} disabled={busy} className="rounded bg-gray-900 px-4 py-2 text-white disabled:opacity-50">Save payment</button>
                    <button onClick={() => setAmount((sel.balance_paise / 100).toFixed(2))} className="rounded border px-3 py-2 text-sm">Full amount</button>
                    {msg && <span className="text-sm text-gray-700">{msg}</span>}
                  </div>
                </div>
              )}

              <div className="overflow-x-auto rounded border bg-white">
                <table className="w-full text-left text-sm">
                  <thead className="bg-gray-50 text-gray-600">
                    <tr><th className="p-2">Date</th><th className="p-2">What</th><th className="p-2 text-right">Amount</th><th className="p-2 text-right">Balance</th></tr>
                  </thead>
                  <tbody>
                    {withBalance.map((e) => (
                      <tr key={e.id} className="border-t">
                        <td className="p-2 whitespace-nowrap">{new Date(e.entry_date).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' })}</td>
                        <td className="p-2">
                          {KIND[e.kind] ?? e.kind}{e.mode ? ` (${e.mode})` : ''}
                          {e.note && <div className="text-xs text-gray-500">{e.note}</div>}
                        </td>
                        <td className={`p-2 text-right whitespace-nowrap ${e.amount_paise > 0 ? 'text-red-700' : 'text-green-700'}`}>
                          {e.amount_paise > 0 ? '+' : '-'} {formatINR(Math.abs(e.amount_paise))}
                        </td>
                        <td className="p-2 text-right whitespace-nowrap">{formatINR(e.after)}</td>
                      </tr>
                    ))}
                    {withBalance.length === 0 && <tr><td colSpan={4} className="p-3 text-gray-500">No entries.</td></tr>}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
