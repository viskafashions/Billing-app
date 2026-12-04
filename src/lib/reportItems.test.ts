import { describe, it, expect } from 'vitest'
import { groupItems, bestSellers, slowSellers, type ItemRow } from './reportItems'

const row = (o: Partial<ItemRow>): ItemRow => ({
  variant_id: 'v', product: 'Kurta', size: 'M', colour: 'Red', sku: 'K-M-R', category: 'Kurtas', stock: 0, qty: 0,
  revenue_paise: 0, taxable_paise: 0, cost_paise: 0, profit_paise: 0, last_sold: null, ...o,
})
const rows = [
  row({ variant_id: '1', size: 'M', colour: 'Red', stock: 5, qty: 10, revenue_paise: 1000, profit_paise: 400, last_sold: '2026-04-10' }),
  row({ variant_id: '2', size: 'm', colour: 'Blue', stock: 3, qty: 4, revenue_paise: 800, profit_paise: 100, last_sold: '2026-04-20' }),
  row({ variant_id: '3', size: 'L', colour: 'Red', stock: 7, qty: 0 }),
  row({ variant_id: '4', size: 'XL', colour: 'Red', stock: 2, qty: 0, last_sold: null }),
  row({ variant_id: '5', size: 'S', colour: 'Red', stock: 0, qty: 0 }),
]

describe('groupItems', () => {
  it('groups sizes ignoring upper/lower case', () => {
    const g = groupItems(rows, 'size')
    const m = g.find((x) => x.key === 'm')!
    expect(m.qty).toBe(14)
    expect(m.stock).toBe(8)
    expect(m.profit_paise).toBe(500)
    expect(m.last_sold).toBe('2026-04-20')
  })
  it('groups colours', () => {
    const red = groupItems(rows, 'colour').find((x) => x.key === 'red')!
    expect(red.qty).toBe(10)
    expect(red.stock).toBe(14)
  })
  it('keeps each variant separate', () => {
    expect(groupItems(rows, 'variant').length).toBe(5)
  })
  it('names blank sizes', () => {
    expect(groupItems([row({ size: '' })], 'size')[0].label).toBe('(no size)')
  })
})

describe('best and slow', () => {
  it('best: only sold things, most first', () => {
    const b = bestSellers(groupItems(rows, 'variant'))
    expect(b.map((x) => x.key)).toEqual(['1', '2'])
  })
  it('slow: only things in stock, never sold first, bigger stock first', () => {
    const s = slowSellers(groupItems(rows, 'variant'))
    expect(s.map((x) => x.key)).toEqual(['3', '4', '2', '1'])
  })
  it('slow: out of stock never listed', () => {
    expect(slowSellers(groupItems(rows, 'variant')).some((x) => x.key === '5')).toBe(false)
  })
})
