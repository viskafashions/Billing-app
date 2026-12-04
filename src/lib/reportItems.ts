// Best and slow sellers. Pure functions, so they can be tested without a database.

export type ItemRow = {
  variant_id: string; product: string; size: string; colour: string; sku: string; category: string
  stock: number; qty: number; revenue_paise: number; taxable_paise: number; cost_paise: number
  profit_paise: number; last_sold: string | null
}
export type GroupBy = 'variant' | 'size' | 'colour' | 'product' | 'category'
export type GroupRow = {
  key: string; label: string; stock: number; qty: number; revenue_paise: number; taxable_paise: number
  cost_paise: number; profit_paise: number; last_sold: string | null
}

const keyOf = (r: ItemRow, by: GroupBy): { key: string; label: string } => {
  switch (by) {
    case 'variant': return { key: r.variant_id, label: [r.product, r.size, r.colour].filter(Boolean).join(' / ') + (r.sku ? ` (${r.sku})` : '') }
    case 'size': return { key: r.size.toLowerCase(), label: r.size || '(no size)' }
    case 'colour': return { key: r.colour.toLowerCase(), label: r.colour || '(no colour)' }
    case 'product': return { key: r.product.toLowerCase(), label: r.product }
    case 'category': return { key: r.category.toLowerCase(), label: r.category || '(no category)' }
  }
}

export function groupItems(rows: ItemRow[], by: GroupBy): GroupRow[] {
  const map = new Map<string, GroupRow>()
  for (const r of rows) {
    const { key, label } = keyOf(r, by)
    const g = map.get(key) ?? { key, label, stock: 0, qty: 0, revenue_paise: 0, taxable_paise: 0, cost_paise: 0, profit_paise: 0, last_sold: null }
    g.stock += r.stock
    g.qty += r.qty
    g.revenue_paise += r.revenue_paise
    g.taxable_paise += r.taxable_paise
    g.cost_paise += r.cost_paise
    g.profit_paise += r.profit_paise
    if (r.last_sold && (!g.last_sold || r.last_sold > g.last_sold)) g.last_sold = r.last_sold
    map.set(key, g)
  }
  return [...map.values()]
}

/** Most pieces sold first (ties: more money first, then name). Only things that sold. */
export function bestSellers(rows: GroupRow[], limit = 50): GroupRow[] {
  return rows
    .filter((r) => r.qty > 0)
    .sort((a, b) => b.qty - a.qty || b.revenue_paise - a.revenue_paise || a.label.localeCompare(b.label))
    .slice(0, limit)
}

/** Things still in stock that sold least. Never sold comes first, then oldest last sale. */
export function slowSellers(rows: GroupRow[], limit = 50): GroupRow[] {
  return rows
    .filter((r) => r.stock > 0)
    .sort((a, b) => {
      if (a.qty !== b.qty) return a.qty - b.qty
      const la = a.last_sold ?? '', lb = b.last_sold ?? ''
      if (la !== lb) return la < lb ? -1 : 1
      return b.stock - a.stock || a.label.localeCompare(b.label)
    })
    .slice(0, limit)
}
