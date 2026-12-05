import { useState } from 'react'
import Modal from './Modal'
import { supabase } from '../lib/supabase'
import { useSettings } from '../lib/settings'
import { COLUMNS, cellText, mapHeader, parseCsv, validateRows, type ImportRow } from '../lib/importRows'
import { convertShopifyExport, isShopifyExport, relabel } from '../lib/shopifyCsv'

const CSV_SAMPLE = COLUMNS.join(',') + '\nCotton Shirt,Raymond,Shirts,6205,M,Blue,SH-001-M-BL,,1499,1299,800,10,2,auto\n'

export default function ImportCsvModal({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const { settings } = useSettings()
  const allowed = settings?.allowed_gst_rates ?? [0, 5, 18, 40]
  const [fileName, setFileName] = useState('')
  const [valid, setValid] = useState<ImportRow[]>([])
  const [problems, setProblems] = useState<string[]>([])
  const [notes, setNotes] = useState<string[]>([])
  const [total, setTotal] = useState(0)
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState(0)
  const [runErrors, setRunErrors] = useState<string[]>([])
  const [okCount, setOkCount] = useState<number | null>(null)
  const [rawTable, setRawTable] = useState<string[][] | null>(null)
  const [includeInactive, setIncludeInactive] = useState(false)
  const [shopifyFile, setShopifyFile] = useState(false)

  const reset = () => {
    setValid([]); setProblems([]); setNotes([]); setTotal(0); setRunErrors([]); setOkCount(null)
  }

  const onFile = async (file: File | undefined) => {
    reset()
    setRawTable(null)
    if (!file) return
    setFileName(file.name)
    const lower = file.name.toLowerCase()
    let table: string[][]
    try {
      if (lower.endsWith('.xlsx')) {
        const { default: readXlsxFile } = await import('read-excel-file')
        const raw = (await readXlsxFile(file)) as unknown[][]
        table = raw.map((r) => r.map(cellText)).filter((r) => r.some((x) => x !== ''))
      } else if (lower.endsWith('.csv')) {
        table = parseCsv(await file.text())
      } else if (lower.endsWith('.xls')) {
        return setProblems(['Old .xls files are not supported. In Excel choose File > Save As > "Excel Workbook (.xlsx)" and try again.'])
      } else {
        return setProblems(['Please choose an Excel (.xlsx) or CSV file.'])
      }
    } catch {
      return setProblems(['Could not read this file. Make sure it is a normal .xlsx file and not password protected.'])
    }
    if (table.length < 2) return setProblems(['The sheet has no product rows. Row 1 must be the column names, products start on row 2.'])
    setRawTable(table)
    prepare(table, includeInactive)
  }

  // Turns the sheet into checked rows. A Shopify product export is converted first.
  const prepare = (table: string[][], withInactive: boolean) => {
    setValid([]); setProblems([]); setNotes([]); setTotal(0)
    let sources: number[] | null = null
    const extra: string[] = []
    setShopifyFile(false)
    if (isShopifyExport(table[0])) {
      const c = convertShopifyExport(table, { includeInactive: withInactive })
      setShopifyFile(true)
      table = c.table
      sources = c.sources
      extra.push(`Shopify export recognised: ${c.stats.variants} variant(s) of ${c.stats.products} product(s). Barcodes will be the SKU.`, ...c.notes)
      if (table.length < 2) { setNotes(extra); return setProblems(['No variants found in this Shopify file.']) }
    }

    const { index, unknown } = mapHeader(table[0])
    const missing = (['name', 'sku', 'mrp', 'price'] as const).filter((c) => index[c] === undefined)
    if (missing.length) {
      return setProblems([`Column(s) missing in row 1: ${missing.join(', ')}. Use the template for the exact names.`])
    }
    const notes2 = [...extra]
    if (!sources && unknown.length) notes2.push(`These columns are not used and were ignored: ${unknown.join(', ')}`)
    setNotes(notes2)

    const body = table.slice(1)
    const res = validateRows(body, index, allowed, { requireSku: true })
    setTotal(body.length)
    setValid(sources ? res.ok.map((r) => ({ ...r, line: sources![r.line - 2] ?? r.line })) : res.ok)
    setProblems(sources ? res.errors.map((e) => relabel(e, sources!)) : res.errors)
  }

  const downloadCsv = () => {
    const blob = new Blob([CSV_SAMPLE], { type: 'text/csv' })
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = 'products-template.csv'
    a.click()
  }

  const run = async () => {
    setBusy(true)
    setRunErrors([])
    setOkCount(null)
    const errs: string[] = []
    const cache = new Map<string, string>()
    let ok = 0
    for (let i = 0; i < valid.length; i++) {
      const r = valid[i]
      const key = `${r.name.toLowerCase()}|${r.brand.toLowerCase()}`
      let pid = cache.get(key)
      if (!pid) {
        const { data, error } = await supabase.rpc('get_or_create_product', {
          p_name: r.name, p_brand: r.brand, p_category: r.category, p_hsn: r.hsn,
        })
        if (error) { errs.push(`Row ${r.line}: ${error.message}`); setProgress(i + 1); continue }
        pid = data as string
        cache.set(key, pid)
        if (r.gst !== null) {
          const { error: ge } = await supabase.from('products').update({ gst_rate: r.gst }).eq('id', pid)
          if (ge) errs.push(`Row ${r.line}: product saved but GST rate not set (${ge.message})`)
        }
      }
      const { error } = await supabase.rpc('save_variant', {
        p_id: null, p_product_id: pid, p_size: r.size, p_colour: r.colour, p_sku: r.sku, p_barcode: r.barcode || r.sku,
        p_mrp_paise: Math.round(r.mrp * 100), p_price_paise: Math.round(r.price * 100), p_cost_paise: Math.round(r.cost * 100),
        p_low_stock: r.low_stock ?? 2, p_opening_stock: r.stock,
      })
      if (error) errs.push(`Row ${r.line}: ${error.message}`)
      else ok++
      setProgress(i + 1)
    }
    setBusy(false)
    setOkCount(ok)
    setRunErrors(errs)
    onDone()
  }

  return (
    <Modal title="Import products from Excel" onClose={onClose} wide>
      <div className="space-y-3 text-sm">
        <p>
          Fill the Excel template with one row per size and colour, then choose the file below. <b>name</b>, <b>sku</b>, <b>mrp</b>{' '}
          and <b>price</b> are required. Every SKU must be different. If you leave <b>barcode</b> empty, the SKU is used as the barcode,
          so your labels and scanner use your own codes. Prices are in rupees, with GST included.
        </p>
        <div className="flex flex-wrap gap-2">
          <a href="/products-template.xlsx" download className="rounded border px-3 py-1">Download Excel template</a>
          <button onClick={downloadCsv} className="rounded border px-3 py-1">CSV template</button>
        </div>
        <input type="file" accept=".xlsx,.csv" onChange={(e) => onFile(e.target.files?.[0])} />
        <p className="text-xs text-gray-500">
          Coming from Shopify? In Shopify admin go to <b>Products &gt; Export</b>, choose "All products" and "CSV for Excel, Numbers, or other spreadsheet programs",
          and choose that file here. It is converted automatically. Error row numbers match the rows of your Shopify file.
        </p>
        {shopifyFile && (
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={includeInactive} onChange={(e) => { setIncludeInactive(e.target.checked); if (rawTable) prepare(rawTable, e.target.checked) }} />
            Also import Draft and Archived products
          </label>
        )}
        <p className="text-xs text-gray-500">
          SKU, barcode and HSN codes that start with 0 must be formatted as Text in Excel, or Excel drops the zero. Items whose size and
          colour already exist are rejected: change those with Edit on the Products page.
        </p>

        {notes.map((n, i) => <p key={i} className="text-amber-700">{n}</p>)}

        {fileName && total > 0 && (
          <p>
            <b>{fileName}</b>: {total} row(s) read. <span className="text-green-700">{valid.length} ready</span>
            {problems.length > 0 && <>, <span className="text-red-700">{problems.length} with problems</span></>}.
          </p>
        )}

        {problems.length > 0 && (
          <div>
            <p className="font-medium text-red-700">Fix these in your sheet (rows with problems are skipped):</p>
            <ul className="max-h-48 list-disc space-y-1 overflow-y-auto pl-5 text-red-600">
              {problems.map((e, i) => <li key={i}>{e}</li>)}
            </ul>
          </div>
        )}

        {valid.length > 0 && okCount === null && (
          <>
            <div className="max-h-48 overflow-auto rounded border">
              <table className="w-full text-left text-xs">
                <thead className="sticky top-0 bg-gray-50 text-gray-600">
                  <tr><th className="p-1">Product</th><th className="p-1">Size</th><th className="p-1">Colour</th><th className="p-1 text-right">MRP</th><th className="p-1 text-right">Price</th><th className="p-1 text-right">Stock</th><th className="p-1">GST</th></tr>
                </thead>
                <tbody>
                  {valid.slice(0, 20).map((r) => (
                    <tr key={r.line} className="border-t">
                      <td className="p-1">{r.name}</td><td className="p-1">{r.size}</td><td className="p-1">{r.colour}</td>
                      <td className="p-1 text-right">{r.mrp}</td><td className="p-1 text-right">{r.price}</td>
                      <td className="p-1 text-right">{r.stock}</td><td className="p-1">{r.gst === null ? 'auto' : `${r.gst}%`}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {valid.length > 20 && <p className="text-xs text-gray-500">Showing the first 20 of {valid.length}.</p>}
            <button onClick={run} disabled={busy} className="rounded bg-gray-900 px-4 py-2 text-white disabled:opacity-50">
              {busy ? `Importing ${progress} / ${valid.length}...` : `Import ${valid.length} item(s)`}
            </button>
          </>
        )}

        {okCount !== null && <p className="text-green-700">{okCount} item(s) imported.</p>}
        {runErrors.length > 0 && (
          <div>
            <p className="font-medium text-red-700">These rows could not be saved:</p>
            <ul className="max-h-48 list-disc space-y-1 overflow-y-auto pl-5 text-red-600">
              {runErrors.map((e, i) => <li key={i}>{e}</li>)}
            </ul>
          </div>
        )}
      </div>
    </Modal>
  )
}
