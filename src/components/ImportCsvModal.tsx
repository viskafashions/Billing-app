import { useState } from 'react'
import Modal from './Modal'
import { supabase } from '../lib/supabase'
import { parseMoney, toPaise } from '../lib/money'

const HEADER = 'name,brand,category,hsn,size,colour,sku,barcode,mrp,price,cost,stock,low_stock'
const SAMPLE = 'Cotton Shirt,Raymond,Shirts,6205,M,Blue,,,1499,1299,800,10,2'

function parseCsv(input: string): string[][] {
  const text = input.replace(/^\uFEFF/, '')
  const rows: string[][] = []
  let row: string[] = []
  let cur = ''
  let q = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { cur += '"'; i++ } else q = false } else cur += c
    } else if (c === '"') q = true
    else if (c === ',') { row.push(cur); cur = '' }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++
      row.push(cur); cur = ''; rows.push(row); row = []
    } else cur += c
  }
  if (cur !== '' || row.length) { row.push(cur); rows.push(row) }
  return rows.filter((r) => r.some((x) => x.trim() !== ''))
}

export default function ImportCsvModal({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [rows, setRows] = useState<string[][]>([])
  const [header, setHeader] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState(0)
  const [errors, setErrors] = useState<string[]>([])
  const [okCount, setOkCount] = useState<number | null>(null)

  const onFile = async (file: File | undefined) => {
    if (!file) return
    const all = parseCsv(await file.text())
    setHeader((all[0] ?? []).map((h) => h.trim().toLowerCase()))
    setRows(all.slice(1))
    setErrors([])
    setOkCount(null)
  }

  const downloadTemplate = () => {
    const blob = new Blob([HEADER + '\n' + SAMPLE + '\n'], { type: 'text/csv' })
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = 'products-template.csv'
    a.click()
  }

  const run = async () => {
    const idx = (name: string) => header.indexOf(name)
    for (const need of ['name', 'mrp', 'price']) {
      if (idx(need) < 0) return setErrors([`Column "${need}" is missing in the file header.`])
    }
    setBusy(true)
    setErrors([])
    setOkCount(null)
    const errs: string[] = []
    const cache = new Map<string, string>()
    let ok = 0
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i]
      const get = (n: string) => (idx(n) >= 0 ? (r[idx(n)] ?? '').trim() : '')
      const line = i + 2
      const mrp = parseMoney(get('mrp'))
      const price = parseMoney(get('price'))
      if (!get('name')) errs.push(`Row ${line}: name is empty`)
      else if (mrp === null || mrp <= 0) errs.push(`Row ${line}: invalid MRP`)
      else if (price === null || price <= 0) errs.push(`Row ${line}: invalid price`)
      else if (price > mrp) errs.push(`Row ${line}: price is higher than MRP`)
      else {
        const key = `${get('name').toLowerCase()}|${get('brand').toLowerCase()}`
        let pid = cache.get(key)
        if (!pid) {
          const { data, error } = await supabase.rpc('get_or_create_product', {
            p_name: get('name'), p_brand: get('brand'), p_category: get('category'), p_hsn: get('hsn'),
          })
          if (error) { errs.push(`Row ${line}: ${error.message}`); setProgress(i + 1); continue }
          pid = data as string
          cache.set(key, pid)
        }
        const { error } = await supabase.rpc('save_variant', {
          p_id: null, p_product_id: pid, p_size: get('size'), p_colour: get('colour'),
          p_sku: get('sku'), p_barcode: get('barcode'),
          p_mrp_paise: toPaise(get('mrp')), p_price_paise: toPaise(get('price')), p_cost_paise: toPaise(get('cost')),
          p_low_stock: get('low_stock') === '' ? 2 : parseInt(get('low_stock')) || 0,
          p_opening_stock: parseInt(get('stock')) || 0,
        })
        if (error) errs.push(`Row ${line}: ${error.message}`)
        else ok++
      }
      setProgress(i + 1)
    }
    setBusy(false)
    setOkCount(ok)
    setErrors(errs)
    onDone()
  }

  return (
    <Modal title="Import products from CSV" onClose={onClose} wide>
      <div className="space-y-3 text-sm">
        <p>
          Columns: <code className="break-all">{HEADER}</code>. Only name, mrp and price are required.
          Leave sku and barcode empty to create them automatically. One row per size/colour.
        </p>
        <button onClick={downloadTemplate} className="rounded border px-3 py-1">Download template</button>
        <div><input type="file" accept=".csv,text/csv" onChange={(e) => onFile(e.target.files?.[0])} /></div>
        {rows.length > 0 && (
          <>
            <p><b>{rows.length}</b> row(s) found. First rows:</p>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead><tr>{header.map((h, i) => <th key={i} className="pr-3">{h}</th>)}</tr></thead>
                <tbody>
                  {rows.slice(0, 5).map((r, i) => (
                    <tr key={i} className="border-t">{r.map((c, j) => <td key={j} className="pr-3">{c}</td>)}</tr>
                  ))}
                </tbody>
              </table>
            </div>
            <button onClick={run} disabled={busy} className="rounded bg-gray-900 px-4 py-2 text-white disabled:opacity-50">
              {busy ? `Importing ${progress} / ${rows.length}...` : `Import ${rows.length} row(s)`}
            </button>
          </>
        )}
        {okCount !== null && <p className="text-green-700">{okCount} item(s) imported.</p>}
        {errors.length > 0 && (
          <ul className="max-h-48 list-disc space-y-1 overflow-y-auto pl-5 text-red-600">
            {errors.map((e, i) => <li key={i}>{e}</li>)}
          </ul>
        )}
      </div>
    </Modal>
  )
}
