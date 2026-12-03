import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { supabase } from '../lib/supabase'
import { fetchPaged } from '../lib/fetchPaged'
import { formatINR, toPaise, toRupees } from '../lib/money'
import { CHANNELS, PAY_MODES, discountPaise, type Unit } from '../lib/billing'
import type { Variant } from '../lib/types'
import { inputCls } from '../components/Field'

type Line = { v: Variant; qty: number; dVal: string; dUnit: Unit }
type Done = { invoice_no: string; total_paise: number }

const emptyPay = { cash: '', upi: '', card: '', credit: '' }

export default function Billing() {
  const [catalog, setCatalog] = useState<Variant[]>([])
  const [loadErr, setLoadErr] = useState('')
  const [lines, setLines] = useState<Line[]>([])
  const [q, setQ] = useState('')
  const [msg, setMsg] = useState('')
  const [bdVal, setBdVal] = useState('')
  const [bdUnit, setBdUnit] = useState<Unit>('rs')
  const [pay, setPay] = useState<Record<string, string>>(emptyPay)
  const [phone, setPhone] = useState('')
  const [custName, setCustName] = useState('')
  const [channel, setChannel] = useState('shop')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [done, setDone] = useState<Done | null>(null)
  const scanRef = useRef<HTMLInputElement>(null)

  const loadCatalog = useCallback(async () => {
    try {
      const rows = await fetchPaged<Variant>((a, b) =>
        supabase
          .from('variants')
          .select('*, products(id, name, brand, category, hsn_code)')
          .eq('active', true)
          .order('id')
          .range(a, b)
      )
      setCatalog(rows)
      setLoadErr('')
    } catch (e) {
      setLoadErr((e as Error).message)
    }
  }, [])

  useEffect(() => { loadCatalog(); scanRef.current?.focus() }, [loadCatalog])

  // Look up customer name when a full phone number is typed
  useEffect(() => {
    const digits = phone.replace(/\D/g, '').slice(-10)
    if (digits.length !== 10) return
    supabase.from('customers').select('name').eq('phone', digits).maybeSingle().then(({ data }) => {
      if (data?.name) setCustName((cur) => cur || data.name)
    })
  }, [phone])

  const results = useMemo(() => {
    const t = q.trim().toLowerCase()
    if (!t) return []
    return catalog
      .filter((v) =>
        [v.products.name, v.products.brand, v.size, v.colour, v.sku, v.barcode].some((x) => (x ?? '').toLowerCase().includes(t))
      )
      .slice(0, 8)
  }, [catalog, q])

  const addVariant = (v: Variant) => {
    setMsg('')
    const existing = lines.find((l) => l.v.id === v.id)
    if (existing) {
      if (existing.qty + 1 > v.stock) {
        setMsg(`Only ${v.stock} in stock for ${v.products.name} ${v.size} ${v.colour}`)
      } else {
        setLines(lines.map((l) => (l.v.id === v.id ? { ...l, qty: l.qty + 1 } : l)))
      }
    } else if (v.stock < 1) {
      setMsg(`${v.products.name} ${v.size} ${v.colour} is out of stock`)
    } else {
      setLines([...lines, { v, qty: 1, dVal: '', dUnit: 'rs' }])
    }
    setQ('')
    scanRef.current?.focus()
  }

  // Scanner types the barcode and presses Enter
  const submitScan = () => {
    const t = q.trim().toLowerCase()
    if (!t) return
    const exact = catalog.find((v) => v.barcode.toLowerCase() === t || v.sku.toLowerCase() === t)
    if (exact) return addVariant(exact)
    if (results.length === 1) return addVariant(results[0])
    setMsg(results.length ? 'Pick an item from the list.' : 'No item found.')
  }

  const updateLine = (id: string, patch: Partial<Line>) =>
    setLines(lines.map((l) => (l.v.id === id ? { ...l, ...patch } : l)))

  const setQty = (l: Line, n: number) => {
    const qty = Math.max(1, Math.min(Math.floor(n) || 1, l.v.stock))
    if (n > l.v.stock) setMsg(`Only ${l.v.stock} in stock`)
    updateLine(l.v.id, { qty })
  }

  const calc = useMemo(() => {
    const rows = lines.map((l) => {
      const gross = l.qty * l.v.selling_price_paise
      const d = discountPaise(l.dVal, l.dUnit, gross)
      return { gross, d, net: gross - d }
    })
    const subtotal = rows.reduce((s, r) => s + r.gross, 0)
    const itemDisc = rows.reduce((s, r) => s + r.d, 0)
    const net = subtotal - itemDisc
    const billDisc = discountPaise(bdVal, bdUnit, net)
    return { rows, subtotal, itemDisc, net, billDisc, total: net - billDisc }
  }, [lines, bdVal, bdUnit])

  const paid = Object.values(pay).reduce((s, x) => s + toPaise(x), 0)
  const remaining = calc.total - paid

  const payAll = (mode: string) => setPay({ ...emptyPay, [mode]: toRupees(calc.total) })

  const resetBill = () => {
    setLines([]); setQ(''); setBdVal(''); setBdUnit('rs'); setPay(emptyPay)
    setPhone(''); setCustName(''); setChannel('shop'); setNote(''); setMsg(''); setError('')
    scanRef.current?.focus()
  }

  const save = async () => {
    setError('')
    if (lines.length === 0) return
    if (remaining !== 0) return setError('Payments must add up exactly to the bill total.')
    if (toPaise(pay.credit) > 0 && phone.replace(/\D/g, '').length < 10) {
      return setError('Enter the customer phone number for credit sales.')
    }
    const payments = PAY_MODES
      .map(([m]) => ({ mode: m, amount_paise: toPaise(pay[m]), reference: '' }))
      .filter((p) => p.amount_paise > 0)
    setBusy(true)
    const { data, error: e } = await supabase.rpc('create_sale', {
      p_items: lines.map((l, i) => ({ variant_id: l.v.id, qty: l.qty, discount_paise: calc.rows[i].d })),
      p_payments: payments,
      p_bill_discount_paise: calc.billDisc,
      p_customer_phone: phone,
      p_customer_name: custName,
      p_channel: channel,
      p_note: note,
    })
    setBusy(false)
    if (e) {
      setError(e.message)
      loadCatalog() // refresh stock so the screen shows the truth
      return
    }
    setDone(data as Done)
    resetBill()
    loadCatalog()
  }

  const canSave = lines.length > 0 && remaining === 0 && calc.total > 0 && !busy

  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-semibold">Counter billing</h1>

      {done && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded border border-green-300 bg-green-50 px-3 py-2 text-green-900">
          <span>
            Bill <b>{done.invoice_no}</b> saved. Total <b>{formatINR(done.total_paise)}</b>.
          </span>
          <button onClick={() => setDone(null)} className="rounded border border-green-400 px-2 py-1 text-sm">OK</button>
        </div>
      )}
      {loadErr && <p className="text-sm text-red-600">Could not load items: {loadErr}</p>}

      <div className="grid gap-4 lg:grid-cols-3">
        {/* Left: scan and cart */}
        <div className="space-y-3 lg:col-span-2">
          <div className="relative">
            <input
              ref={scanRef}
              value={q}
              onChange={(e) => setQ(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && submitScan()}
              placeholder="Scan barcode, or type name / size / colour"
              className="w-full rounded border-2 border-gray-400 px-3 py-3 text-lg"
              autoComplete="off"
            />
            {results.length > 0 && (
              <div className="absolute z-10 mt-1 w-full overflow-hidden rounded border bg-white shadow">
                {results.map((v) => (
                  <button
                    key={v.id}
                    onClick={() => addVariant(v)}
                    disabled={v.stock < 1}
                    className="flex w-full items-center justify-between gap-2 border-b px-3 py-2 text-left hover:bg-gray-50 disabled:opacity-40"
                  >
                    <span>
                      <b>{v.products.name}</b>{' '}
                      <span className="text-gray-600">{[v.size, v.colour].filter(Boolean).join(' / ')}</span>
                    </span>
                    <span className="whitespace-nowrap text-sm">
                      {formatINR(v.selling_price_paise)} · {v.stock < 1 ? 'out of stock' : `${v.stock} in stock`}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
          {msg && <p className="text-sm text-amber-700">{msg}</p>}

          <div className="overflow-x-auto rounded border bg-white">
            <table className="w-full text-left text-sm">
              <thead className="bg-gray-50 text-gray-600">
                <tr>
                  <th className="p-2">Item</th>
                  <th className="p-2 text-right">Price</th>
                  <th className="p-2">Qty</th>
                  <th className="p-2">Discount</th>
                  <th className="p-2 text-right">Amount</th>
                  <th className="p-2"></th>
                </tr>
              </thead>
              <tbody>
                {lines.map((l, i) => (
                  <tr key={l.v.id} className="border-t">
                    <td className="p-2">
                      <div className="font-medium">{l.v.products.name}</div>
                      <div className="text-xs text-gray-500">
                        {[l.v.size, l.v.colour].filter(Boolean).join(' / ')} · {l.v.stock} in stock
                      </div>
                    </td>
                    <td className="p-2 text-right whitespace-nowrap">{formatINR(l.v.selling_price_paise)}</td>
                    <td className="p-2">
                      <div className="flex items-center gap-1">
                        <button onClick={() => setQty(l, l.qty - 1)} className="rounded border px-2 py-1">-</button>
                        <input
                          value={l.qty}
                          inputMode="numeric"
                          onFocus={(e) => e.target.select()}
                          onChange={(e) => setQty(l, parseInt(e.target.value))}
                          className="w-14 rounded border px-2 py-1 text-center"
                        />
                        <button onClick={() => setQty(l, l.qty + 1)} className="rounded border px-2 py-1">+</button>
                      </div>
                    </td>
                    <td className="p-2">
                      <div className="flex gap-1">
                        <input
                          value={l.dVal}
                          inputMode="decimal"
                          placeholder="0"
                          onChange={(e) => updateLine(l.v.id, { dVal: e.target.value })}
                          className="w-20 rounded border px-2 py-1"
                        />
                        <select
                          value={l.dUnit}
                          onChange={(e) => updateLine(l.v.id, { dUnit: e.target.value as Unit })}
                          className="rounded border px-1 py-1"
                        >
                          <option value="rs">₹</option>
                          <option value="pct">%</option>
                        </select>
                      </div>
                    </td>
                    <td className="p-2 text-right font-medium whitespace-nowrap">{formatINR(calc.rows[i].net)}</td>
                    <td className="p-2">
                      <button onClick={() => setLines(lines.filter((x) => x.v.id !== l.v.id))} className="rounded border px-2 py-1">
                        ✕
                      </button>
                    </td>
                  </tr>
                ))}
                {lines.length === 0 && (
                  <tr><td colSpan={6} className="p-4 text-gray-500">Scan an item to start the bill.</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </div>

        {/* Right: totals, customer, payment */}
        <div className="space-y-3 rounded border bg-white p-3">
          <div className="space-y-1 text-sm">
            <div className="flex justify-between"><span>Subtotal</span><span>{formatINR(calc.subtotal)}</span></div>
            <div className="flex justify-between"><span>Item discounts</span><span>- {formatINR(calc.itemDisc)}</span></div>
            <div className="flex items-center justify-between gap-2">
              <span>Bill discount</span>
              <span className="flex gap-1">
                <input
                  value={bdVal}
                  inputMode="decimal"
                  placeholder="0"
                  onChange={(e) => setBdVal(e.target.value)}
                  className="w-20 rounded border px-2 py-1"
                />
                <select value={bdUnit} onChange={(e) => setBdUnit(e.target.value as Unit)} className="rounded border px-1 py-1">
                  <option value="rs">₹</option>
                  <option value="pct">%</option>
                </select>
              </span>
            </div>
            <div className="flex justify-between"><span>Bill discount amount</span><span>- {formatINR(calc.billDisc)}</span></div>
            <div className="flex justify-between border-t pt-2 text-xl font-semibold">
              <span>Total</span><span>{formatINR(calc.total)}</span>
            </div>
          </div>

          <div>
            <div className="mb-1 text-sm font-medium">Payment</div>
            <div className="mb-2 flex flex-wrap gap-1 text-xs">
              <span className="py-1 text-gray-500">Full amount:</span>
              {['cash', 'upi', 'card'].map((m) => (
                <button key={m} onClick={() => payAll(m)} disabled={calc.total <= 0} className="rounded border px-2 py-1 capitalize disabled:opacity-40">
                  {m}
                </button>
              ))}
            </div>
            <div className="grid grid-cols-2 gap-2">
              {PAY_MODES.map(([m, label]) => (
                <label key={m} className="text-xs text-gray-600">
                  {label}
                  <input
                    value={pay[m]}
                    inputMode="decimal"
                    placeholder="0"
                    onChange={(e) => setPay({ ...pay, [m]: e.target.value })}
                    className="mt-0.5 w-full rounded border px-2 py-1 text-sm text-black"
                  />
                </label>
              ))}
            </div>
            <p className={`mt-2 text-sm ${remaining === 0 && calc.total > 0 ? 'text-green-700' : 'text-amber-700'}`}>
              {calc.total === 0
                ? 'Add items first.'
                : remaining === 0
                ? 'Fully paid.'
                : remaining > 0
                ? `Still to receive: ${formatINR(remaining)}`
                : `Too much entered by ${formatINR(-remaining)}`}
            </p>
          </div>

          <div className="space-y-2">
            <div className="text-sm font-medium">Customer and channel</div>
            <input
              value={phone}
              inputMode="tel"
              onChange={(e) => setPhone(e.target.value)}
              placeholder="Customer phone (10 digits, optional)"
              className={inputCls}
            />
            <input value={custName} onChange={(e) => setCustName(e.target.value)} placeholder="Customer name (optional)" className={inputCls} />
            <select value={channel} onChange={(e) => setChannel(e.target.value)} className={inputCls}>
              {CHANNELS.map(([k, label]) => <option key={k} value={k}>{label}</option>)}
            </select>
            <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Note (optional)" className={inputCls} />
          </div>

          {error && <p className="text-sm text-red-600">{error}</p>}
          <button
            onClick={save}
            disabled={!canSave}
            className="w-full rounded bg-gray-900 px-4 py-3 text-lg text-white disabled:opacity-40"
          >
            {busy ? 'Saving...' : 'Save bill'}
          </button>
          {lines.length > 0 && (
            <button onClick={resetBill} className="w-full rounded border px-4 py-2 text-sm">Clear bill</button>
          )}
        </div>
      </div>
    </div>
  )
}
