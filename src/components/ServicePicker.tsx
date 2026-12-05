import { useMemo, useRef, useState } from 'react'
import { formatINR } from '../lib/money'
import type { Variant } from '../lib/types'

export const OTHER_SKU = 'SRV-OTHER' // "Other service": name and price typed on the bill
export const ITEM_OTHER_SKU = 'ITEM-OTHER' // "Other item": goods without a SKU, e.g. fabric
export const isCustomSku = (sku: string) => sku === OTHER_SKU || sku === ITEM_OTHER_SKU

// A search box just for services. Type to narrow the list; "Other" is always the last choice and takes what you typed.
export default function ServicePicker({ services, onPick }: { services: Variant[]; onPick: (v: Variant, description: string) => void }) {
  const [text, setText] = useState('')
  const [open, setOpen] = useState(false)
  const [hi, setHi] = useState(0)
  const ref = useRef<HTMLInputElement>(null)

  const other = services.find((v) => v.sku === OTHER_SKU)
  const normal = services.filter((v) => !isCustomSku(v.sku))
  const t = text.trim().toLowerCase()
  const shown = useMemo(() => {
    const words = t.split(/\s+/).filter(Boolean)
    return normal.filter((v) => words.every((w) => v.products.name.toLowerCase().includes(w)))
  }, [normal, t])
  // choices = matching services, then Other
  const choices: { v: Variant; label: string; price: string; custom: boolean }[] = [
    ...shown.map((v) => ({ v, label: v.products.name, price: formatINR(v.selling_price_paise), custom: false })),
    ...(other ? [{ v: other, label: text.trim() ? `Other: "${text.trim()}"` : 'Other (type your own service)', price: 'price typed on the bill', custom: true }] : []),
  ]

  const pick = (i: number) => {
    const c = choices[i]
    if (!c) return
    onPick(c.v, c.custom ? text.trim() : '')
    setText(''); setOpen(false); setHi(0)
    ref.current?.blur()
  }

  return (
    <div className="relative">
      <input
        ref={ref}
        value={text}
        onChange={(e) => { setText(e.target.value); setOpen(true); setHi(0) }}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') { e.preventDefault(); setOpen(true); setHi((h) => Math.min(h + 1, choices.length - 1)) }
          else if (e.key === 'ArrowUp') { e.preventDefault(); setHi((h) => Math.max(h - 1, 0)) }
          else if (e.key === 'Enter') { e.preventDefault(); pick(Math.min(hi, choices.length - 1)) }
          else if (e.key === 'Escape') setOpen(false)
        }}
        placeholder="Search services (blouse, lehenga, alteration...) or type your own"
        className="w-full rounded border-2 border-gray-300 px-3 py-2"
        autoComplete="off"
      />
      {open && choices.length > 0 && (
        <div className="absolute z-20 mt-1 max-h-72 w-full overflow-auto rounded border bg-white shadow">
          {choices.map((c, i) => (
            <button
              key={c.v.id + (c.custom ? '-other' : '')}
              onMouseDown={(e) => { e.preventDefault(); pick(i) }}
              onMouseEnter={() => setHi(i)}
              className={`flex w-full items-center justify-between gap-2 border-b px-3 py-2 text-left ${i === hi ? 'bg-gray-100' : ''} ${c.custom ? 'italic' : ''}`}
            >
              <span>{c.label}</span>
              <span className="whitespace-nowrap text-sm text-gray-600">{c.price}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
