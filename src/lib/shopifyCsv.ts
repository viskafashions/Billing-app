// Turns a Shopify "Products > Export" CSV into the rows our product import already understands.
// Shopify writes ONE row per size/colour. Only the first row of a product has the title, vendor, type and status;
// the next rows repeat just the Handle. Extra picture rows have a Handle and an image and nothing else.
import { COLUMNS } from './importRows'

const norm = (s: string) => s.trim().toLowerCase()

/** True when the first row looks like a Shopify product export. */
export function isShopifyExport(header: string[]): boolean {
  const h = header.map(norm)
  return h.includes('handle') && h.includes('variant sku') && h.includes('variant price')
}

export type ShopifyConversion = {
  table: string[][] // header + rows in OUR column layout
  sources: number[] // sources[k] = row number in the Shopify file of table row k+1 (header is row 1)
  notes: string[]
  stats: { products: number; variants: number; imageRows: number; inactiveSkipped: number; withStock: boolean }
}

type Product = { title: string; vendor: string; type: string; category: string; status: string }

export function convertShopifyExport(input: string[][], opts: { includeInactive?: boolean } = {}): ShopifyConversion {
  const header = input[0].map(norm)
  const at = (name: string) => header.indexOf(name)
  const iHandle = at('handle'), iTitle = at('title'), iVendor = at('vendor'), iType = at('type')
  const iCat = at('product category'), iStatus = at('status')
  const iSku = at('variant sku'), iPrice = at('variant price'), iCompare = at('variant compare at price')
  const iCost = at('cost per item'), iQty = at('variant inventory qty')
  const optName = [at('option1 name'), at('option2 name'), at('option3 name')]
  const optVal = [at('option1 value'), at('option2 value'), at('option3 value')]
  const cell = (r: string[], i: number) => (i >= 0 ? (r[i] ?? '').trim() : '')

  const products = new Map<string, Product>()
  const table: string[][] = [[...COLUMNS]]
  const sources: number[] = []
  const stats = { products: 0, variants: 0, imageRows: 0, inactiveSkipped: 0, withStock: iQty >= 0 }
  const used = new Set<string>()
  let oddOptions = 0

  for (let i = 1; i < input.length; i++) {
    const r = input[i]
    const handle = cell(r, iHandle)
    if (!handle) continue

    if (!products.has(handle) || cell(r, iTitle) !== '') {
      const category = cell(r, iCat)
      products.set(handle, {
        title: cell(r, iTitle) || products.get(handle)?.title || '',
        vendor: cell(r, iVendor), type: cell(r, iType),
        category: category.includes('>') ? category.split('>').pop()!.trim() : category,
        status: norm(cell(r, iStatus)),
      })
    }
    const p = products.get(handle)!

    // Shopify's CSV writes number-only SKUs with a leading apostrophe (so Excel keeps them as text). The apostrophe is not part of the SKU.
    const sku = cell(r, iSku).replace(/^'+/, '').trim(), price = cell(r, iPrice)
    const firstOpt = cell(r, optVal[0])
    if (!sku && !price && !firstOpt) { stats.imageRows++; continue } // a picture-only row
    if (!opts.includeInactive && p.status && p.status !== 'active') { stats.inactiveSkipped++; continue }

    let size = '', colour = ''
    for (let k = 0; k < 3; k++) {
      const n = norm(cell(r, optName[k])), v = cell(r, optVal[k])
      if (!v || norm(v) === 'default title' || n === 'title') continue
      if (n.includes('size')) size = size ? `${size} / ${v}` : v
      else if (n.includes('colo')) colour = colour ? `${colour} / ${v}` : v
      else { colour = colour ? `${colour} / ${v}` : v; oddOptions++ } // e.g. Style, Material: keep it so variants stay distinct
    }

    // MRP = the "compare at" (crossed-out) price when it is higher than the selling price, else the selling price
    const pn = Number(price.replace(/[₹,\s]/g, '')), cn = Number(cell(r, iCompare).replace(/[₹,\s]/g, ''))
    const mrp = cell(r, iCompare) !== '' && Number.isFinite(cn) && Number.isFinite(pn) && cn > pn ? cell(r, iCompare) : price

    table.push([
      p.title, p.vendor, p.type || p.category, '', size, colour, sku, '' /* barcode: the app uses the SKU */,
      mrp, price, cell(r, iCost), cell(r, iQty), '', '',
    ])
    sources.push(i + 1)
    stats.variants++
    used.add(handle)
  }
  stats.products = used.size

  const notes: string[] = []
  if (stats.imageRows) notes.push(`${stats.imageRows} picture-only row(s) skipped.`)
  if (stats.inactiveSkipped) notes.push(`${stats.inactiveSkipped} variant(s) of Draft or Archived products skipped.`)
  if (oddOptions) notes.push(`${oddOptions} variant(s) have an option that is not Size or Colour (e.g. Style). It was added to the Colour field so each variant stays unique.`)
  if (!stats.withStock) notes.push('This file has no stock numbers, so every item will start with stock 0. Add opening stock in the app before you switch Shopify stock sync on, otherwise Shopify will show 0 stock.')
  return { table, sources, notes, stats }
}

/** Show errors and row numbers as they appear in the Shopify file. */
export function relabel(text: string, sources: number[]): string {
  return text.replace(/\b([Rr]ow )(\d+)/g, (m, w: string, n: string) => {
    const s = sources[Number(n) - 2]
    return s ? `${w}${s}` : m
  })
}
