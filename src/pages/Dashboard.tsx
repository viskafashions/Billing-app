import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { useAuth } from '../lib/auth'
import { useSettings } from '../lib/settings'
import { supabase } from '../lib/supabase'
import { fetchPaged } from '../lib/fetchPaged'
import { formatINR } from '../lib/money'
import { addDays, daysBetween, monthRange, showDate, todayIST } from '../lib/dates'

type SaleRow = { id: string; total_paise: number }
type PayRow = { mode: string; amount_paise: number }
type NoteRow = { total_paise: number; refund_mode: string }
type StockRow = {
  id: string; size: string; colour: string; sku: string; stock: number; reserved: number; low_stock_level: number
  products: { name: string } | null
}
type OrderRow = { id: string; status: string }
type DueRow = { id: string; name: string | null; phone: string; balance_paise: number }
type DayRow = { day: string; bills: number; sales_paise: number; returns_paise: number; net_paise: number }
type ProfitRow = { day: string; profit_paise: number }

type Data = {
  sales: SaleRow[]; pays: PayRow[]; duesPaid: PayRow[]; notes: NoteRow[]
  lowStock: StockRow[]; openOrders: OrderRow[]; codPending: OrderRow[]; dues: DueRow[]
}
type OwnerData = { days: DayRow[]; profitToday: number | null } | { error: string }

const sum = <T,>(rows: T[], f: (r: T) => number) => rows.reduce((n, r) => n + f(r), 0)

export default function Dashboard() {
  const { name, role } = useAuth()
  const { settings } = useSettings()
  const isOwner = role === 'owner'

  const [data, setData] = useState<Data | null>(null)
  const [owner, setOwner] = useState<OwnerData | null>(null)
  const [error, setError] = useState('')
  const [loadedAt, setLoadedAt] = useState<Date | null>(null)
  const [shopifyIssues, setShopifyIssues] = useState(0)
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    setBusy(true)
    setError('')
    try {
      const today = todayIST()
      const start = `${today}T00:00:00+05:30`
      const end = `${addDays(today, 1)}T00:00:00+05:30`

      const [sales, pays, duesPaid, notes, lowStock, openOrders, codPending, dues] = await Promise.all([
        fetchPaged<SaleRow>((a, b) =>
          supabase.from('sales').select('id, total_paise').eq('status', 'completed')
            .gte('sale_date', start).lt('sale_date', end).order('id').range(a, b)),
        fetchPaged<PayRow>((a, b) =>
          supabase.from('payments').select('mode, amount_paise, sales!inner(sale_date, status)')
            .eq('sales.status', 'completed').gte('sales.sale_date', start).lt('sales.sale_date', end)
            .order('id').range(a, b)),
        fetchPaged<PayRow>((a, b) =>
          supabase.from('ledger_entries').select('mode, amount_paise').eq('kind', 'payment')
            .gte('entry_date', start).lt('entry_date', end).order('id').range(a, b)),
        fetchPaged<NoteRow>((a, b) =>
          supabase.from('credit_notes').select('total_paise, refund_mode')
            .gte('note_date', start).lt('note_date', end).order('id').range(a, b)),
        fetchPaged<StockRow>((a, b) =>
          supabase.from('variants').select('id, size, colour, sku, stock, reserved, low_stock_level, products(name)')
            .eq('active', true).eq('is_service', false).lte('stock', 50).order('id').range(a, b)),
        fetchPaged<OrderRow>((a, b) =>
          supabase.from('orders').select('id, status').in('status', ['new', 'packed', 'shipped']).order('id').range(a, b)),
        fetchPaged<OrderRow>((a, b) =>
          supabase.from('orders').select('id, status').eq('payment_type', 'cod').is('cod_received_at', null)
            .not('sale_id', 'is', null).in('status', ['shipped', 'delivered']).order('id').range(a, b)),
        fetchPaged<DueRow>((a, b) =>
          supabase.from('customer_balances').select('id, name, phone, balance_paise').gt('balance_paise', 0)
            .order('balance_paise', { ascending: false }).order('id').range(a, b)),
      ])
      setData({ sales, pays, duesPaid, notes, lowStock, openOrders, codPending, dues })

      if (isOwner) {
        // Owner-only numbers come from the report functions. If Step 7 was not installed, the rest still works.
        try {
          const monthStart = monthRange(today).from
          const weekStart = addDays(today, -6)
          const from = monthStart < weekStart ? monthStart : weekStart
          const [d, p] = await Promise.all([
            supabase.rpc('report_sales_by_day', { p_from: from, p_to: today }),
            supabase.rpc('report_profit_by_day', { p_from: today, p_to: today }),
          ])
          if (d.error) throw new Error(d.error.message)
          if (p.error) throw new Error(p.error.message)
          const pr = (p.data ?? []) as ProfitRow[]
          setOwner({ days: (d.data ?? []) as DayRow[], profitToday: pr.length ? Number(pr[0].profit_paise) : 0 })
        } catch (e) {
          setOwner({ error: (e as Error).message })
        }
      }
      if (isOwner) {
        // Shopify messages that need a person (failed imports, orders cancelled after invoicing). Ignored if Shopify is not set up.
        const s = await supabase.from('shopify_events').select('webhook_id', { count: 'exact', head: true }).in('status', ['error', 'attention'])
        setShopifyIssues(s.error ? 0 : (s.count ?? 0))
      }
      setLoadedAt(new Date())
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }, [isOwner])

  useEffect(() => {
    load()
    // Refresh when the person comes back to this browser tab
    const onVisible = () => { if (document.visibilityState === 'visible') load() }
    document.addEventListener('visibilitychange', onVisible)
    return () => document.removeEventListener('visibilitychange', onVisible)
  }, [load])

  let lastBackup: string | null = null
  try { lastBackup = localStorage.getItem('lastBackupAt') } catch { /* ignore */ }
  const today = todayIST()
  const backupAge = lastBackup ? daysBetween(lastBackup.slice(0, 10), today) : null

  const setupMissing: string[] = []
  if (isOwner && settings) {
    if (!settings.shop_name || settings.shop_name === 'My Shop') setupMissing.push('shop name')
    if (!settings.address) setupMissing.push('address')
    if (!settings.phone) setupMissing.push('phone')
    if (settings.gst_scheme === 'regular' && !settings.gstin) setupMissing.push('GSTIN')
  }

  // ----- numbers for today -----
  const billsToday = data?.sales.length ?? 0
  const salesToday = data ? sum(data.sales, (r) => r.total_paise) : 0
  const returnsToday = data ? sum(data.notes, (r) => r.total_paise) : 0
  const inHand = (mode: string) =>
    data
      ? sum(data.pays.filter((p) => p.mode === mode), (p) => p.amount_paise) +
        sum(data.duesPaid.filter((p) => p.mode === mode), (p) => p.amount_paise * -1) -
        sum(data.notes.filter((n) => n.refund_mode === mode), (n) => n.total_paise)
      : 0
  const creditToday = data ? sum(data.pays.filter((p) => p.mode === 'credit'), (p) => p.amount_paise) : 0

  const low = (data?.lowStock ?? [])
    .filter((v) => v.stock <= v.low_stock_level)
    .sort((a, b) => a.stock - b.stock || (a.products?.name ?? '').localeCompare(b.products?.name ?? ''))
  const toPack = data?.openOrders.filter((o) => o.status === 'new' || o.status === 'packed').length ?? 0
  const shipped = data?.openOrders.filter((o) => o.status === 'shipped').length ?? 0
  const duesTotal = data ? sum(data.dues, (d) => d.balance_paise) : 0

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-2xl font-semibold">Welcome{name ? `, ${name}` : ''}</h1>
          <p className="text-sm text-gray-500">Today, {showDate(today)}{loadedAt ? ` · updated ${loadedAt.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}` : ''}</p>
        </div>
        <div className="flex flex-wrap gap-2 text-sm">
          <Link to="/billing" className="rounded bg-gray-900 px-4 py-2 text-white">New bill</Link>
          <Link to="/orders" className="rounded border px-4 py-2">Online orders</Link>
          <Link to="/products" className="rounded border px-4 py-2">Products</Link>
          <button onClick={load} disabled={busy} className="rounded border px-4 py-2 disabled:opacity-50">{busy ? 'Refreshing...' : 'Refresh'}</button>
        </div>
      </div>

      {isOwner && setupMissing.length > 0 && (
        <Link to="/settings" className="block rounded border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">
          Finish your shop details before printing invoices. Missing: {setupMissing.join(', ')}. <span className="underline">Open Settings</span>
        </Link>
      )}
      {isOwner && shopifyIssues > 0 && (
        <Link to="/shopify" className="block rounded border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-800">
          {shopifyIssues} Shopify {shopifyIssues === 1 ? 'message needs' : 'messages need'} your attention (for example an order that could not be imported). <span className="underline">Open Shopify</span>
        </Link>
      )}
      {isOwner && (backupAge === null || backupAge > 7) && (
        <Link to="/reports?tab=backup" className="block rounded border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">
          {backupAge === null ? 'You have not taken a backup from this computer yet.' : `Your last backup from this computer was ${backupAge} days ago.`}{' '}
          <span className="underline">Take a backup now</span>
        </Link>
      )}

      {error && <p className="rounded bg-red-50 p-3 text-sm text-red-700">Could not load the dashboard: {error}</p>}
      {!data && !error && <p className="text-sm text-gray-500">Loading...</p>}

      {data && (
        <>
          <section className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <Card label="Sales today" value={formatINR(salesToday)} sub={`${billsToday} ${billsToday === 1 ? 'bill' : 'bills'}`} />
            <Card label="Returns today" value={formatINR(returnsToday)} sub={`${data.notes.length} credit ${data.notes.length === 1 ? 'note' : 'notes'}`} />
            <Card label="Net sales today" value={formatINR(salesToday - returnsToday)} />
            {isOwner && owner && !('error' in owner) && <Card label="Profit today (goods)" value={formatINR(owner.profitToday ?? 0)} sub="owner only" />}
          </section>

          <section>
            <h2 className="mb-2 font-medium">Money in hand today</h2>
            <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
              <Card label="Cash" value={formatINR(inHand('cash'))} />
              <Card label="UPI" value={formatINR(inHand('upi'))} />
              <Card label="Card" value={formatINR(inHand('card'))} />
              <Card label="Sold on credit" value={formatINR(creditToday)} sub="to be collected" />
            </div>
            <p className="mt-1 text-xs text-gray-500">Paid on bills + dues received - refunds paid. Compare the cash figure with your drawer at closing time.</p>
          </section>

          <section className="grid gap-4 md:grid-cols-3">
            <Panel title={`Low stock (${low.length})`} link={{ to: '/products', label: 'Open products' }}>
              {low.length === 0 && <p className="text-sm text-gray-500">Nothing is running low.</p>}
              <ul className="divide-y text-sm">
                {low.slice(0, 8).map((v) => (
                  <li key={v.id} className="flex items-center justify-between gap-2 py-1.5">
                    <span className="truncate">{v.products?.name ?? v.sku} <span className="text-gray-500">{[v.size, v.colour].filter(Boolean).join(' / ')}</span></span>
                    <span className={'shrink-0 rounded px-2 py-0.5 text-xs ' + (v.stock === 0 ? 'bg-red-100 text-red-800' : 'bg-amber-100 text-amber-800')}>
                      {v.stock === 0 ? 'out' : `${v.stock} left`}{v.reserved > 0 ? `, ${v.reserved} reserved` : ''}
                    </span>
                  </li>
                ))}
              </ul>
              {low.length > 8 && <p className="mt-1 text-xs text-gray-500">and {low.length - 8} more</p>}
            </Panel>

            <Panel title="Online orders" link={{ to: '/orders', label: 'Open orders' }}>
              <dl className="space-y-1 text-sm">
                <Row label="To pack (new or packed)" value={toPack} hot={toPack > 0} />
                <Row label="On the way (shipped)" value={shipped} />
                <Row label="COD money to receive" value={data.codPending.length} hot={data.codPending.length > 0} />
              </dl>
            </Panel>

            <Panel title={`Customer dues (${data.dues.length})`} link={{ to: '/customers', label: 'Open customers' }}>
              <p className="text-lg font-semibold">{formatINR(duesTotal)}</p>
              <ul className="mt-1 divide-y text-sm">
                {data.dues.slice(0, 5).map((d) => (
                  <li key={d.id} className="flex justify-between gap-2 py-1.5">
                    <span className="truncate">{d.name || d.phone}</span>
                    <span className="shrink-0 tabular-nums">{formatINR(d.balance_paise)}</span>
                  </li>
                ))}
              </ul>
              {data.dues.length === 0 && <p className="text-sm text-gray-500">Nobody owes you anything.</p>}
            </Panel>
          </section>

          {isOwner && owner && 'error' in owner && (
            <p className="rounded bg-amber-50 p-3 text-xs text-amber-900">
              The sales trend is not available: {owner.error}. If it says a function does not exist, run migration 0007 (reports) in Supabase.
            </p>
          )}
          {isOwner && owner && !('error' in owner) && <Trend days={owner.days} today={today} />}
        </>
      )}
    </div>
  )
}

function Trend({ days, today }: { days: DayRow[]; today: string }) {
  const weekStart = addDays(today, -6)
  const week = days.filter((d) => d.day >= weekStart)
  const month = days.filter((d) => d.day >= monthRange(today).from)
  const max = Math.max(1, ...week.map((d) => d.net_paise))
  const mBills = sum(month, (d) => d.bills)
  return (
    <section className="grid gap-4 md:grid-cols-3">
      <div className="rounded border bg-white p-3 md:col-span-2">
        <h2 className="mb-2 font-medium">Last 7 days (net sales)</h2>
        <ul className="space-y-1.5 text-sm">
          {week.map((d) => (
            <li key={d.day} className="flex items-center gap-2">
              <span className="w-12 shrink-0 text-gray-500">{showDate(d.day).slice(0, 5)}</span>
              <span className="h-4 rounded bg-gray-800" style={{ width: `${Math.max(1, (Math.max(d.net_paise, 0) / max) * 100)}%`, maxWidth: 'calc(100% - 9rem)' }} />
              <span className="shrink-0 tabular-nums text-gray-700">{formatINR(d.net_paise)}</span>
            </li>
          ))}
        </ul>
      </div>
      <div className="rounded border bg-white p-3">
        <h2 className="mb-2 font-medium">This month so far</h2>
        <p className="text-lg font-semibold">{formatINR(sum(month, (d) => d.net_paise))}</p>
        <p className="text-xs text-gray-500">
          {mBills} bills · returns {formatINR(sum(month, (d) => d.returns_paise))}
        </p>
        <Link to="/reports" className="mt-2 inline-block text-sm underline">Open reports</Link>
      </div>
    </section>
  )
}

function Card({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="rounded border bg-white p-3">
      <div className="text-xs text-gray-500">{label}</div>
      <div className="text-lg font-semibold tabular-nums">{value}</div>
      {sub && <div className="text-xs text-gray-500">{sub}</div>}
    </div>
  )
}

function Panel({ title, link, children }: { title: string; link: { to: string; label: string }; children: ReactNode }) {
  return (
    <div className="rounded border bg-white p-3">
      <div className="mb-2 flex items-center justify-between gap-2">
        <h2 className="font-medium">{title}</h2>
        <Link to={link.to} className="text-xs underline">{link.label}</Link>
      </div>
      {children}
    </div>
  )
}

function Row({ label, value, hot }: { label: string; value: number; hot?: boolean }) {
  return (
    <div className="flex items-center justify-between gap-2">
      <dt className="text-gray-700">{label}</dt>
      <dd className={'rounded px-2 py-0.5 tabular-nums ' + (hot ? 'bg-amber-100 font-medium text-amber-900' : 'bg-gray-100')}>{value}</dd>
    </div>
  )
}
