import { useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import Modal from './Modal'
import BarcodeSvg from './BarcodeSvg'
import { Field, inputCls } from './Field'
import { formatINR } from '../lib/money'
import type { Variant } from '../lib/types'

type Mode = 'roll' | 'a4'

function Label({ v, mode, last }: { v: Variant; mode: Mode; last: boolean }) {
  return (
    <div
      style={{
        width: '50mm', height: '25mm', boxSizing: 'border-box', padding: '1.5mm', overflow: 'hidden',
        fontFamily: 'Arial, sans-serif', fontSize: '9px', lineHeight: 1.2, color: '#000', background: '#fff',
        breakAfter: mode === 'roll' && !last ? 'page' : 'auto',
        border: mode === 'a4' ? '0.2mm dashed #999' : 'none',
      }}
    >
      <div style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', fontWeight: 600 }}>
        {v.products.name}
      </div>
      <div style={{ display: 'flex', justifyContent: 'space-between' }}>
        <span>{[v.size, v.colour].filter(Boolean).join(' / ')}</span>
        <b>MRP {formatINR(v.mrp_paise)}</b>
      </div>
      <BarcodeSvg value={v.barcode} />
    </div>
  )
}

export default function LabelPrint({ variants, onClose }: { variants: Variant[]; onClose: () => void }) {
  const [copies, setCopies] = useState('1')
  const [mode, setMode] = useState<Mode>('roll')
  const n = Math.max(1, parseInt(copies) || 1)

  const list = useMemo(
    () => variants.flatMap((v) => Array.from({ length: n }, () => v)),
    [variants, n]
  )

  const pageRule =
    mode === 'roll'
      ? '@media print { @page { size: 50mm 25mm; margin: 0; } }'
      : '@media print { @page { size: A4; margin: 8mm; } }'

  return (
    <>
      <Modal title="Print barcode labels" onClose={onClose}>
        <div className="space-y-4">
          <div className="grid gap-3 md:grid-cols-2">
            <Field label="Copies of each label">
              <input className={inputCls} type="number" min={1} value={copies} onChange={(e) => setCopies(e.target.value)} />
            </Field>
            <Field label="Paper">
              <select className={inputCls} value={mode} onChange={(e) => setMode(e.target.value as Mode)}>
                <option value="roll">Label roll, 50 x 25 mm (thermal label printer)</option>
                <option value="a4">A4 sheet (normal printer)</option>
              </select>
            </Field>
          </div>
          <p className="text-sm text-gray-600">
            {variants.length} item(s), {list.length} label(s) in total. Preview of the first one:
          </p>
          {variants[0] && (
            <div className="inline-block border">
              <Label v={variants[0]} mode="a4" last />
            </div>
          )}
          <div>
            <button
              onClick={() => window.print()}
              className="rounded bg-gray-900 px-4 py-2 text-white"
            >
              Print
            </button>
            <p className="mt-2 text-xs text-gray-500">
              In the print window set Margins to None and Scale to 100% for the roll printer.
            </p>
          </div>
        </div>
      </Modal>
      {createPortal(
        <div id="label-sheet">
          <style>{pageRule}</style>
          <div style={mode === 'a4' ? { display: 'flex', flexWrap: 'wrap', gap: '2mm' } : {}}>
            {list.map((v, i) => (
              <Label key={`${v.id}-${i}`} v={v} mode={mode} last={i === list.length - 1} />
            ))}
          </div>
        </div>,
        document.body
      )}
    </>
  )
}
