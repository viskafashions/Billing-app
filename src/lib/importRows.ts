// Reads product rows from a spreadsheet (Excel or CSV) and checks them BEFORE anything is saved.
// Prices are in rupees in the sheet; the database stores paise.
import { parseMoney } from './money'

export const COLUMNS = [
  'name', 'brand', 'category', 'hsn', 'size', 'colour', 'sku', 'barcode',
  'mrp', 'price', 'cost', 'stock', 'low_stock', 'gst',
] as const
export type Col = (typeof COLUMNS)[number]

// Friendly header names people are likely to type in Excel
const ALIASES: Record<string, Col> = {
  name: 'name', product: 'name', productname: 'name', itemname: 'name', item: 'name', description: 'name',
  brand: 'brand',
  category: 'category', type: 'category',
  hsn: 'hsn', hsncode: 'hsn',
  size: 'size',
  colour: 'colour', color: 'colour',
  sku: 'sku',
  barcode: 'barcode', barcodeno: 'barcode',
  mrp: 'mrp',
  price: 'price', sellingprice: 'price', saleprice: 'price', sp: 'price', rate: 'price',
  cost: 'cost', costprice: 'cost', purchasecost: 'cost', purchaseprice: 'cost',
  stock: 'stock', qty: 'stock', quantity: 'stock', openingstock: 'stock',
  lowstock: 'low_stock', lowstockalert: 'low_stock', reorderlevel: 'low_stock',
  gst: 'gst', gstrate: 'gst', gstpercent: 'gst', gstpct: 'gst',
}

const squash = (h: string) => h.toLowerCase().replace(/[^a-z0-9]/g, '')

export function mapHeader(header: string[]) {
  const index: Partial<Record<Col, number>> = {}
  const unknown: string[] = []
  header.forEach((h, i) => {
    if (!h.trim()) return
    const col = ALIASES[squash(h)]
    if (!col) unknown.push(h.trim())
    else if (index[col] === undefined) index[col] = i
  })
  return { index, unknown }
}

export type ImportRow = {
  line: number // row number as shown in Excel (header is row 1)
  name: string; brand: string; category: string; hsn: string
  size: string; colour: string; sku: string; barcode: string
  mrp: number; price: number; cost: number; stock: number; low_stock: number | null
  gst: number | null // null = automatic garment slab
}

const isInt = (n: number) => Number.isInteger(n)

export function validateRows(
  rows: string[][],
  index: Partial<Record<Col, number>>,
  allowedRates: number[],
  opts: { requireSku?: boolean } = {}
): { ok: ImportRow[]; errors: string[] } {
  const ok: ImportRow[] = []
  const errors: string[] = []
  const seenVariant = new Map<string, number>()
  const seenSku = new Map<string, number>()
  const seenBarcode = new Map<string, number>()
  const productGst = new Map<string, number | null>()

  rows.forEach((r, k) => {
    const line = k + 2
    const get = (c: Col) => (index[c] !== undefined ? (r[index[c]!] ?? '').trim() : '')
    const bad: string[] = []

    const name = get('name')
    if (!name) bad.push('name is empty')

    const mrp = parseMoney(get('mrp'))
    const price = parseMoney(get('price'))
    if (mrp === null || mrp <= 0) bad.push('MRP must be a number above 0')
    if (price === null || price <= 0) bad.push('price must be a number above 0')
    if (mrp !== null && price !== null && price > mrp) bad.push('price is higher than MRP')

    let cost = 0
    if (get('cost') !== '') {
      const c = parseMoney(get('cost'))
      if (c === null || c < 0) bad.push('cost must be a number')
      else cost = c
    }

    let stock = 0
    if (get('stock') !== '') {
      const s = Number(get('stock').replace(/,/g, ''))
      if (!Number.isFinite(s) || s < 0 || !isInt(s)) bad.push('stock must be a whole number')
      else stock = s
    }

    let low: number | null = null
    if (get('low_stock') !== '') {
      const s = Number(get('low_stock'))
      if (!Number.isFinite(s) || s < 0 || !isInt(s)) bad.push('low stock level must be a whole number')
      else low = s
    }

    let gst: number | null = null
    const g = get('gst').replace('%', '').trim().toLowerCase()
    if (g !== '' && g !== 'auto') {
      const n = Number(g)
      if (!Number.isFinite(n) || !allowedRates.includes(n)) {
        bad.push(`GST ${get('gst')} is not in your allowed list (${allowedRates.join(', ')}) or "auto"`)
      } else gst = n
    }

    const size = get('size'), colour = get('colour'), brand = get('brand')
    const sku = get('sku')
    // Barcode left empty = use the SKU, so labels and scanning match the shop's own codes
    const barcode = get('barcode') || (opts.requireSku ? sku : '')
    if (opts.requireSku && !sku) bad.push('SKU is empty')

    if (name) {
      const pkey = `${name.toLowerCase()}|${brand.toLowerCase()}`
      if (productGst.has(pkey) && productGst.get(pkey) !== gst) bad.push('GST differs from an earlier row of the same product')
      else productGst.set(pkey, gst)

      const vkey = `${pkey}|${size.toLowerCase()}|${colour.toLowerCase()}`
      if (seenVariant.has(vkey)) bad.push(`same product, size and colour as row ${seenVariant.get(vkey)}`)
      else seenVariant.set(vkey, line)
    }
    if (sku) {
      if (seenSku.has(sku.toLowerCase())) bad.push(`SKU already used in row ${seenSku.get(sku.toLowerCase())}`)
      else seenSku.set(sku.toLowerCase(), line)
    }
    if (barcode) {
      if (seenBarcode.has(barcode.toLowerCase())) bad.push(`barcode already used in row ${seenBarcode.get(barcode.toLowerCase())}`)
      else seenBarcode.set(barcode.toLowerCase(), line)
    }

    if (bad.length) errors.push(`Row ${line}: ${bad.join('; ')}`)
    else {
      ok.push({
        line, name, brand, category: get('category'), hsn: get('hsn'), size, colour, sku, barcode,
        mrp: mrp!, price: price!, cost, stock, low_stock: low, gst,
      })
    }
  })
  return { ok, errors }
}

/** Simple CSV reader (quotes, commas inside quotes, Windows line endings, Excel's BOM). */
export function parseCsv(input: string): string[][] {
  const text = input.replace(/^﻿/, '')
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

/** Turn whatever an Excel cell holds into plain text. */
export function cellText(c: unknown): string {
  if (c === null || c === undefined) return ''
  if (c instanceof Date) return c.toISOString().slice(0, 10)
  return String(c).trim()
}
