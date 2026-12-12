import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { fetchPaged } from '../lib/fetchPaged'
import { formatINR, toPaise, toRupees } from '../lib/money'
import { CHANNELS, PAY_MODES, discountPaise, type Unit } from '../lib/billing'
import { allocateBillDiscount, ruleFor, shippingRate, splitInclusive, splitTax, suggestGarmentRate, unclearZone } from '../lib/gst'
import { STATES } from '../lib/states'
import { fyRange } from '../lib/dates'
import { upiLink } from '../lib/share'
import { useSettings } from '../lib/settings'
import { useAuth } from '../lib/auth'
import type { Variant } from '../lib/types'
import { inputCls } from '../components/Field'
import UpiQr from '../components/UpiQr'
import InvoicePrint from '../components/InvoicePrint'
import ServicePicker, { ITEM_OTHER_SKU, isCustomSku } from '../components/ServicePicker'

// rate: null means "use the suggested rate"; a number means the cashier chose it
// price: '' means "use the list price"; text means the price typed on the bill (rupees)
type Line = { key: string; v: Variant; qty: number; dVal: string; dUnit: Unit; rate: number | null; price: string; desc: string }
type Done = { invoice_no: string; total_paise: number; sale_id: string }
type OrderInfo = {
  id: string; order_no: string; payment_type: 'cod' | 'prepaid'; state_code: string; channel: string
  customer_name: string; customer_phone: string; shipping_paise: number; items: { variant_id: string; qty: number }[]
  external_total_paise: number | null; external_discount_paise: number | null; shopify_order_name: string | null
}

const emptyPay = { cash: '', upi: '', card: '', credit: '' }
const todayIST = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })

export default function Billing() {
  const { settings, rules, loading: settingsLoading } = useSettings()
  const { role } = useAuth()
  const isOwner = role === 'owner'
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
  // The last bill date the owner picked is remembered on this computer. It is only used while it is still inside this financial year and not in the future.
  const [billDate, setBillDate] = useState(() => {
    try {
      const v = localStorage.getItem('billingDate') ?? ''
      const t = todayIST()
      return /^\d{4}-\d{2}-\d{2}$/.test(v) && v <= t && v >= fyRange(t).from ? v : ''
    } catch { return '' }
  })
  useEffect(() => { try { localStorage.setItem('billingDate', billDate) } catch { /* ignore */ } }, [billDate])
  const [pos, setPos] = useState('') // place of supply (state code); empty = shop's own state
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [done, setDone] = useState<Done | null>(null)
  const [printId, setPrintId] = useState<string | null>(null)
  const [showQr, setShowQr] = useState(false)
  const scanRef = useRef<HTMLInputElement>(null)
  const [params, setParams] = useSearchParams()
  const cnId = params.get('cn')
  const [cn, setCn] = useState<{ id: string; cn_no: string; balance: number } | null>(null)
  const orderId = params.get('order')
  const [order, setOrder] = useState<OrderInfo | null>(null)
  const orderFilled = useRef<string | null>(null)
  const [ship, setShip] = useState('')
  const [restMode, setRestMode] = useState('upi')
  // Pieces on the shelf that this bill may sell: stock minus what online orders hold,
  // plus the pieces held for the order being invoiced right now
  const heldByOrder = useMemo(() => {
    const m: Record<string, number> = {}
    order?.items.forEach((i) => { m[i.variant_id] = (m[i.variant_id] ?? 0) + i.qty })
    return m
  }, [order])
  // Services have no stock, so there is always "enough"
  const avail = (v: Variant) => (v.is_service ? 999999 : v.stock - v.reserved + (heldByOrder[v.id] ?? 0))
  // The price actually charged for one piece. Services: anyone may change it. Products: only the owner.
  const unitPaise = (l: Line) => (l.price.trim() !== '' ? toPaise(l.price) : l.v.selling_price_paise)
  const canEditPrice = (l: Line) => !!l.v.is_service || isOwner
  // the "Other" service needs a description and a typed price
  const otherBad = (l: Line) => isCustomSku(l.v.sku) && (!l.desc.trim() || l.price.trim() === '')

  const scheme = settings?.gst_scheme ?? 'regular'
  const shopState = settings?.state_code ?? ''
  const posCode = pos || shopState
  const rule = useMemo(() => ruleFor(rules, todayIST()), [rules])

  const loadCatalog = useCallback(async () => {
    try {
      const rows = await fetchPaged<Variant>((a, b) =>
        supabase
          .from('variants')
          .select('*, products(id, name, brand, category, hsn_code, gst_rate)')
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

  // Store credit from a return or exchange (?cn=...)
  useEffect(() => {
    if (!cnId) { setCn(null); return }
    supabase.from('credit_notes').select('id, cn_no, total_paise, applied_paise, refunded_paise').eq('id', cnId).maybeSingle()
      .then(({ data }) => {
        const bal = data ? data.total_paise - data.applied_paise - data.refunded_paise : 0
        setCn(data && bal > 0 ? { id: data.id, cn_no: data.cn_no, balance: bal } : null)
      })
  }, [cnId])

  // Invoice an online order (?order=...)
  useEffect(() => {
    if (!orderId) { setOrder(null); return }
    ;(async () => {
      const o = await supabase
        .from('orders')
        .select('id, order_no, status, sale_id, payment_type, state_code, channel, customer_name, customer_phone, shipping_paise, external_total_paise, external_discount_paise, shopify_order_name')
        .eq('id', orderId)
        .maybeSingle()
      const it = await supabase.from('order_items').select('variant_id, qty').eq('order_id', orderId)
      if (o.error || it.error || !o.data) return setError((o.error ?? it.error)?.message ?? 'Order not found.')
      if (o.data.sale_id || o.data.status === 'cancelled') return setError('This order already has an invoice, or it is cancelled.')
      setOrder({ ...(o.data as Omit<OrderInfo, 'items'>), items: (it.data ?? []) as OrderInfo['items'] })
    })()
  }, [orderId])

  useEffect(() => {
    if (!order || catalog.length === 0 || orderFilled.current === order.id) return
    orderFilled.current = order.id
    const ls: Line[] = []
    order.items.forEach((oi) => {
      const v = catalog.find((x) => x.id === oi.variant_id)
      if (v) ls.push({ key: v.id, v, qty: oi.qty, dVal: '', dUnit: 'rs', rate: null, price: '', desc: '' })
    })
    setLines(ls)
    setPhone(order.customer_phone)
    setCustName(order.customer_name)
    setChannel(order.channel)
    setPos(order.state_code)
    setShip(order.shipping_paise > 0 ? toRupees(order.shipping_paise) : '')
    // Shopify order: start with the discount the customer already got on the website
    if (order.external_discount_paise && order.external_discount_paise > 0) { setBdVal(toRupees(order.external_discount_paise)); setBdUnit('rs') }
  }, [order, catalog])

  useEffect(() => {
    const digits = phone.replace(/\D/g, '').slice(-10)
    if (digits.length !== 10) return
    supabase.from('customers').select('name').eq('phone', digits).maybeSingle().then(({ data }) => {
      if (data?.name) setCustName((cur) => cur || data.name)
    })
  }, [phone])

  const services = useMemo(() => catalog.filter((v) => v.is_service && v.sku !== ITEM_OTHER_SKU), [catalog])
  const otherItem = useMemo(() => catalog.find((v) => v.sku === ITEM_OTHER_SKU), [catalog])

  const results = useMemo(() => {
    const t = q.trim().toLowerCase()
    if (!t) return []
    return catalog
      .filter((v) => !v.is_service)
      .filter((v) =>
        [v.products.name, v.products.brand, v.size, v.colour, v.sku, v.barcode].some((x) => (x ?? '').toLowerCase().includes(t))
      )
      .slice(0, 8)
  }, [catalog, q])

  const addVariant = (v: Variant, desc = '') => {
    setMsg('')
    const existing = isCustomSku(v.sku) ? undefined : lines.find((l) => l.v.id === v.id)
    if (existing && !isCustomSku(v.sku)) {
      if (existing.qty + 1 > avail(v)) {
        setMsg(`Only ${avail(v)} in stock for ${v.products.name} ${v.size} ${v.colour}`)
      } else {
        setLines(lines.map((l) => (l.v.id === v.id ? { ...l, qty: l.qty + 1 } : l)))
      }
    } else if (avail(v) < 1) {
      setMsg(`${v.products.name} ${v.size} ${v.colour} is out of stock`)
    } else {
      setLines([...lines, { key: isCustomSku(v.sku) ? Math.random().toString(36).slice(2) : v.id, v, qty: 1, dVal: '', dUnit: 'rs', rate: null, price: '', desc }])
    }
    setQ('')
    scanRef.current?.focus()
  }

  const submitScan = () => {
    const t = q.trim().toLowerCase()
    if (!t) return
    const exact = catalog.find((v) => v.barcode.toLowerCase() === t || v.sku.toLowerCase() === t)
    if (exact) return addVariant(exact)
    if (results.length === 1) return addVariant(results[0])
    setMsg(results.length ? 'Pick an item from the list.' : otherItem ? 'No item found. Choose "Other item" in the list to bill it without a SKU.' : 'No item found.')
  }

  const updateLine = (id: string, patch: Partial<Line>) =>
    setLines(lines.map((l) => (l.key === id ? { ...l, ...patch } : l)))

  const setQty = (l: Line, n: number) => {
    const qty = Math.max(1, Math.min(Math.floor(n) || 1, avail(l.v)))
    if (n > avail(l.v)) setMsg(`Only ${avail(l.v)} in stock`)
    updateLine(l.key, { qty })
  }

  // Everything on screen is computed here, with the same formulas the database uses
  const calc = useMemo(() => {
    const base = lines.map((l) => {
      const gross = l.qty * unitPaise(l)
      const d = discountPaise(l.dVal, l.dUnit, gross)
      return { gross, d, net: gross - d }
    })
    const subtotal = base.reduce((s, r) => s + r.gross, 0)
    const itemDisc = base.reduce((s, r) => s + r.d, 0)
    const net = subtotal - itemDisc
    const billDisc = discountPaise(bdVal, bdUnit, net)
    const shares = allocateBillDiscount(base.map((b) => b.net), billDisc)
    const interState = scheme === 'regular' && !!shopState && posCode !== shopState

    const rows = lines.map((l, i) => {
      const total = base[i].net - shares[i] // price after all discounts, GST included
      let sug: { rate: number; ambiguous: boolean }
      if (scheme !== 'regular') sug = { rate: 0, ambiguous: false }
      else if (l.v.products.gst_rate != null) sug = { rate: l.v.products.gst_rate, ambiguous: false }
      else if (rule) sug = suggestGarmentRate(total, l.qty, rule)
      else sug = { rate: 18, ambiguous: false }
      const rate = scheme !== 'regular' ? 0 : l.rate ?? sug.rate
      const { taxable, gst } = splitInclusive(total, rate)
      const t = splitTax(gst, interState)
      return { ...base[i], share: shares[i], total, sug, rate, taxable, gst, ...t }
    })
    const sum = (k: 'taxable' | 'cgst' | 'sgst' | 'igst') => rows.reduce((s, r) => s + r[k], 0)
    // Shipping charge: price includes GST; rate follows the Settings choice (same rule as the database)
    const shipPaise = toPaise(ship)
    const shipRate = shippingRate(
      settings?.shipping_gst_mode ?? 'highest', settings?.shipping_gst_rate ?? 18, rows.map((r) => r.rate), scheme === 'regular'
    )
    const sh = shipPaise > 0 ? splitInclusive(shipPaise, shipRate) : { taxable: 0, gst: 0 }
    const shTax = splitTax(sh.gst, interState)
    return {
      rows, subtotal, itemDisc, net, billDisc, shipPaise, shipRate, shipGst: sh.gst, total: net - billDisc + shipPaise,
      taxable: sum('taxable') + sh.taxable, cgst: sum('cgst') + shTax.cgst, sgst: sum('sgst') + shTax.sgst,
      igst: sum('igst') + shTax.igst, interState,
    }
  }, [lines, bdVal, bdUnit, scheme, shopState, posCode, rule, ship, settings])

  const cnApply = cn ? Math.min(cn.balance, Math.max(calc.total, 0)) : 0
  const paid = Object.values(pay).reduce((s, x) => s + toPaise(x), 0) + cnApply
  const remaining = order ? 0 : calc.total - paid
  const payAll = (mode: string) => setPay({ ...emptyPay, [mode]: toRupees(Math.max(calc.total - cnApply, 0)) })

  const qrAmount = toPaise(pay.upi) > 0 ? toPaise(pay.upi) : remaining > 0 ? remaining : calc.total
  const qrLink = settings?.upi_id && qrAmount > 0
    ? upiLink({ upiId: settings.upi_id, name: settings.shop_name, amountPaise: qrAmount, note: 'Shop bill' })
    : ''

  const resetBill = () => {
    setLines([]); setQ(''); setBdVal(''); setBdUnit('rs'); setPay(emptyPay)
    setPhone(''); setCustName(''); setChannel('shop'); setPos(''); setNote(''); setMsg(''); setError(''); setShowQr(false); setShip('')
    if (cnId || orderId) setParams({}, { replace: true })
    scanRef.current?.focus()
  }

  const save = async () => {
    setError('')
    if (lines.length === 0) return
    if (lines.some((l) => unitPaise(l) <= 0)) return setError('Every item must have a price above zero.')
    if (lines.some(otherBad)) return setError('For "Other" lines, type what it is and its price.')
    if (remaining !== 0) return setError('Payments must add up exactly to the bill total.')
    if (!order && toPaise(pay.credit) > 0 && phone.replace(/\D/g, '').length < 10) {
      return setError('Enter the customer phone number for credit sales.')
    }
    const payments = order
      ? []
      : PAY_MODES.map(([m]) => ({ mode: m, amount_paise: toPaise(pay[m]), reference: '' })).filter((p) => p.amount_paise > 0)
    setBusy(true)
    const { data, error: e } = await supabase.rpc('create_sale', {
      p_items: lines.map((l, i) => ({
        variant_id: l.v.id, qty: l.qty, discount_paise: calc.rows[i].d, gst_rate: calc.rows[i].rate,
        ...(l.price.trim() !== '' && unitPaise(l) !== l.v.selling_price_paise ? { unit_price_paise: unitPaise(l) } : {}),
        ...(isCustomSku(l.v.sku) || (l.desc.trim() !== '' && l.desc.trim() !== l.v.products.name) ? { description: l.desc.trim() } : {}),
      })),
      p_payments: payments,
      p_bill_discount_paise: calc.billDisc,
      p_customer_phone: phone,
      p_customer_name: custName,
      p_channel: channel,
      p_note: note,
      p_place_of_supply: posCode,
      p_credit_note_id: cn && cnApply > 0 ? cn.id : null,
      p_shipping_paise: calc.shipPaise,
      p_pay_rest_mode: order ? (order.payment_type === 'cod' ? 'credit' : restMode) : null,
      p_order_id: order ? order.id : null,
      p_sale_date: isOwner && billDate && billDate !== todayIST() ? billDate : null,
    })
    setBusy(false)
    if (e) {
      setError(e.message)
      loadCatalog()
      return
    }
    setDone(data as Done)
    resetBill()
    loadCatalog()
  }

  const canSave = lines.length > 0 && lines.every((l) => unitPaise(l) > 0) && !lines.some(otherBad) && remaining === 0 && calc.total > 0 && !busy && !!settings
  const zone = rule ? unclearZone(rule) : null

  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-semibold">Counter billing</h1>

      {!settingsLoading && !settings && (
        <p className="rounded border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-800">
          Shop settings are missing. Run the 0004 SQL file, then open Settings.
        </p>
      )}
      {settings && scheme === 'regular' && !settings.gstin && (
        <p className="rounded border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">
          Your GSTIN is not set yet. Bills will print without it. The owner can add it in Settings.
        </p>
      )}
      {done && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded border border-green-300 bg-green-50 px-3 py-2 text-green-900">
          <span>
            Bill <b>{done.invoice_no}</b> saved. Total <b>{formatINR(done.total_paise)}</b>.
          </span>
          <span className="flex gap-2">
            <button onClick={() => setPrintId(done.sale_id)} className="rounded bg-green-700 px-3 py-1 text-sm text-white">Print / share</button>
            <button onClick={() => setDone(null)} className="rounded border border-green-400 px-2 py-1 text-sm">OK</button>
          </span>
        </div>
      )}
      {loadErr && <p className="text-sm text-red-600">Could not load items: {loadErr}</p>}

      <div className="flex flex-wrap items-end gap-3 rounded border bg-white px-3 py-2">
        {isOwner && !order && (
          <label className="block text-xs text-gray-600">
            Bill date
            <input
              type="date"
              value={billDate || todayIST()}
              min={fyRange(todayIST()).from}
              max={todayIST()}
              onChange={(e) => setBillDate(e.target.value)}
              className={`${inputCls} mt-0.5 !w-auto text-black`}
            />
          </label>
        )}
        {scheme === 'regular' && (
          <label className="block text-xs text-gray-600">
            Place of supply (customer's state)
            <select value={posCode} onChange={(e) => setPos(e.target.value)} className={`${inputCls} mt-0.5 !w-auto text-black`}>
              {STATES.map(([c, n]) => <option key={c} value={c}>{c} - {n}</option>)}
            </select>
          </label>
        )}
        {isOwner && !order && billDate && billDate !== todayIST() && (
          <span className="flex items-center gap-2 rounded bg-amber-100 px-2 py-1 text-xs text-amber-900">
            Bills are being dated {billDate} (your last choice). The invoice number is still the next one in the series.
            <button onClick={() => setBillDate('')} className="rounded border border-amber-400 bg-white px-2 py-0.5">Use today</button>
          </span>
        )}
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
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
            {(results.length > 0 || (q.trim() !== '' && !!otherItem)) && (
              <div className="absolute z-10 mt-1 w-full overflow-hidden rounded border bg-white shadow">
                {results.map((v) => (
                  <button
                    key={v.id}
                    onClick={() => addVariant(v)}
                    disabled={avail(v) < 1}
                    className="flex w-full items-center justify-between gap-2 border-b px-3 py-2 text-left hover:bg-gray-50 disabled:opacity-40"
                  >
                    <span>
                      <b>{v.products.name}</b>{' '}
                      <span className="text-gray-600">{[v.size, v.colour].filter(Boolean).join(' / ')}</span>
                    </span>
                    <span className="whitespace-nowrap text-sm">
                      {formatINR(v.selling_price_paise)} · {v.is_service ? 'service' : avail(v) < 1 ? 'out of stock' : `${avail(v)} in stock`}
                    </span>
                  </button>
                ))}
                {otherItem && q.trim() !== '' && (
                  <button
                    onClick={() => addVariant(otherItem, q.trim())}
                    className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left italic hover:bg-gray-50"
                  >
                    <span>Other item: "{q.trim()}" (no SKU)</span>
                    <span className="whitespace-nowrap text-sm text-gray-600">price typed on the bill</span>
                  </button>
                )}
              </div>
            )}
          </div>
          {msg && <p className="text-sm text-amber-700">{msg}</p>}
          {services.length > 0 && <ServicePicker services={services} onPick={(v, d) => addVariant(v, d)} />}

          <div className="overflow-x-auto rounded border bg-white">
            <table className="w-full text-left text-sm">
              <thead className="bg-gray-50 text-gray-600">
                <tr>
                  <th className="p-2">Item</th>
                  <th className="p-2 text-right">Price</th>
                  <th className="p-2">Qty</th>
                  <th className="p-2">Discount</th>
                  <th className="p-2">GST %</th>
                  <th className="p-2 text-right">Amount</th>
                  <th className="p-2"></th>
                </tr>
              </thead>
              <tbody>
                {lines.map((l, i) => {
                  const r = calc.rows[i]
                  const options = Array.from(new Set([...(settings?.allowed_gst_rates ?? [0, 5, 18, 40]), r.rate])).sort((a, b) => a - b)
                  let warn = ''
                  if (scheme === 'regular') {
                    if (r.sug.ambiguous && rule && zone) {
                      warn = `After discount this piece is in the unclear zone (${formatINR(zone.fromPaise)} to ${formatINR(zone.toPaise)} per piece), where neither ${rule.low_rate}% nor ${rule.high_rate}% fits cleanly. ${r.sug.rate}% is pre-selected. Ask your accountant.`
                    }
                    if (l.rate !== null && l.rate !== r.sug.rate) {
                      warn += `${warn ? ' ' : ''}You chose ${l.rate}% but the suggested rate for this price is ${r.sug.rate}%.`
                    }
                  }
                  return (
                    <Fragment key={l.key}>
                      <tr className="border-t">
                        <td className="p-2">
                          {isCustomSku(l.v.sku) ? (
                            <input
                              value={l.desc}
                              maxLength={80}
                              placeholder={l.v.sku === ITEM_OTHER_SKU ? 'What is it? e.g. cotton fabric 2 m' : 'What is this service?'}
                              onChange={(e) => updateLine(l.key, { desc: e.target.value })}
                              className="w-full min-w-40 rounded border px-2 py-1 font-medium"
                            />
                          ) : (
                            l.desc !== '' ? (
                              <input
                                value={l.desc}
                                maxLength={80}
                                onChange={(e) => updateLine(l.key, { desc: e.target.value })}
                                className="w-full min-w-40 rounded border px-2 py-1 font-medium"
                              />
                            ) : (
                              <div className="font-medium">
                                {l.v.products.name}
                                <button onClick={() => updateLine(l.key, { desc: l.v.products.name })} className="ml-2 text-xs font-normal text-gray-500 underline">rename</button>
                              </div>
                            )
                          )}
                          <div className="text-xs text-gray-500">
                            {l.v.sku === ITEM_OTHER_SKU ? 'Item without SKU (no stock)' : l.v.is_service ? 'Service' : `${[l.v.size, l.v.colour].filter(Boolean).join(' / ')} · ${avail(l.v)} in stock`}
                          </div>
                        </td>
                        <td className="p-2 text-right whitespace-nowrap">
                          {canEditPrice(l) ? (
                            <div>
                              <input
                                value={l.price}
                                inputMode="decimal"
                                placeholder={isCustomSku(l.v.sku) ? 'type price' : toRupees(l.v.selling_price_paise)}
                                onFocus={(e) => e.target.select()}
                                onChange={(e) => updateLine(l.key, { price: e.target.value })}
                                className="w-24 rounded border px-2 py-1 text-right"
                              />
                              {l.price.trim() !== '' && unitPaise(l) !== l.v.selling_price_paise && (
                                <div className="text-xs text-amber-700">list price {formatINR(l.v.selling_price_paise)}</div>
                              )}
                            </div>
                          ) : formatINR(l.v.selling_price_paise)}
                        </td>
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
                              onChange={(e) => updateLine(l.key, { dVal: e.target.value })}
                              className="w-20 rounded border px-2 py-1"
                            />
                            <select
                              value={l.dUnit}
                              onChange={(e) => updateLine(l.key, { dUnit: e.target.value as Unit })}
                              className="rounded border px-1 py-1"
                            >
                              <option value="rs">₹</option>
                              <option value="pct">%</option>
                            </select>
                          </div>
                        </td>
                        <td className="p-2 whitespace-nowrap">
                          <select
                            disabled={scheme !== 'regular'}
                            value={r.rate}
                            onChange={(e) => updateLine(l.key, { rate: Number(e.target.value) })}
                            className="rounded border px-1 py-1"
                          >
                            {options.map((x) => <option key={x} value={x}>{x}%</option>)}
                          </select>
                          {l.rate !== null && l.rate !== r.sug.rate && (
                            <button onClick={() => updateLine(l.key, { rate: null })} className="ml-1 text-xs underline">
                              use {r.sug.rate}%
                            </button>
                          )}
                        </td>
                        <td className="p-2 text-right whitespace-nowrap">
                          <div className="font-medium">{formatINR(r.total)}</div>
                          {scheme === 'regular' && (
                            <div className="text-xs text-gray-500">
                              Taxable {formatINR(r.taxable)} · GST {r.rate}% {formatINR(r.gst)}
                            </div>
                          )}
                        </td>
                        <td className="p-2">
                          <button onClick={() => setLines(lines.filter((x) => x.key !== l.key))} className="rounded border px-2 py-1">✕</button>
                        </td>
                      </tr>
                      {warn && (
                        <tr>
                          <td colSpan={7} className="bg-amber-50 px-2 py-1 text-xs text-amber-900">{warn}</td>
                        </tr>
                      )}
                    </Fragment>
                  )
                })}
                {lines.length === 0 && (
                  <tr><td colSpan={7} className="p-4 text-gray-500">Scan an item to start the bill.</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </div>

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
            <div className="flex items-center justify-between gap-2">
              <span>Shipping charge</span>
              <input value={ship} inputMode="decimal" placeholder="0" onChange={(e) => setShip(e.target.value)} className="w-24 rounded border px-2 py-1" />
            </div>
            {calc.shipPaise > 0 && scheme === 'regular' && (
              <div className="text-xs text-gray-500">GST on shipping at {calc.shipRate}%: {formatINR(calc.shipGst)} (included)</div>
            )}
            <div className="flex justify-between border-t pt-2 text-xl font-semibold">
              <span>Total</span><span>{formatINR(calc.total)}</span>
            </div>
            {scheme === 'regular' ? (
              <div className="rounded bg-gray-50 p-2 text-xs text-gray-700">
                <div className="mb-1 font-medium">GST included in the total</div>
                <div className="flex justify-between"><span>Taxable value</span><span>{formatINR(calc.taxable)}</span></div>
                {calc.interState ? (
                  <div className="flex justify-between"><span>IGST</span><span>{formatINR(calc.igst)}</span></div>
                ) : (
                  <>
                    <div className="flex justify-between"><span>CGST</span><span>{formatINR(calc.cgst)}</span></div>
                    <div className="flex justify-between"><span>SGST</span><span>{formatINR(calc.sgst)}</span></div>
                  </>
                )}
              </div>
            ) : (
              <p className="text-xs text-gray-500">Composition scheme: no tax is charged. This will be a Bill of Supply.</p>
            )}
          </div>

          <div>
            <div className="mb-1 text-sm font-medium">Payment</div>
            {cn && (
              <p className="mb-2 rounded bg-blue-50 px-2 py-1 text-xs text-blue-900">
                Store credit {cn.cn_no}: {formatINR(cn.balance)} available. {formatINR(cnApply)} will be taken off this bill.
                <button onClick={() => setParams((p) => { p.delete('cn'); return p }, { replace: true })} className="ml-2 underline">remove</button>
              </p>
            )}
            {order && (
              <div className="mb-2 space-y-1 rounded border border-indigo-200 bg-indigo-50 px-2 py-2 text-xs text-indigo-900">
                <div className="font-medium">Online order {order.order_no}{order.shopify_order_name ? ` (Shopify ${order.shopify_order_name})` : ''}</div>
                {order.external_total_paise !== null && (
                  <p className={calc.total === order.external_total_paise ? 'font-medium text-green-800' : 'font-medium text-amber-800'}>
                    The customer pays {formatINR(order.external_total_paise)} on Shopify. This invoice: {formatINR(calc.total)}.{' '}
                    {calc.total === order.external_total_paise
                      ? 'The totals match.'
                      : `Difference ${formatINR(Math.abs(calc.total - order.external_total_paise))}. Adjust the bill discount (or shipping) so the invoice equals what the customer paid.`}
                  </p>
                )}
                {order.payment_type === 'cod' ? (
                  <p>
                    Cash on delivery: the full amount is recorded as due from the customer until the courier pays you. Then use
                    "COD received" on the Orders page.
                  </p>
                ) : (
                  <label className="block">
                    Prepaid, received by{' '}
                    <select value={restMode} onChange={(e) => setRestMode(e.target.value)} className="rounded border bg-white px-1 py-0.5">
                      <option value="upi">UPI</option>
                      <option value="card">Card</option>
                      <option value="cash">Cash</option>
                    </select>
                  </label>
                )}
              </div>
            )}
            {!order && (<>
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
            </>)}
            <p className={`mt-2 text-sm ${remaining === 0 && calc.total > 0 ? 'text-green-700' : 'text-amber-700'}`}>
              {calc.total === 0
                ? 'Add items first.'
                : remaining === 0
                ? 'Fully paid.'
                : remaining > 0
                ? `Still to receive: ${formatINR(remaining)}`
                : `Too much entered by ${formatINR(-remaining)}`}
            </p>
            <button
              onClick={() => setShowQr(!showQr)}
              disabled={calc.total <= 0}
              className="mt-2 rounded border px-3 py-1 text-sm disabled:opacity-40"
            >
              {showQr ? 'Hide UPI QR' : 'Show UPI QR'}
            </button>
            {showQr && (
              settings?.upi_id ? (
                qrLink && (
                  <div className="mt-2 text-center">
                    <UpiQr link={qrLink} size={170} />
                    <div className="text-sm">Scan to pay <b>{formatINR(qrAmount)}</b></div>
                  </div>
                )
              ) : (
                <p className="mt-2 text-xs text-amber-700">Add your UPI ID in Settings to show a QR code.</p>
              )
            )}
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

      {printId && <InvoicePrint saleId={printId} onClose={() => setPrintId(null)} />}
    </div>
  )
}
