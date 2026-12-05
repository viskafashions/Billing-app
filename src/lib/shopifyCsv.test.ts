import { describe, it, expect } from 'vitest'
import { isShopifyExport, convertShopifyExport, relabel } from './shopifyCsv'

const H = ['Handle', 'Title', 'Vendor', 'Type', 'Product Category', 'Option1 Name', 'Option1 Value', 'Option2 Name', 'Option2 Value',
  'Variant SKU', 'Variant Price', 'Variant Compare At Price', 'Cost per item', 'Image Src', 'Status']
const row = (o: Record<string, string>) => H.map((h) => o[h] ?? '')

describe('shopify export', () => {
  it('detects the file', () => {
    expect(isShopifyExport(H)).toBe(true)
    expect(isShopifyExport(['name', 'sku', 'mrp', 'price'])).toBe(false)
  })
  const data = [H,
    row({ Handle: 'kurta', Title: 'Silk Kurta', Vendor: 'Viska', Type: 'Kurtas', 'Product Category': 'Apparel > Clothing > Dresses', 'Option1 Name': 'Size', 'Option1 Value': 'M', 'Option2 Name': 'Color', 'Option2 Value': 'Red', 'Variant SKU': 'K-M-R', 'Variant Price': '1,299.00', 'Variant Compare At Price': '1999', 'Cost per item': '700', Status: 'active' }),
    row({ Handle: 'kurta', 'Option1 Name': 'Size', 'Option1 Value': 'L', 'Option2 Value': 'Red', 'Variant SKU': 'K-L-R', 'Variant Price': '1299', 'Variant Compare At Price': '1000' }),
    row({ Handle: 'kurta', 'Image Src': 'https://x/y.jpg' }),
    row({ Handle: 'scarf', Title: 'Scarf', Vendor: 'Viska', 'Product Category': 'Apparel > Accessories > Scarves', 'Option1 Name': 'Title', 'Option1 Value': 'Default Title', 'Variant SKU': '', 'Variant Price': '299', Status: 'active' }),
    row({ Handle: 'old', Title: 'Old', 'Option1 Name': 'Title', 'Option1 Value': 'Default Title', 'Variant SKU': 'OLD-1', 'Variant Price': '100', Status: 'draft' }),
  ]
  it('carries product fields to later rows and maps options', () => {
    const c = convertShopifyExport(data)
    expect(c.table[1]).toEqual(['Silk Kurta', 'Viska', 'Kurtas', '', 'M', 'Red', 'K-M-R', '', '1999', '1,299.00', '700', '', '', ''])
    expect(c.table[2][0]).toBe('Silk Kurta')
    expect(c.table[2][4]).toBe('L')
    expect(c.table[2][8]).toBe('1299') // compare-at is lower, so MRP = price
  })
  it('skips picture rows and drafts, keeps no-SKU variants so they are reported', () => {
    const c = convertShopifyExport(data)
    expect(c.stats.imageRows).toBe(1)
    expect(c.stats.inactiveSkipped).toBe(1)
    expect(c.stats.variants).toBe(3)
    expect(c.table[3][0]).toBe('Scarf')
    expect(c.table[3][3]).toBe('')
    expect(c.table[3][6]).toBe('')
    expect(c.table[3][2]).toBe('Scarves') // category falls back to the last part of Product Category
    expect(convertShopifyExport(data, { includeInactive: true }).stats.variants).toBe(4)
  })
  it('keeps row numbers from the Shopify file', () => {
    const c = convertShopifyExport(data)
    expect(c.sources).toEqual([2, 3, 5])
    expect(relabel('Row 4: SKU is empty; same as row 2', c.sources)).toBe('Row 5: SKU is empty; same as row 2')
  })
  it('removes the apostrophe Shopify puts before number-only SKUs', () => {
    const d = [H, row({ Handle: 'a', Title: 'A', 'Option1 Name': 'Title', 'Option1 Value': 'Default Title', 'Variant SKU': "'909250000505", 'Variant Price': '100', Status: 'active' })]
    expect(convertShopifyExport(d).table[1][6]).toBe('909250000505')
  })
  it('warns when there is no stock column', () => {
    expect(convertShopifyExport(data).notes.some((n) => n.includes('stock 0'))).toBe(true)
  })
})
