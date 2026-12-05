import { describe, it, expect } from 'vitest'
import { mapHeader, validateRows, parseCsv, cellText } from './importRows'

const RATES = [0, 5, 18, 40]
const run = (rows: string[][], header = ['Product Name', 'Brand', 'Size', 'Colour', 'MRP', 'Selling Price', 'Cost', 'Stock', 'GST %']) => {
  const { index } = mapHeader(header)
  return validateRows(rows, index, RATES)
}

describe('mapHeader', () => {
  it('understands friendly names', () => {
    const { index, unknown } = mapHeader(['Product Name', 'Selling Price', 'MRP', 'Qty', 'Color', 'Whatever'])
    expect(index.name).toBe(0)
    expect(index.price).toBe(1)
    expect(index.mrp).toBe(2)
    expect(index.stock).toBe(3)
    expect(index.colour).toBe(4)
    expect(unknown).toEqual(['Whatever'])
  })
})

describe('validateRows', () => {
  it('accepts a good row', () => {
    const r = run([['Cotton Shirt', 'Raymond', 'M', 'Blue', '1,499', '1299', '800', '10', '5%']])
    expect(r.errors).toEqual([])
    expect(r.ok[0]).toMatchObject({ name: 'Cotton Shirt', mrp: 1499, price: 1299, cost: 800, stock: 10, gst: 5, line: 2 })
  })
  it('blank GST and "auto" both mean automatic', () => {
    expect(run([['A', '', 'M', '', '100', '90', '', '', '']]).ok[0].gst).toBe(null)
    expect(run([['A', '', 'M', '', '100', '90', '', '', 'Auto']]).ok[0].gst).toBe(null)
  })
  it('rejects price above MRP and missing name', () => {
    const r = run([['', '', 'M', '', '100', '120', '', '', ''], ['B', '', 'M', '', '100', '120', '', '', '']])
    expect(r.ok).toHaveLength(0)
    expect(r.errors).toHaveLength(2)
    expect(r.errors[0]).toContain('Row 2')
    expect(r.errors[0]).toContain('name is empty')
    expect(r.errors[1]).toContain('price is higher than MRP')
  })
  it('rejects GST outside the allowed list', () => {
    expect(run([['A', '', 'M', '', '100', '90', '', '', '12']]).errors[0]).toContain('not in your allowed list')
  })
  it('rejects fractional stock', () => {
    expect(run([['A', '', 'M', '', '100', '90', '', '2.5', '']]).errors[0]).toContain('stock')
  })
  it('catches the same product, size and colour twice', () => {
    const r = run([['A', 'X', 'M', 'Red', '100', '90', '', '', ''], ['a', 'x', 'm', 'red', '100', '90', '', '', '']])
    expect(r.ok).toHaveLength(1)
    expect(r.errors[0]).toContain('row 2')
  })
  it('catches different GST for the same product', () => {
    const r = run([['A', 'X', 'M', '', '100', '90', '', '', '5'], ['A', 'X', 'L', '', '100', '90', '', '', '18']])
    expect(r.errors[0]).toContain('GST differs')
  })
  it('catches repeated barcodes', () => {
    const header = ['name', 'size', 'mrp', 'price', 'barcode']
    const r = run([['A', 'M', '100', '90', '123'], ['B', 'M', '100', '90', '123']], header)
    expect(r.errors[0]).toContain('barcode already used in row 2')
  })
})

describe('parseCsv', () => {
  it('handles quotes, commas inside quotes and CRLF', () => {
    expect(parseCsv('a,b\r\n"x, y",2\r\n')).toEqual([['a', 'b'], ['x, y', '2']])
  })
  it('drops the Excel BOM and empty lines', () => {
    expect(parseCsv('﻿a,b\n\n1,2')).toEqual([['a', 'b'], ['1', '2']])
  })
})

describe('SKU required', () => {
  const header = ['name', 'size', 'mrp', 'price', 'sku', 'barcode']
  const go = (rows: string[][]) => validateRows(rows, mapHeader(header).index, RATES, { requireSku: true })
  it('rejects an empty SKU', () => {
    expect(go([['A', 'M', '100', '90', '', '']]).errors[0]).toContain('SKU is empty')
  })
  it('uses the SKU as the barcode when the barcode is empty', () => {
    const r = go([['A', 'M', '100', '90', 'SH-001', '']])
    expect(r.errors).toEqual([])
    expect(r.ok[0]).toMatchObject({ sku: 'SH-001', barcode: 'SH-001' })
  })
  it('keeps a barcode when one is given', () => {
    expect(go([['A', 'M', '100', '90', 'SH-001', '8901234567890']]).ok[0]).toMatchObject({ barcode: '8901234567890' })
  })
  it('catches a repeated SKU, even with different case', () => {
    const r = go([['A', 'M', '100', '90', 'sh-001', ''], ['B', 'M', '100', '90', 'SH-001', '']])
    expect(r.ok).toHaveLength(1)
    expect(r.errors[0]).toContain('SKU already used in row 2')
  })
})

describe('cellText', () => {
  it('turns numbers and blanks into text', () => {
    expect(cellText(6205)).toBe('6205')
    expect(cellText(null)).toBe('')
    expect(cellText(' hi ')).toBe('hi')
  })
})
