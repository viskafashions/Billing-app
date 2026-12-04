import { useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { fetchPaged } from '../lib/fetchPaged'
import { formatINR, toRupees } from '../lib/money'
import { downloadBlob, downloadCsv, rowsToCsv, toCsv } from '../lib/csv'
import { makeZip, type ZipFile } from '../lib/zip'
import { addDays, daysBetween, fyRange, isDate, monthRange, prevMonthRange, showDate, todayIST } from '../lib/dates'
import { bestSellers, groupItems, slowSellers, type GroupBy, type GroupRow, type ItemRow } from '../lib/reportItems'
import { inputCls } from '../components/Field'

// ---------- types of the rows the report functions return ----------
type DayRow = { day: string; bills: number; pieces: number; subtotal_paise: number; discount_paise: number; shipping_paise: number; sales_paise: number; returns_paise: number; net_paise: number }
type ChannelRow = { channel: string; bills: number; sales_paise: number; returns_paise: number; net_paise: number }
type PayRow = { mode: string; sales_paise: number; dues_received_paise: number; refunded_paise: number; net_paise: number }
type GstRow = { hsn: string; gst_rate: number; taxable_paise: number; cgst_paise: number; sgst_paise: number; igst_paise: number; tax_paise: number; value_paise: number }
type StockRow = { category: string; variants: number; pieces: number; cost_paise: number; selling_paise: number; mrp_paise: number }
type ProfitRow = { day: string; revenue_paise: number; cost_paise: number; profit_paise: number }

type Kind = 'text' | 'int' | 'money' | 'rate' | 'date'
type Col = { key: string; label: string; kind?: Kind; total?: boolean }

const TABS: ReadonlyArray<readonly [string, string]> = [
  ['sales', 'Sales'], ['items', 'Best & slow sellers'], ['profit', 'Profit'],
  ['gst', 'GST'], ['stock', 'Stock value'], ['backup', 'Backup'],
]

const rpcAll = <T,>(name: string, args?: Record<string, unknown>) =>
  fetchPaged<T>((a, b) => supabase.rpc(name, args ?? {}).range(a, b))

// Backup list: table name and the column that gives a stable order while paging
const BACKUP_TABLES: ReadonlyArray<readonly [string, string]> = [
  ['profiles', 'id'], ['products', 'id'], ['variants', 'id'], ['variant_costs', 'variant_id'],
  ['stock_movements', 'id'], ['customers', 'id'], ['sales', 'id'], ['sale_items', 'id'],
  ['sale_item_costs', 'sale_item_id'], ['payments', 'id'], ['credit_notes', 'id'], ['credit_note_items', 'id'],
  ['ledger_entries', 'id'], ['suppliers', 'id'], ['purchases', 'id'], ['purchase_items', 'id'],
  ['orders', 'id'], ['order_items', 'id'], ['shop_settings', 'id'], ['gst_slab_rules', 'id'],
]
const LAST_BACKUP_KEY = 'lastBackupAt'

const readLastBackup = (): string | null => {
  try { return localStorage.getItem(LAST_BACKUP_KEY) } catch { return null }
}

export default function Reports() {
  const [params, setParams] = useSearchParams()
  const tab = TABS.some(([k]) => k === params.get('tab')) ? (params.get('tab') as string) : 'sales'
  const setTab = (t: string) => setParams({ tab: t }, { replace: true })

  const today = todayIST()
  const [from, setFrom] = useState(monthRange(today).from)
  const [to, setTo] = useState(today)

  const rangeError = !isDate(from) || !isDate(to)
    ? 'Pick both dates.'
    : from > to
      ? 'The "from" date must not be after the "to" date.'
      : daysBetween(from, to) > 365
        ? 'Please pick 1 year or less at a time.'
        : ''
  const needsRange = tab !== 'stock' && tab !== 'backup'

  const preset = (f: string, t: string) => { setFrom(f); setTo(t) }

  const lastBackup = readLastBackup()
  const backupAge = lastBackup ? daysBetween(lastBackup.slice(0, 10), today) : null

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-xl font-semibold">Reports</h1>
        <p className="text-xs text-gray-500">Owner only. Days are Indian days. Cancelled bills are left out.</p>
      </div>

      {(backupAge === null || backupAge > 7) && tab !== 'backup' && (
        <button onClick={() => setTab('backup')} className="w-full rounded border border-amber-300 bg-amber-50 px-3 py-2 text-left text-sm text-amber-900">
          {backupAge === null ? 'You have not taken a backup from this computer yet.' : `Your last backup from this computer was ${backupAge} days ago.`}{' '}
          <span className="underline">Take a backup now</span>
        </button>
      )}

      <div className="flex flex-wrap gap-1 border-b">
        {TABS.map(([k, label]) => (
          <button key={k} onClick={() => setTab(k)}
            className={'px-3 py-2 text-sm ' + (tab === k ? 'border-b-2 border-gray-900 font-medium' : 'text-gray-500')}>
            {label}
          </button>
        ))}
      </div>

      {needsRange && (
        <div className="space-y-2 rounded border bg-white p-3">
          <div className="flex flex-wrap items-end gap-3">
            <label className="text-sm">
              <span className="mb-1 block text-gray-600">From</span>
              <input type="date" className={inputCls} value={from} onChange={(e) => setFrom(e.target.value)} />
            </label>
            <label className="text-sm">
              <span className="mb-1 block text-gray-600">To</span>
              <input type="date" className={inputCls} value={to} onChange={(e) => setTo(e.target.value)} />
            </label>
            <div className="flex flex-wrap gap-1 text-sm">
              <button className="rounded border px-2 py-1" onClick={() => preset(today, today)}>Today</button>
              <button className="rounded border px-2 py-1" onClick={() => preset(addDays(today, -1), addDays(today, -1))}>Yesterday</button>
              <button className="rounded border px-2 py-1" onClick={() => preset(addDays(today, -6), today)}>Last 7 days</button>
              <button className="rounded border px-2 py-1" onClick={() => preset(monthRange(today).from, today)}>This month</button>
              <button className="rounded border px-2 py-1" onClick={() => { const r = prevMonthRange(today); preset(r.from, r.to) }}>Last month</button>
              <button className="rounded border px-2 py-1" onClick={() => preset(fyRange(today).from, today)}>This financial year</button>
            </div>
          </div>
          {rangeError && <p className="text-sm text-red-600">{rangeError}</p>}
        </div>
      )}

      {needsRange && rangeError ? null : (
        <>
          {tab === 'sales' && <SalesTab from={from} to={to} />}
          {tab === 'items' && <ItemsTab from={from} to={to} />}
          {tab === 'profit' && <ProfitTab from={from} to={to} />}
          {tab === 'gst' && <GstTab from={from} to={to} />}
          {tab === 'stock' && <StockTab />}
          {tab === 'backup' && <BackupTab />}
        </>
      )}
    </div>
  )
}

// ---------- small shared pieces ----------

function useReport<T>(name: string, from: string | null, to: string | null) {
  const [rows, setRows] = useState<T[] | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    let dead = false
    setRows(null); setError('')
    rpcAll<T>(name, from && to ? { p_from: from, p_to: to } : {})
      .then((r) => { if (!dead) setRows(r) })
      .catch((e: Error) => { if (!dead) setError(e.message) })
    return () => { dead = true }
  }, [name, from, to])
  return { rows, error }
}

function Loading({ error, rows }: { error: string; rows: unknown[] | null }) {
  if (error) return <p className="rounded bg-red-50 p-3 text-sm text-red-700">Could not load: {error}</p>
  if (!rows) return <p className="text-sm text-gray-500">Loading...</p>
  return null
}

function Card({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="rounded border bg-white p-3">
      <div className="text-xs text-gray-500">{label}</div>
      <div className="text-lg font-semibold">{value}</div>
      {sub && <div className="text-xs text-gray-500">{sub}</div>}
    </div>
  )
}

const sum = <T,>(rows: T[], key: string) => rows.reduce((n, r) => n + (Number((r as Record<string, unknown>)[key]) || 0), 0)

function show(v: unknown, kind: Kind | undefined): string {
  if (v === null || v === undefined || v === '') return kind === 'date' || kind === 'text' || !kind ? '' : '0'
  if (kind === 'money') return formatINR(Number(v))
  if (kind === 'int') return Number(v).toLocaleString('en-IN')
  if (kind === 'rate') return Number(v) + '%'
  if (kind === 'date') return showDate(String(v).slice(0, 10))
  return String(v)
}

function DataTable<T extends object>({ title, rows, cols, file, note, hideTotals }: {
  title: string; rows: T[]; cols: Col[]; file: string; note?: string; hideTotals?: boolean
}) {
  const exportCsv = () => {
    const csvCols = cols.map((c) => ({
      key: c.key, label: c.label,
      get: (r: Record<string, unknown>) => {
        const v = r[c.key]
        if (v === null || v === undefined) return ''
        if (c.kind === 'money') return toRupees(Number(v))
        return v
      },
    }))
    const hasTotals = !hideTotals && cols.some((c) => c.total)
    const out = rows.map((r) => ({ ...(r as Record<string, unknown>) }))
    let csv = toCsv<Record<string, unknown>>(out, csvCols)
    if (hasTotals) {
      const tr = cols.map((c, i) => (i === 0 ? 'Total' : c.total ? (c.kind === 'money' ? toRupees(sum(rows, c.key)) : String(sum(rows, c.key))) : ''))
      csv += tr.join(',') + '\r\n'
    }
    downloadCsv(file, csv)
  }
  const hasTotals = !hideTotals && cols.some((c) => c.total)
  return (
    <section className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <h2 className="font-medium">{title}</h2>
        <button onClick={exportCsv} disabled={rows.length === 0} className="rounded border px-3 py-1 text-sm disabled:opacity-40">Download CSV</button>
      </div>
      {note && <p className="text-xs text-gray-500">{note}</p>}
      <div className="overflow-x-auto rounded border bg-white">
        <table className="w-full text-sm">
          <thead className="bg-gray-50 text-left text-xs text-gray-600">
            <tr>{cols.map((c) => <th key={c.key} className={'px-3 py-2 ' + (c.kind && c.kind !== 'text' && c.kind !== 'date' ? 'text-right' : '')}>{c.label}</th>)}</tr>
          </thead>
          <tbody>
            {rows.length === 0 && <tr><td className="px-3 py-3 text-gray-500" colSpan={cols.length}>Nothing in this period.</td></tr>}
            {rows.map((r, i) => (
              <tr key={i} className="border-t">
                {cols.map((c) => (
                  <td key={c.key} className={'px-3 py-1.5 ' + (c.kind && c.kind !== 'text' && c.kind !== 'date' ? 'text-right tabular-nums' : '')}>
                    {show((r as Record<string, unknown>)[c.key], c.kind)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
          {hasTotals && rows.length > 0 && (
            <tfoot>
              <tr className="border-t-2 bg-gray-50 font-medium">
                {cols.map((c, i) => (
                  <td key={c.key} className={'px-3 py-2 ' + (c.kind && c.kind !== 'text' && c.kind !== 'date' ? 'text-right tabular-nums' : '')}>
                    {i === 0 ? 'Total' : c.total ? show(sum(rows, c.key), c.kind) : ''}
                  </td>
                ))}
              </tr>
            </tfoot>
          )}
        </table>
      </div>
    </section>
  )
}

const range = (from: string, to: string) => `${from}-to-${to}`

// ---------- Sales ----------

function SalesTab({ from, to }: { from: string; to: string }) {
  const days = useReport<DayRow>('report_sales_by_day', from, to)
  const channels = useReport<ChannelRow>('report_by_channel', from, to)
  const pays = useReport<PayRow>('report_by_payment', from, to)
  const err = days.error || channels.error || pays.error
  if (err || !days.rows || !channels.rows || !pays.rows) return <Loading error={err} rows={days.rows && channels.rows && pays.rows} />

  const sales = sum(days.rows, 'sales_paise'), ret = sum(days.rows, 'returns_paise'), bills = sum(days.rows, 'bills')
  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Card label="Sales (with GST)" value={formatINR(sales)} sub={`${bills} bills, ${sum(days.rows, 'pieces')} pieces`} />
        <Card label="Returns (credit notes)" value={formatINR(ret)} />
        <Card label="Net sales" value={formatINR(sales - ret)} />
        <Card label="Average bill" value={bills ? formatINR(Math.round(sales / bills)) : '-'} />
      </div>
      <DataTable title="Sales by day" rows={days.rows} file={`sales-by-day-${range(from, to)}.csv`}
        note="Returns are counted on the day the credit note was made. Sales include shipping."
        cols={[
          { key: 'day', label: 'Day', kind: 'date' },
          { key: 'bills', label: 'Bills', kind: 'int', total: true },
          { key: 'pieces', label: 'Pieces', kind: 'int', total: true },
          { key: 'subtotal_paise', label: 'Before discount', kind: 'money', total: true },
          { key: 'discount_paise', label: 'Discount', kind: 'money', total: true },
          { key: 'shipping_paise', label: 'Shipping', kind: 'money', total: true },
          { key: 'sales_paise', label: 'Sales', kind: 'money', total: true },
          { key: 'returns_paise', label: 'Returns', kind: 'money', total: true },
          { key: 'net_paise', label: 'Net', kind: 'money', total: true },
        ]} />
      <DataTable title="By channel" rows={channels.rows} file={`sales-by-channel-${range(from, to)}.csv`}
        cols={[
          { key: 'channel', label: 'Channel' },
          { key: 'bills', label: 'Bills', kind: 'int', total: true },
          { key: 'sales_paise', label: 'Sales', kind: 'money', total: true },
          { key: 'returns_paise', label: 'Returns', kind: 'money', total: true },
          { key: 'net_paise', label: 'Net', kind: 'money', total: true },
        ]} />
      <DataTable title="By payment mode" rows={pays.rows} file={`sales-by-payment-${range(from, to)}.csv`} hideTotals
        note="Cash, UPI and card: money in hand = sales paid + dues received - refunds paid. 'credit' is money still to come from customers; 'credit_note' is value paid with earlier return slips. Refunds are counted on the day the credit note was made."
        cols={[
          { key: 'mode', label: 'Mode' },
          { key: 'sales_paise', label: 'Paid on bills', kind: 'money' },
          { key: 'dues_received_paise', label: 'Dues received', kind: 'money' },
          { key: 'refunded_paise', label: 'Refunded', kind: 'money' },
          { key: 'net_paise', label: 'Net', kind: 'money' },
        ]} />
    </div>
  )
}

// ---------- Best and slow sellers ----------

const GROUPS: ReadonlyArray<readonly [GroupBy, string]> = [
  ['variant', 'Each item (size + colour)'], ['product', 'Product'], ['size', 'Size'], ['colour', 'Colour'], ['category', 'Category'],
]

function ItemsTab({ from, to }: { from: string; to: string }) {
  const { rows, error } = useReport<ItemRow>('report_items', from, to)
  const [by, setBy] = useState<GroupBy>('variant')
  const grouped = useMemo(() => (rows ? groupItems(rows, by) : []), [rows, by])
  const best = useMemo(() => bestSellers(grouped), [grouped])
  const slow = useMemo(() => slowSellers(grouped), [grouped])
  if (error || !rows) return <Loading error={error} rows={rows} />

  const cols: Col[] = [
    { key: 'label', label: by === 'variant' ? 'Item' : GROUPS.find((g) => g[0] === by)![1] },
    { key: 'qty', label: 'Sold', kind: 'int', total: true },
    { key: 'stock', label: 'In stock', kind: 'int', total: true },
    { key: 'revenue_paise', label: 'Sales', kind: 'money', total: true },
    { key: 'profit_paise', label: 'Profit', kind: 'money', total: true },
    { key: 'last_sold', label: 'Last sold', kind: 'date' },
  ]
  return (
    <div className="space-y-6">
      <label className="block max-w-xs text-sm">
        <span className="mb-1 block text-gray-600">Group by</span>
        <select className={inputCls} value={by} onChange={(e) => setBy(e.target.value as GroupBy)}>
          {GROUPS.map(([k, label]) => <option key={k} value={k}>{label}</option>)}
        </select>
      </label>
      <DataTable<GroupRow> title="Best sellers (top 50)" rows={best} cols={cols} file={`best-sellers-${by}-${range(from, to)}.csv`}
        note="Pieces sold minus pieces returned. Profit = selling value without GST minus purchase cost." />
      <DataTable<GroupRow> title="Slow sellers (top 50)" rows={slow} cols={cols} file={`slow-sellers-${by}-${range(from, to)}.csv`}
        note="Only things still in stock. Never sold in this period comes first, then the oldest last sale. Pick a long period (for example 3 months) to judge slow stock." />
    </div>
  )
}

// ---------- Profit ----------

function ProfitTab({ from, to }: { from: string; to: string }) {
  const { rows, error } = useReport<ProfitRow>('report_profit_by_day', from, to)
  if (error || !rows) return <Loading error={error} rows={rows} />
  const rev = sum(rows, 'revenue_paise'), cost = sum(rows, 'cost_paise'), profit = sum(rows, 'profit_paise')
  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Card label="Sales without GST" value={formatINR(rev)} />
        <Card label="Purchase cost of what sold" value={formatINR(cost)} />
        <Card label="Profit" value={formatINR(profit)} />
        <Card label="Margin" value={rev > 0 ? ((profit / rev) * 100).toFixed(1) + '%' : '-'} />
      </div>
      <p className="rounded bg-amber-50 p-3 text-xs text-amber-900">
        This is profit on goods only: selling value (without GST) minus what you paid for the pieces. Shipping income, rent, salaries
        and other shop expenses are not included. Pieces returned and put back on the shelf are taken out; damaged returns keep their cost.
      </p>
      <DataTable title="Profit by day" rows={rows} file={`profit-by-day-${range(from, to)}.csv`}
        cols={[
          { key: 'day', label: 'Day', kind: 'date' },
          { key: 'revenue_paise', label: 'Sales without GST', kind: 'money', total: true },
          { key: 'cost_paise', label: 'Cost', kind: 'money', total: true },
          { key: 'profit_paise', label: 'Profit', kind: 'money', total: true },
        ]} />
    </div>
  )
}

// ---------- GST ----------

function GstTab({ from, to }: { from: string; to: string }) {
  const { rows, error } = useReport<GstRow>('report_gst', from, to)
  if (error || !rows) return <Loading error={error} rows={rows} />
  return (
    <div className="space-y-4">
      <DataTable title="GST summary by HSN and rate" rows={rows} file={`gst-summary-${range(from, to)}.csv`}
        note="Sales and shipping (service code 9965) minus returns, so the totals are what you report. Give this file to your accountant; it is a summary, not the filed return."
        cols={[
          { key: 'hsn', label: 'HSN / SAC' },
          { key: 'gst_rate', label: 'Rate', kind: 'rate' },
          { key: 'taxable_paise', label: 'Taxable value', kind: 'money', total: true },
          { key: 'cgst_paise', label: 'CGST', kind: 'money', total: true },
          { key: 'sgst_paise', label: 'SGST', kind: 'money', total: true },
          { key: 'igst_paise', label: 'IGST', kind: 'money', total: true },
          { key: 'tax_paise', label: 'Total GST', kind: 'money', total: true },
          { key: 'value_paise', label: 'Invoice value', kind: 'money', total: true },
        ]} />
    </div>
  )
}

// ---------- Stock value ----------

function StockTab() {
  const { rows, error } = useReport<StockRow>('report_stock_value', null, null)
  if (error || !rows) return <Loading error={error} rows={rows} />
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Card label="Pieces in stock" value={sum(rows, 'pieces').toLocaleString('en-IN')} />
        <Card label="Value at cost" value={formatINR(sum(rows, 'cost_paise'))} />
        <Card label="Value at selling price" value={formatINR(sum(rows, 'selling_paise'))} />
        <Card label="Value at MRP" value={formatINR(sum(rows, 'mrp_paise'))} />
      </div>
      <DataTable title="Stock value by category (right now)" rows={rows} file={`stock-value-${todayIST()}.csv`}
        note="Counts all pieces on the shelf, including ones reserved for online orders. Items with no purchase cost entered count as zero cost."
        cols={[
          { key: 'category', label: 'Category' },
          { key: 'variants', label: 'Items in stock', kind: 'int', total: true },
          { key: 'pieces', label: 'Pieces', kind: 'int', total: true },
          { key: 'cost_paise', label: 'At cost', kind: 'money', total: true },
          { key: 'selling_paise', label: 'At selling price', kind: 'money', total: true },
          { key: 'mrp_paise', label: 'At MRP', kind: 'money', total: true },
        ]} />
    </div>
  )
}

// ---------- Backup ----------

function BackupTab() {
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState('')
  const [error, setError] = useState('')
  const [done, setDone] = useState<string | null>(null)
  const [last, setLast] = useState<string | null>(readLastBackup())

  const run = async () => {
    setBusy(true); setError(''); setDone(null)
    try {
      const files: ZipFile[] = []
      const enc = new TextEncoder()
      const counts: string[] = []
      for (const [table, order] of BACKUP_TABLES) {
        setProgress(`Reading ${table}...`)
        const rows = await fetchPaged<Record<string, unknown>>((a, b) => supabase.from(table).select('*').order(order).range(a, b))
        files.push({ name: `${table}.csv`, data: enc.encode(rowsToCsv(rows)) })
        counts.push(`${table}: ${rows.length}`)
      }
      setProgress('Reading counters...')
      const counters = await rpcAll<Record<string, unknown>>('backup_counters')
      files.push({ name: 'counters.csv', data: enc.encode(rowsToCsv(counters, ['counter', 'fy', 'last_no'])) })
      counts.push(`counters: ${counters.length}`)

      const now = new Date()
      const readme = [
        'SHOP BACKUP',
        `Taken: ${now.toISOString()} (UTC)  /  ${todayIST(now)} (India date)`,
        '',
        'One CSV file per table. Open them in Excel or Google Sheets.',
        'Money columns ending in _paise are in paise: 100 paise = Rs 1.',
        'counters.csv holds the last invoice, credit note and order number used in each financial year.',
        'Login passwords are not part of this backup (they are kept safely by Supabase). profiles.csv lists who has which role.',
        '',
        'This file contains customer phone numbers and your purchase costs. Keep it private.',
        'Do not edit these files. If something is ever lost, keep this zip safe and ask for help restoring it.',
        '',
        'Rows per table:',
        ...counts,
        '',
      ].join('\r\n')
      files.push({ name: 'README.txt', data: enc.encode(readme) })

      setProgress('Packing the zip file...')
      const zip = makeZip(files, now)
      downloadBlob(`shop-backup-${todayIST(now)}.zip`, new Blob([zip.buffer as ArrayBuffer], { type: 'application/zip' }))
      const stamp = now.toISOString()
      try { localStorage.setItem(LAST_BACKUP_KEY, stamp) } catch { /* private window: ignore */ }
      setLast(stamp)
      setDone(counts.join(', '))
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false); setProgress('')
    }
  }

  return (
    <div className="max-w-2xl space-y-4">
      <p className="text-sm text-gray-700">
        This downloads everything in your shop (products, stock, bills, customers, purchases, settings) as one zip file with a CSV
        for each table. Take one every week and keep a copy somewhere other than this computer, for example Google Drive or a pen drive.
      </p>
      <p className="rounded bg-amber-50 p-3 text-xs text-amber-900">
        The file contains customer phone numbers and your purchase costs, so do not share it. Supabase also keeps its own automatic
        backups, but check your plan: the free plan does not give you a backup you can restore yourself.
      </p>
      <button onClick={run} disabled={busy} className="rounded bg-gray-900 px-4 py-2 text-white disabled:opacity-50">
        {busy ? 'Working...' : 'Download full backup'}
      </button>
      {busy && <p className="text-sm text-gray-600">{progress} Please keep this page open.</p>}
      {error && <p className="rounded bg-red-50 p-3 text-sm text-red-700">Backup failed: {error}. Nothing was saved, so please try again.</p>}
      {done && <p className="rounded bg-green-50 p-3 text-sm text-green-800">Backup downloaded. Rows: {done}. Check that the file opened fine, then copy it somewhere safe.</p>}
      <p className="text-xs text-gray-500">
        Last backup from this computer: {last ? showDate(last.slice(0, 10)) : 'never'}.
      </p>
    </div>
  )
}
