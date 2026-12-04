import { useCallback, useEffect, useMemo, useState } from 'react'
import { supabase } from '../lib/supabase'
import { useAuth } from '../lib/auth'
import { formatINR } from '../lib/money'
import type { Variant } from '../lib/types'
import NewProductModal from '../components/NewProductModal'
import EditVariantModal from '../components/EditVariantModal'
import AdjustStockModal from '../components/AdjustStockModal'
import ImportCsvModal from '../components/ImportCsvModal'
import LabelPrint from '../components/LabelPrint'

type ModalState =
  | null
  | { type: 'new' }
  | { type: 'import' }
  | { type: 'labels' }
  | { type: 'edit'; v: Variant }
  | { type: 'stock'; v: Variant }

async function fetchPaged<T>(
  page: (from: number, to: number) => PromiseLike<{ data: unknown[] | null; error: { message: string } | null }>
): Promise<T[]> {
  const out: T[] = []
  for (let from = 0; ; from += 1000) {
    const { data, error } = await page(from, from + 999)
    if (error) throw new Error(error.message)
    out.push(...((data ?? []) as T[]))
    if (!data || data.length < 1000) break
  }
  return out
}

export default function Products() {
  const { role } = useAuth()
  const isOwner = role === 'owner'
  const [rows, setRows] = useState<Variant[]>([])
  const [costs, setCosts] = useState<Record<string, number>>({})
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [search, setSearch] = useState('')
  const [lowOnly, setLowOnly] = useState(false)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [modal, setModal] = useState<ModalState>(null)

  const load = useCallback(async () => {
    setError('')
    try {
      const variants = await fetchPaged<Variant>((a, b) =>
        supabase
          .from('variants')
          .select('*, products(id, name, brand, category, hsn_code, gst_rate)')
          .eq('active', true)
          .order('created_at', { ascending: false })
          .order('id')
          .range(a, b)
      )
      setRows(variants)
      if (isOwner) {
        const c = await fetchPaged<{ variant_id: string; purchase_cost_paise: number }>((a, b) =>
          supabase.from('variant_costs').select('variant_id, purchase_cost_paise').order('variant_id').range(a, b)
        )
        const map: Record<string, number> = {}
        c.forEach((x) => (map[x.variant_id] = x.purchase_cost_paise))
        setCosts(map)
      }
    } catch (e) {
      setError((e as Error).message)
    }
    setLoading(false)
  }, [isOwner])

  useEffect(() => { load() }, [load])

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    return rows.filter((v) => {
      if (lowOnly && v.stock > v.low_stock_level) return false
      if (!q) return true
      return [v.products.name, v.products.brand, v.products.category, v.sku, v.barcode, v.size, v.colour]
        .some((x) => (x ?? '').toLowerCase().includes(q))
    })
  }, [rows, search, lowOnly])

  const shown = filtered.slice(0, 300)
  const lowCount = rows.filter((v) => v.stock <= v.low_stock_level).length
  const selectedVariants = rows.filter((v) => selected.has(v.id))

  const toggle = (id: string) => {
    const s = new Set(selected)
    s.has(id) ? s.delete(id) : s.add(id)
    setSelected(s)
  }
  const allShownSelected = shown.length > 0 && shown.every((v) => selected.has(v.id))
  const toggleAll = () => {
    const s = new Set(selected)
    if (allShownSelected) shown.forEach((v) => s.delete(v.id))
    else shown.forEach((v) => s.add(v.id))
    setSelected(s)
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-2xl font-semibold">Products and stock</h1>
        <div className="flex flex-wrap gap-2">
          {isOwner && (
            <>
              <button onClick={() => setModal({ type: 'new' })} className="rounded bg-gray-900 px-3 py-2 text-white">Add product</button>
              <button onClick={() => setModal({ type: 'import' })} className="rounded border px-3 py-2">Import Excel / CSV</button>
            </>
          )}
          <button
            onClick={() => setModal({ type: 'labels' })}
            disabled={selected.size === 0}
            className="rounded border px-3 py-2 disabled:opacity-40"
          >
            Print labels ({selected.size})
          </button>
        </div>
      </div>

      {lowCount > 0 && (
        <button
          onClick={() => setLowOnly(!lowOnly)}
          className="w-full rounded border border-amber-300 bg-amber-50 px-3 py-2 text-left text-sm text-amber-900"
        >
          {lowCount} item(s) are low on stock or out of stock. {lowOnly ? 'Click to show all.' : 'Click to show only these.'}
        </button>
      )}

      <input
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        placeholder="Search name, brand, size, colour, SKU or barcode"
        className="w-full rounded border px-3 py-2"
      />

      {error && <p className="text-sm text-red-600">{error}</p>}
      {loading ? (
        <p className="text-gray-500">Loading...</p>
      ) : (
        <div className="overflow-x-auto rounded border bg-white">
          <table className="w-full text-left text-sm">
            <thead className="bg-gray-50 text-gray-600">
              <tr>
                <th className="p-2"><input type="checkbox" checked={allShownSelected} onChange={toggleAll} /></th>
                <th className="p-2">Product</th>
                <th className="p-2">Size</th>
                <th className="p-2">Colour</th>
                <th className="p-2">Barcode</th>
                <th className="p-2 text-right">MRP</th>
                <th className="p-2 text-right">Price</th>
                {isOwner && <th className="p-2 text-right">Cost</th>}
                <th className="p-2 text-right">Stock</th>
                {isOwner && <th className="p-2"></th>}
              </tr>
            </thead>
            <tbody>
              {shown.map((v) => {
                const low = v.stock <= v.low_stock_level
                return (
                  <tr key={v.id} className="border-t">
                    <td className="p-2"><input type="checkbox" checked={selected.has(v.id)} onChange={() => toggle(v.id)} /></td>
                    <td className="p-2">
                      <div className="font-medium">{v.products.name}</div>
                      <div className="text-xs text-gray-500">{[v.products.brand, v.products.category].filter(Boolean).join(' · ')}</div>
                    </td>
                    <td className="p-2">{v.size}</td>
                    <td className="p-2">{v.colour}</td>
                    <td className="p-2 whitespace-nowrap">{v.barcode}</td>
                    <td className="p-2 text-right whitespace-nowrap">{formatINR(v.mrp_paise)}</td>
                    <td className="p-2 text-right whitespace-nowrap">{formatINR(v.selling_price_paise)}</td>
                    {isOwner && <td className="p-2 text-right whitespace-nowrap">{formatINR(costs[v.id] ?? 0)}</td>}
                    <td className="p-2 text-right">
                      <span className={`rounded px-2 py-0.5 ${low ? 'bg-red-100 text-red-700' : ''}`}>{v.stock}</span>
                      {v.reserved > 0 && <div className="text-xs text-amber-700">{v.reserved} reserved</div>}
                    </td>
                    {isOwner && (
                      <td className="p-2 whitespace-nowrap">
                        <button onClick={() => setModal({ type: 'edit', v })} className="mr-1 rounded border px-2 py-1">Edit</button>
                        <button onClick={() => setModal({ type: 'stock', v })} className="rounded border px-2 py-1">Stock</button>
                      </td>
                    )}
                  </tr>
                )
              })}
              {shown.length === 0 && (
                <tr><td colSpan={10} className="p-4 text-gray-500">No items found.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      )}
      {filtered.length > shown.length && (
        <p className="text-sm text-gray-500">Showing the first {shown.length} of {filtered.length}. Use search to narrow down.</p>
      )}

      {modal?.type === 'new' && <NewProductModal onClose={() => setModal(null)} onDone={load} />}
      {modal?.type === 'import' && <ImportCsvModal onClose={() => setModal(null)} onDone={load} />}
      {modal?.type === 'edit' && (
        <EditVariantModal v={modal.v} cost={costs[modal.v.id] ?? 0} onClose={() => setModal(null)} onDone={load} />
      )}
      {modal?.type === 'stock' && <AdjustStockModal v={modal.v} onClose={() => setModal(null)} onDone={load} />}
      {modal?.type === 'labels' && <LabelPrint variants={selectedVariants} onClose={() => setModal(null)} />}
    </div>
  )
}
