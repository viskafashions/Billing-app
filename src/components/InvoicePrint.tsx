import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import Modal from './Modal'
import UpiQr from './UpiQr'
import { Field, inputCls } from './Field'
import { supabase } from '../lib/supabase'
import { useSettings } from '../lib/settings'
import { formatINR } from '../lib/money'
import { splitTax, taxSummary, type TaxLine } from '../lib/gst'
import { STATE_NAME } from '../lib/states'
import { upiLink, whatsappLink } from '../lib/share'
import BarcodeSvg from './BarcodeSvg'

type Seller = { name?: string; address?: string; phone?: string; gstin?: string; state_code?: string }
type Sale = {
  id: string; invoice_no: string; sale_date: string; status: string
  customer_name: string | null; customer_phone: string | null
  place_of_supply: string | null; is_igst: boolean; gst_scheme: string; seller: Seller | null
  subtotal_paise: number; item_discount_paise: number; bill_discount_paise: number; total_paise: number
  taxable_total_paise: number; cgst_total_paise: number; sgst_total_paise: number; igst_total_paise: number
  shipping_paise: number; shipping_gst_rate: number; shipping_taxable_paise: number; shipping_gst_paise: number
}
type Item = {
  id: string; product_name: string; size: string; colour: string; hsn_code: string | null; qty: number
  unit_price_paise: number; line_discount_paise: number; bill_discount_share_paise: number; line_total_paise: number
  gst_rate: number; taxable_paise: number; gst_paise: number; cgst_paise: number; sgst_paise: number; igst_paise: number
}
type Pay = { mode: string; amount_paise: number }
type Doc = { sale: Sale; items: Item[]; pays: Pay[]; footer: string; upiId: string }
type Mode = 'thermal' | 'a4'

const rs = (p: number) => formatINR(p).replace('₹', 'Rs ') // thermal printers often lack the rupee glyph
const when = (iso: string) =>
  new Date(iso).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' })
const variantText = (i: { size: string; colour: string }) => [i.size, i.colour].filter(Boolean).join(' / ')
const creditDue = (pays: Pay[]) => pays.filter((p) => p.mode === 'credit').reduce((s, p) => s + p.amount_paise, 0)

// Bill lines plus the shipping charge, for the tax summary (shipping is service code 9965)
function withShipping(sale: Sale, items: Item[]): TaxLine[] {
  const lines: TaxLine[] = items.map((i) => i)
  if (sale.shipping_paise > 0) {
    const t = splitTax(sale.shipping_gst_paise, sale.is_igst)
    lines.push({
      hsn_code: '9965', gst_rate: sale.shipping_gst_rate, taxable_paise: sale.shipping_taxable_paise,
      gst_paise: sale.shipping_gst_paise, cgst_paise: t.cgst, sgst_paise: t.sgst, igst_paise: t.igst,
    })
  }
  return lines
}

function Qr({ d, size }: { d: Doc; size: number }) {
  const due = creditDue(d.pays)
  if (!d.upiId || due <= 0 || d.sale.status !== 'completed') return null
  const link = upiLink({ upiId: d.upiId, name: d.sale.seller?.name ?? 'Shop', amountPaise: due, note: d.sale.invoice_no })
  return (
    <div style={{ textAlign: 'center', marginTop: '6px' }}>
      <div>Scan to pay balance {rs(due)}</div>
      <UpiQr link={link} size={size} />
    </div>
  )
}

function ThermalDoc({ d }: { d: Doc }) {
  const { sale, items, pays } = d
  const regular = sale.gst_scheme === 'regular'
  const sum = taxSummary(withShipping(sale, items).map((l) => ({ ...l, hsn_code: '' })))
  const hr = <div style={{ borderTop: '1px dashed #000', margin: '4px 0' }} />
  const row = (a: string, b: string, bold = false) => (
    <div style={{ display: 'flex', justifyContent: 'space-between', gap: '6px', fontWeight: bold ? 700 : 400 }}>
      <span>{a}</span><span>{b}</span>
    </div>
  )
  return (
    <div style={{ width: '80mm', boxSizing: 'border-box', padding: '3mm', fontFamily: 'monospace', fontSize: '11px', lineHeight: 1.3, color: '#000', background: '#fff' }}>
      <div style={{ textAlign: 'center' }}>
        <div style={{ fontWeight: 700, fontSize: '14px' }}>{sale.seller?.name}</div>
        {sale.seller?.address && <div>{sale.seller.address}</div>}
        {sale.seller?.phone && <div>Ph: {sale.seller.phone}</div>}
        {regular && sale.seller?.gstin && <div>GSTIN: {sale.seller.gstin}</div>}
        <div style={{ fontWeight: 700, marginTop: '3px' }}>{regular ? 'TAX INVOICE' : 'BILL OF SUPPLY'}</div>
        {sale.status === 'cancelled' && <div style={{ fontWeight: 700 }}>*** CANCELLED ***</div>}
      </div>
      {hr}
      {row('Bill', sale.invoice_no)}
      {row('Date', when(sale.sale_date))}
      {(sale.customer_name || sale.customer_phone) && row('Customer', sale.customer_name || sale.customer_phone || '')}
      {hr}
      {items.map((i) => (
        <div key={i.id} style={{ marginBottom: '3px' }}>
          <div>{i.product_name} {variantText(i)}</div>
          {row(
            `${i.qty} x ${rs(i.unit_price_paise)}${i.line_discount_paise + i.bill_discount_share_paise > 0 ? ` -${rs(i.line_discount_paise + i.bill_discount_share_paise)}` : ''}`,
            rs(i.line_total_paise)
          )}
          {regular && <div style={{ fontSize: '9px' }}>HSN {i.hsn_code || '-'}  GST {i.gst_rate}%</div>}
        </div>
      ))}
      {hr}
      {sale.shipping_paise > 0 && row('Shipping', rs(sale.shipping_paise))}
      {row('TOTAL', rs(sale.total_paise), true)}
      {regular && (
        <>
          {hr}
          <div>Tax summary (price includes GST)</div>
          {sum.map((g, k) => (
            <div key={k} style={{ marginTop: '2px' }}>
              {row(`${g.rate}% taxable`, rs(g.taxable))}
              {sale.is_igst
                ? row(`  IGST ${g.rate}%`, rs(g.igst))
                : <>{row(`  CGST ${g.rate / 2}%`, rs(g.cgst))}{row(`  SGST ${g.rate / 2}%`, rs(g.sgst))}</>}
            </div>
          ))}
          {sale.place_of_supply && <div style={{ marginTop: '2px' }}>Place of supply: {STATE_NAME[sale.place_of_supply] ?? sale.place_of_supply}</div>}
        </>
      )}
      {hr}
      {pays.map((p, k) => <div key={k}>{row(`Paid: ${p.mode}`, rs(p.amount_paise))}</div>)}
      <Qr d={d} size={110} />
      {d.footer && <div style={{ textAlign: 'center', marginTop: '6px' }}>{d.footer}</div>}
    </div>
  )
}

function A4Doc({ d }: { d: Doc }) {
  const { sale, items, pays } = d
  const regular = sale.gst_scheme === 'regular'
  const sum = taxSummary(withShipping(sale, items))
  const cell = { border: '1px solid #444', padding: '2px 4px' } as const
  const num = { ...cell, textAlign: 'right' as const, whiteSpace: 'nowrap' as const }
  const disc = sale.item_discount_paise + sale.bill_discount_paise
  return (
    <div style={{ width: '190mm', boxSizing: 'border-box', fontFamily: 'Arial, sans-serif', fontSize: '12px', lineHeight: 1.35, color: '#000', background: '#fff' }}>
      <div style={{ textAlign: 'center', fontWeight: 700, fontSize: '16px' }}>{regular ? 'TAX INVOICE' : 'BILL OF SUPPLY'}</div>
      {sale.status === 'cancelled' && <div style={{ textAlign: 'center', color: '#b00', fontWeight: 700 }}>CANCELLED</div>}
      <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: '8px', gap: '12px' }}>
        <div>
          <div style={{ fontWeight: 700, fontSize: '15px' }}>{sale.seller?.name}</div>
          {sale.seller?.address && <div>{sale.seller.address}</div>}
          {sale.seller?.phone && <div>Phone: {sale.seller.phone}</div>}
          {regular && sale.seller?.gstin && <div>GSTIN: <b>{sale.seller.gstin}</b></div>}
          {sale.seller?.state_code && <div>State: {STATE_NAME[sale.seller.state_code] ?? sale.seller.state_code} ({sale.seller.state_code})</div>}
        </div>
        <div style={{ textAlign: 'right' }}>
          <div>Invoice no: <b>{sale.invoice_no}</b></div>
          <div style={{ display: 'flex', justifyContent: 'flex-end' }}><BarcodeSvg value={sale.invoice_no} height={22} /></div>
          <div>Date: {when(sale.sale_date)}</div>
          {(sale.customer_name || sale.customer_phone) && (
            <div>Customer: {sale.customer_name} {sale.customer_phone}</div>
          )}
          {sale.place_of_supply && <div>Place of supply: {STATE_NAME[sale.place_of_supply] ?? sale.place_of_supply} ({sale.place_of_supply})</div>}
        </div>
      </div>

      <table style={{ width: '100%', borderCollapse: 'collapse', marginTop: '10px' }}>
        <thead>
          <tr style={{ background: '#eee' }}>
            <th style={cell}>#</th><th style={{ ...cell, textAlign: 'left' }}>Description</th>
            {regular && <th style={cell}>HSN</th>}
            <th style={cell}>Qty</th><th style={cell}>Rate (incl. GST)</th><th style={cell}>Discount</th>
            {regular && <><th style={cell}>Taxable value</th><th style={cell}>GST %</th><th style={cell}>GST amount</th></>}
            <th style={cell}>Amount</th>
          </tr>
        </thead>
        <tbody>
          {items.map((i, k) => (
            <tr key={i.id}>
              <td style={cell}>{k + 1}</td>
              <td style={cell}>{i.product_name} {variantText(i)}</td>
              {regular && <td style={cell}>{i.hsn_code}</td>}
              <td style={num}>{i.qty}</td>
              <td style={num}>{formatINR(i.unit_price_paise)}</td>
              <td style={num}>{formatINR(i.line_discount_paise + i.bill_discount_share_paise)}</td>
              {regular && <><td style={num}>{formatINR(i.taxable_paise)}</td><td style={num}>{i.gst_rate}%</td><td style={num}>{formatINR(i.gst_paise)}</td></>}
              <td style={num}>{formatINR(i.line_total_paise)}</td>
            </tr>
          ))}
          {sale.shipping_paise > 0 && (
            <tr>
              <td style={cell}>{items.length + 1}</td>
              <td style={cell}>Shipping charges</td>
              {regular && <td style={cell}>9965</td>}
              <td style={num}>1</td>
              <td style={num}>{formatINR(sale.shipping_paise)}</td>
              <td style={num}>{formatINR(0)}</td>
              {regular && <><td style={num}>{formatINR(sale.shipping_taxable_paise)}</td><td style={num}>{sale.shipping_gst_rate}%</td><td style={num}>{formatINR(sale.shipping_gst_paise)}</td></>}
              <td style={num}>{formatINR(sale.shipping_paise)}</td>
            </tr>
          )}
        </tbody>
      </table>

      <div style={{ display: 'flex', justifyContent: 'space-between', gap: '16px', marginTop: '10px' }}>
        <div style={{ flex: 1 }}>
          {regular ? (
            <table style={{ borderCollapse: 'collapse', width: '100%' }}>
              <thead>
                <tr style={{ background: '#eee' }}>
                  <th style={cell}>HSN</th><th style={cell}>GST %</th><th style={cell}>Taxable</th>
                  {sale.is_igst ? <th style={cell}>IGST</th> : <><th style={cell}>CGST</th><th style={cell}>SGST</th></>}
                  <th style={cell}>Total tax</th>
                </tr>
              </thead>
              <tbody>
                {sum.map((g, k) => (
                  <tr key={k}>
                    <td style={cell}>{g.hsn || '-'}</td><td style={num}>{g.rate}%</td><td style={num}>{formatINR(g.taxable)}</td>
                    {sale.is_igst ? <td style={num}>{formatINR(g.igst)}</td> : <><td style={num}>{formatINR(g.cgst)}</td><td style={num}>{formatINR(g.sgst)}</td></>}
                    <td style={num}>{formatINR(g.gst)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <div>
              {sale.gst_scheme === 'composition'
                ? 'Composition taxable person, not eligible to collect tax on supplies.'
                : 'No tax is charged on this bill.'}
            </div>
          )}
          <div style={{ marginTop: '6px' }}>Paid by: {pays.map((p) => `${p.mode} ${formatINR(p.amount_paise)}`).join(', ')}</div>
          <Qr d={d} size={120} />
        </div>
        <div style={{ minWidth: '60mm' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between' }}><span>Subtotal</span><span>{formatINR(sale.subtotal_paise)}</span></div>
          <div style={{ display: 'flex', justifyContent: 'space-between' }}><span>Discount</span><span>- {formatINR(disc)}</span></div>
          {sale.shipping_paise > 0 && <div style={{ display: 'flex', justifyContent: 'space-between' }}><span>Shipping</span><span>{formatINR(sale.shipping_paise)}</span></div>}
          {regular && <div style={{ display: 'flex', justifyContent: 'space-between' }}><span>Taxable value</span><span>{formatINR(sale.taxable_total_paise)}</span></div>}
          {regular && (sale.is_igst
            ? <div style={{ display: 'flex', justifyContent: 'space-between' }}><span>IGST</span><span>{formatINR(sale.igst_total_paise)}</span></div>
            : <>
                <div style={{ display: 'flex', justifyContent: 'space-between' }}><span>CGST</span><span>{formatINR(sale.cgst_total_paise)}</span></div>
                <div style={{ display: 'flex', justifyContent: 'space-between' }}><span>SGST</span><span>{formatINR(sale.sgst_total_paise)}</span></div>
              </>)}
          <div style={{ display: 'flex', justifyContent: 'space-between', borderTop: '1px solid #000', marginTop: '3px', paddingTop: '3px', fontWeight: 700, fontSize: '14px' }}>
            <span>Total</span><span>{formatINR(sale.total_paise)}</span>
          </div>
          {regular && <div style={{ fontSize: '10px', color: '#444' }}>Prices include GST.</div>}
        </div>
      </div>
      {d.footer && <div style={{ textAlign: 'center', marginTop: '14px' }}>{d.footer}</div>}
    </div>
  )
}

export default function InvoicePrint({ saleId, onClose }: { saleId: string; onClose: () => void }) {
  const { settings } = useSettings()
  const [mode, setMode] = useState<Mode>('thermal')
  const [data, setData] = useState<{ sale: Sale; items: Item[]; pays: Pay[] } | null>(null)
  const [error, setError] = useState('')

  useEffect(() => {
    ;(async () => {
      const [s, i, p] = await Promise.all([
        supabase.from('sales').select('*').eq('id', saleId).single(),
        supabase.from('sale_items').select('*').eq('sale_id', saleId).order('line_no'),
        supabase.from('payments').select('mode, amount_paise').eq('sale_id', saleId).order('id'),
      ])
      if (s.error || i.error || p.error) return setError((s.error ?? i.error ?? p.error)!.message)
      setData({ sale: s.data as Sale, items: (i.data ?? []) as Item[], pays: (p.data ?? []) as Pay[] })
    })()
  }, [saleId])

  const doc: Doc | null = data && {
    ...data,
    footer: settings?.footer_text ?? '',
    upiId: settings?.upi_id ?? '',
  }

  const shareText = () => {
    if (!data) return ''
    const { sale, items } = data
    return [
      `*${sale.seller?.name ?? 'Shop'}*`,
      `${sale.gst_scheme === 'regular' ? 'Tax invoice' : 'Bill'} ${sale.invoice_no} (${when(sale.sale_date)})`,
      '',
      ...items.map((i) => `${i.product_name} ${variantText(i)} x${i.qty} = ${rs(i.line_total_paise)}`),
      '',
      ...(sale.shipping_paise > 0 ? [`Shipping: ${rs(sale.shipping_paise)}`] : []),
      `Total: ${rs(sale.total_paise)}${sale.gst_scheme === 'regular' ? ' (GST included)' : ''}`,
      settings?.footer_text ?? 'Thank you!',
    ].join('\n')
  }

  const pageRule =
    mode === 'thermal' ? '@media print { @page { size: 80mm auto; margin: 0; } }' : '@media print { @page { size: A4; margin: 10mm; } }'

  return (
    <>
      <Modal title="Print or share bill" onClose={onClose} wide>
        {error && <p className="text-sm text-red-600">{error}</p>}
        {!doc && !error && <p className="text-gray-500">Loading...</p>}
        {doc && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-end gap-3">
              <Field label="Paper">
                <select className={inputCls} value={mode} onChange={(e) => setMode(e.target.value as Mode)}>
                  <option value="thermal">Thermal receipt, 80 mm</option>
                  <option value="a4">A4 invoice</option>
                </select>
              </Field>
              <button onClick={() => window.print()} className="rounded bg-gray-900 px-4 py-2 text-white">Print</button>
              <a
                href={whatsappLink(doc.sale.customer_phone, shareText())}
                target="_blank"
                rel="noreferrer"
                className="rounded border border-green-600 px-4 py-2 text-green-700"
              >
                Share on WhatsApp
              </a>
            </div>
            <p className="text-xs text-gray-500">
              WhatsApp opens with the bill summary filled in. To send the full invoice, choose "Save as PDF" in the print window and attach it.
              For the roll printer set Margins to None and Scale to 100%.
            </p>
            <div className="overflow-x-auto rounded border bg-gray-100 p-3">
              <div className="inline-block bg-white shadow">
                {mode === 'thermal' ? <ThermalDoc d={doc} /> : <A4Doc d={doc} />}
              </div>
            </div>
          </div>
        )}
      </Modal>
      {doc && createPortal(
        <div id="invoice-sheet">
          <style>{pageRule}</style>
          {mode === 'thermal' ? <ThermalDoc d={doc} /> : <A4Doc d={doc} />}
        </div>,
        document.body
      )}
    </>
  )
}
