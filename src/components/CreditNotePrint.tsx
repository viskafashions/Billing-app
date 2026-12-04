import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import Modal from './Modal'
import { Field, inputCls } from './Field'
import { supabase } from '../lib/supabase'
import { formatINR } from '../lib/money'
import { STATE_NAME } from '../lib/states'

type Seller = { name?: string; address?: string; phone?: string; gstin?: string; state_code?: string }
type CN = {
  id: string; cn_no: string; note_date: string; sale_id: string; reason: string; refund_mode: string
  customer_name: string | null; customer_phone: string | null; total_paise: number
  taxable_total_paise: number; cgst_total_paise: number; sgst_total_paise: number; igst_total_paise: number
  is_igst: boolean; gst_scheme: string; place_of_supply: string | null; seller: Seller | null
  applied_paise: number; refunded_paise: number
}
type CItem = {
  id: string; product_name: string; size: string; colour: string; hsn_code: string | null; qty: number
  gst_rate: number; line_total_paise: number; taxable_paise: number; gst_paise: number
}
type Mode = 'thermal' | 'a4'

const rs = (p: number) => formatINR(p).replace('₹', 'Rs ')
const when = (iso: string) => new Date(iso).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' })
const refundText: Record<string, string> = {
  cash: 'Refunded in cash', upi: 'Refunded by UPI', card: 'Refunded to card',
  adjust_dues: 'Adjusted against dues', store_credit: 'Held as store credit',
}

function Doc({ cn, items, invoiceNo, invoiceDate, mode }: { cn: CN; items: CItem[]; invoiceNo: string; invoiceDate: string; mode: Mode }) {
  const regular = cn.gst_scheme === 'regular'
  const thermal = mode === 'thermal'
  const cell = { border: '1px solid #444', padding: '2px 4px' } as const
  const num = { ...cell, textAlign: 'right' as const, whiteSpace: 'nowrap' as const }
  const fmt = thermal ? rs : formatINR
  const balance = cn.total_paise - cn.applied_paise - cn.refunded_paise
  return (
    <div
      style={{
        width: thermal ? '80mm' : '190mm', boxSizing: 'border-box', padding: thermal ? '3mm' : 0,
        fontFamily: thermal ? 'monospace' : 'Arial, sans-serif', fontSize: thermal ? '11px' : '12px',
        lineHeight: 1.35, color: '#000', background: '#fff',
      }}
    >
      <div style={{ textAlign: 'center' }}>
        <div style={{ fontWeight: 700, fontSize: thermal ? '14px' : '15px' }}>{cn.seller?.name}</div>
        {cn.seller?.address && <div>{cn.seller.address}</div>}
        {cn.seller?.phone && <div>Phone: {cn.seller.phone}</div>}
        {regular && cn.seller?.gstin && <div>GSTIN: {cn.seller.gstin}</div>}
        <div style={{ fontWeight: 700, fontSize: thermal ? '12px' : '16px', marginTop: '4px' }}>CREDIT NOTE</div>
      </div>
      <div style={{ marginTop: '6px' }}>
        <div>Credit note no: <b>{cn.cn_no}</b></div>
        <div>Date: {when(cn.note_date)}</div>
        <div>Against invoice: <b>{invoiceNo}</b> ({when(invoiceDate)})</div>
        {(cn.customer_name || cn.customer_phone) && <div>Customer: {cn.customer_name} {cn.customer_phone}</div>}
        {cn.place_of_supply && regular && <div>Place of supply: {STATE_NAME[cn.place_of_supply] ?? cn.place_of_supply}</div>}
        <div>Reason: {cn.reason}</div>
      </div>

      <table style={{ width: '100%', borderCollapse: 'collapse', marginTop: '8px' }}>
        <thead>
          <tr style={{ background: '#eee' }}>
            <th style={{ ...cell, textAlign: 'left' }}>Item</th>
            {!thermal && regular && <th style={cell}>HSN</th>}
            <th style={cell}>Qty</th>
            {!thermal && regular && <><th style={cell}>Taxable</th><th style={cell}>GST %</th><th style={cell}>GST</th></>}
            <th style={cell}>Amount</th>
          </tr>
        </thead>
        <tbody>
          {items.map((i) => (
            <tr key={i.id}>
              <td style={cell}>{i.product_name} {[i.size, i.colour].filter(Boolean).join(' / ')}</td>
              {!thermal && regular && <td style={cell}>{i.hsn_code}</td>}
              <td style={num}>{i.qty}</td>
              {!thermal && regular && <><td style={num}>{formatINR(i.taxable_paise)}</td><td style={num}>{i.gst_rate}%</td><td style={num}>{formatINR(i.gst_paise)}</td></>}
              <td style={num}>{fmt(i.line_total_paise)}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <div style={{ marginTop: '8px', textAlign: 'right' }}>
        {regular && <div>Taxable value: {fmt(cn.taxable_total_paise)}</div>}
        {regular && (cn.is_igst
          ? <div>IGST: {fmt(cn.igst_total_paise)}</div>
          : <><div>CGST: {fmt(cn.cgst_total_paise)}</div><div>SGST: {fmt(cn.sgst_total_paise)}</div></>)}
        <div style={{ fontWeight: 700, fontSize: '14px', borderTop: '1px solid #000', marginTop: '3px', paddingTop: '3px' }}>
          Credit note total: {fmt(cn.total_paise)}
        </div>
      </div>
      <div style={{ marginTop: '6px' }}>
        <div>{refundText[cn.refund_mode] ?? cn.refund_mode}</div>
        {cn.refund_mode === 'store_credit' && <div>Balance available: {fmt(Math.max(balance, 0))}. Quote {cn.cn_no} when you buy.</div>}
      </div>
    </div>
  )
}

export default function CreditNotePrint({ cnId, onClose }: { cnId: string; onClose: () => void }) {
  const [mode, setMode] = useState<Mode>('thermal')
  const [cn, setCn] = useState<CN | null>(null)
  const [items, setItems] = useState<CItem[]>([])
  const [inv, setInv] = useState<{ invoice_no: string; sale_date: string } | null>(null)
  const [error, setError] = useState('')

  useEffect(() => {
    ;(async () => {
      const c = await supabase.from('credit_notes').select('*').eq('id', cnId).single()
      if (c.error) return setError(c.error.message)
      const [i, s] = await Promise.all([
        supabase.from('credit_note_items').select('*').eq('credit_note_id', cnId),
        supabase.from('sales').select('invoice_no, sale_date').eq('id', (c.data as CN).sale_id).single(),
      ])
      if (i.error || s.error) return setError((i.error ?? s.error)!.message)
      setCn(c.data as CN)
      setItems((i.data ?? []) as CItem[])
      setInv(s.data as { invoice_no: string; sale_date: string })
    })()
  }, [cnId])

  const pageRule =
    mode === 'thermal' ? '@media print { @page { size: 80mm auto; margin: 0; } }' : '@media print { @page { size: A4; margin: 10mm; } }'
  const ready = cn && inv

  return (
    <>
      <Modal title="Print credit note" onClose={onClose} wide>
        {error && <p className="text-sm text-red-600">{error}</p>}
        {!ready && !error && <p className="text-gray-500">Loading...</p>}
        {ready && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-end gap-3">
              <Field label="Paper">
                <select className={inputCls} value={mode} onChange={(e) => setMode(e.target.value as Mode)}>
                  <option value="thermal">Thermal receipt, 80 mm</option>
                  <option value="a4">A4</option>
                </select>
              </Field>
              <button onClick={() => window.print()} className="rounded bg-gray-900 px-4 py-2 text-white">Print</button>
            </div>
            <div className="overflow-x-auto rounded border bg-gray-100 p-3">
              <div className="inline-block bg-white p-1 shadow">
                <Doc cn={cn} items={items} invoiceNo={inv.invoice_no} invoiceDate={inv.sale_date} mode={mode} />
              </div>
            </div>
          </div>
        )}
      </Modal>
      {ready && createPortal(
        <div id="invoice-sheet">
          <style>{pageRule}</style>
          <Doc cn={cn} items={items} invoiceNo={inv.invoice_no} invoiceDate={inv.sale_date} mode={mode} />
        </div>,
        document.body
      )}
    </>
  )
}
