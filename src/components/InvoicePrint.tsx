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

export type Seller = { name?: string; address?: string; phone?: string; gstin?: string; state_code?: string }
export type Sale = {
  id: string; invoice_no: string; sale_date: string; status: string
  customer_name: string | null; customer_phone: string | null
  place_of_supply: string | null; is_igst: boolean; gst_scheme: string; seller: Seller | null
  subtotal_paise: number; item_discount_paise: number; bill_discount_paise: number; total_paise: number
  taxable_total_paise: number; cgst_total_paise: number; sgst_total_paise: number; igst_total_paise: number
  shipping_paise: number; shipping_gst_rate: number; shipping_taxable_paise: number; shipping_gst_paise: number
}
export type Item = {
  id: string; product_name: string; size: string; colour: string; hsn_code: string | null; qty: number
  unit_price_paise: number; line_discount_paise: number; bill_discount_share_paise: number; line_total_paise: number
  gst_rate: number; taxable_paise: number; gst_paise: number; cgst_paise: number; sgst_paise: number; igst_paise: number
}
export type Pay = { mode: string; amount_paise: number }
export type Doc = { sale: Sale; items: Item[]; pays: Pay[]; footer: string; upiId: string }
type Mode = 'thermal' | 'a4'

const rs = (p: number) => formatINR(p).replace('₹', 'Rs ') // thermal printers often lack the rupee glyph
// Date only (no time of day): a bill can be dated on an earlier day
const when = (iso: string) =>
  new Date(iso).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric' })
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
          {regular && <div style={{ fontSize: '9px' }}>GST {i.gst_rate}%</div>}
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

export function A4Doc({ d }: { d: Doc }) {
  const { sale, items, pays } = d
  const regular = sale.gst_scheme === 'regular'
  const sum = taxSummary(withShipping(sale, items).map((l) => ({ ...l, hsn_code: '' })))
  // Viska colours: deep plum, magenta pink, soft blush
  const INK = '#3b0a3d', MUTED = '#7b6479', LINE = '#ecd9e4', SOFT = '#fcf0f6', PINK = '#d6186e'
  const exact = { WebkitPrintColorAdjust: 'exact', printColorAdjust: 'exact' } as const
  const th = { ...exact, background: INK, color: '#fff', padding: '10px 10px', fontWeight: 600, fontSize: '10.5px', textAlign: 'right' as const, whiteSpace: 'nowrap' as const }
  const td = { padding: '10px 10px', borderBottom: `1px solid ${LINE}`, textAlign: 'right' as const, whiteSpace: 'nowrap' as const, verticalAlign: 'top' as const }
  const tdl = { ...td, textAlign: 'left' as const, whiteSpace: 'normal' as const }
  const disc = sale.item_discount_paise + sale.bill_discount_paise
  const pos = sale.place_of_supply ? `${STATE_NAME[sale.place_of_supply] ?? sale.place_of_supply} (${sale.place_of_supply})` : '-'
  const label = { fontSize: '9.5px', letterSpacing: '0.06em', textTransform: 'uppercase' as const, color: PINK, marginBottom: '2px' }
  const sRow = (a: string, b: string) => (
    <div style={{ display: 'flex', justifyContent: 'space-between', padding: '4px 4px' }}><span style={{ color: MUTED }}>{a}</span><span>{b}</span></div>
  )
  return (
    <div style={{ width: '180mm', boxSizing: 'border-box', fontFamily: '"Helvetica Neue", Arial, sans-serif', fontSize: '12px', lineHeight: 1.4, color: INK, background: '#fff' }}>
      {/* Top: shop on the left, document title on the right */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '12px', paddingBottom: '16px', borderBottom: `3px solid ${PINK}` }}>
        <div>
          <div style={{ fontWeight: 700, fontSize: '22px', letterSpacing: '0.02em', color: INK }}>{sale.seller?.name}</div>
          <div style={{ color: MUTED, fontSize: '11px', marginTop: '2px' }}>
            {sale.seller?.address && <div>{sale.seller.address}</div>}
            {sale.seller?.phone && <div>Phone: {sale.seller.phone}</div>}
            {regular && sale.seller?.gstin && <div>GSTIN: <b style={{ color: INK }}>{sale.seller.gstin}</b></div>}
          </div>
        </div>
        <div style={{ textAlign: 'right' }}>
          <div style={{ fontWeight: 700, fontSize: '18px', letterSpacing: '0.12em', color: PINK }}>{regular ? 'TAX INVOICE' : 'BILL OF SUPPLY'}</div>
          {sale.status === 'cancelled' && <div style={{ color: '#b91c1c', fontWeight: 700, letterSpacing: '0.1em' }}>CANCELLED</div>}
        </div>
      </div>

      {/* Date, place of supply and invoice number at the top */}
      <div style={{ ...exact, display: 'flex', background: SOFT, marginTop: '18px', borderRadius: '6px' }}>
        <div style={{ flex: 1, padding: '12px 16px' }}>
          <div style={label}>Date</div>
          <div style={{ fontWeight: 700, fontSize: '13px' }}>{when(sale.sale_date)}</div>
        </div>
        <div style={{ flex: 1.6, padding: '12px 16px', borderLeft: `1px solid ${LINE}` }}>
          <div style={label}>Place of supply</div>
          <div style={{ fontWeight: 700, fontSize: '13px' }}>{pos}</div>
        </div>
        <div style={{ flex: 1.3, padding: '12px 16px', borderLeft: `1px solid ${LINE}` }}>
          <div style={label}>Invoice no</div>
          <div style={{ fontWeight: 700, fontSize: '13px' }}>{sale.invoice_no}</div>
        </div>
        <div style={{ padding: '8px 16px', borderLeft: `1px solid ${LINE}`, display: 'flex', alignItems: 'center' }}>
          <BarcodeSvg value={sale.invoice_no} height={26} />
        </div>
      </div>

      {(sale.customer_name || sale.customer_phone) && (
        <div style={{ marginTop: '18px', padding: '0 4px' }}>
          <div style={label}>Billed to</div>
          <div style={{ fontWeight: 600 }}>{sale.customer_name}{sale.customer_name && sale.customer_phone ? ' · ' : ''}{sale.customer_phone}</div>
        </div>
      )}

      <table style={{ width: '100%', borderCollapse: 'collapse', marginTop: '22px' }}>
        <thead>
          <tr>
            <th style={{ ...th, textAlign: 'center', borderRadius: '4px 0 0 0' }}>#</th>
            <th style={{ ...th, textAlign: 'left' }}>Description</th>
            <th style={th}>Qty</th><th style={th}>Rate{regular ? ' (incl. GST)' : ''}</th><th style={th}>Discount</th>
            {regular && <><th style={th}>Taxable</th><th style={th}>GST %</th><th style={th}>GST</th></>}
            <th style={{ ...th, borderRadius: '0 4px 0 0' }}>Amount</th>
          </tr>
        </thead>
        <tbody>
          {items.map((i, k) => (
            <tr key={i.id}>
              <td style={{ ...td, textAlign: 'center', color: MUTED }}>{k + 1}</td>
              <td style={tdl}>{i.product_name}{variantText(i) && <span style={{ color: MUTED }}> · {variantText(i)}</span>}</td>
              <td style={td}>{i.qty}</td>
              <td style={td}>{formatINR(i.unit_price_paise)}</td>
              <td style={td}>{formatINR(i.line_discount_paise + i.bill_discount_share_paise)}</td>
              {regular && <><td style={td}>{formatINR(i.taxable_paise)}</td><td style={td}>{i.gst_rate}%</td><td style={td}>{formatINR(i.gst_paise)}</td></>}
              <td style={{ ...td, fontWeight: 600 }}>{formatINR(i.line_total_paise)}</td>
            </tr>
          ))}
          {sale.shipping_paise > 0 && (
            <tr>
              <td style={{ ...td, textAlign: 'center', color: MUTED }}>{items.length + 1}</td>
              <td style={tdl}>Shipping charges</td>
              <td style={td}>1</td>
              <td style={td}>{formatINR(sale.shipping_paise)}</td>
              <td style={td}>{formatINR(0)}</td>
              {regular && <><td style={td}>{formatINR(sale.shipping_taxable_paise)}</td><td style={td}>{sale.shipping_gst_rate}%</td><td style={td}>{formatINR(sale.shipping_gst_paise)}</td></>}
              <td style={{ ...td, fontWeight: 600 }}>{formatINR(sale.shipping_paise)}</td>
            </tr>
          )}
        </tbody>
      </table>

      <div style={{ display: 'flex', justifyContent: 'space-between', gap: '28px', marginTop: '24px', alignItems: 'flex-start' }}>
        <div style={{ flex: 1 }}>
          {regular ? (
            <>
              <div style={label}>Tax summary</div>
              <table style={{ borderCollapse: 'collapse', width: '100%', fontSize: '11px' }}>
                <thead>
                  <tr>
                    {['GST %', 'Taxable', ...(sale.is_igst ? ['IGST'] : ['CGST', 'SGST']), 'Total tax'].map((h, k) => (
                      <th key={h} style={{ ...exact, background: SOFT, color: MUTED, padding: '7px 10px', fontWeight: 600, textAlign: k === 0 ? 'left' : 'right' }}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {sum.map((g, k) => (
                    <tr key={k}>
                      <td style={{ ...td, textAlign: 'left', padding: '7px 10px' }}>{g.rate}%</td>
                      <td style={{ ...td, padding: '7px 10px' }}>{formatINR(g.taxable)}</td>
                      {sale.is_igst ? <td style={{ ...td, padding: '7px 10px' }}>{formatINR(g.igst)}</td> : <><td style={{ ...td, padding: '7px 10px' }}>{formatINR(g.cgst)}</td><td style={{ ...td, padding: '7px 10px' }}>{formatINR(g.sgst)}</td></>}
                      <td style={{ ...td, padding: '7px 10px' }}>{formatINR(g.gst)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          ) : (
            <div style={{ color: MUTED }}>
              {sale.gst_scheme === 'composition'
                ? 'Composition taxable person, not eligible to collect tax on supplies.'
                : 'No tax is charged on this bill.'}
            </div>
          )}
          <div style={{ marginTop: '8px' }}><span style={{ color: MUTED }}>Paid by: </span>{pays.map((p) => `${p.mode} ${formatINR(p.amount_paise)}`).join(', ')}</div>
          <Qr d={d} size={120} />
        </div>
        <div style={{ width: '64mm' }}>
          {sRow('Subtotal', formatINR(sale.subtotal_paise))}
          {sRow('Discount', `- ${formatINR(disc)}`)}
          {sale.shipping_paise > 0 && sRow('Shipping', formatINR(sale.shipping_paise))}
          {regular && sRow('Taxable value', formatINR(sale.taxable_total_paise))}
          {regular && (sale.is_igst
            ? sRow('IGST', formatINR(sale.igst_total_paise))
            : <>{sRow('CGST', formatINR(sale.cgst_total_paise))}{sRow('SGST', formatINR(sale.sgst_total_paise))}</>)}
          <div style={{ ...exact, display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: INK, color: '#fff', borderRadius: '4px', marginTop: '10px', padding: '13px 16px', fontWeight: 700, fontSize: '15px' }}>
            <span>Total</span><span>{formatINR(sale.total_paise)}</span>
          </div>
          {regular && <div style={{ fontSize: '10px', color: MUTED, marginTop: '3px', textAlign: 'right' }}>Prices include GST.</div>}
        </div>
      </div>

      <div style={{ marginTop: '36px', paddingTop: '14px', borderTop: `1px solid ${LINE}`, textAlign: 'center', color: MUTED, fontSize: '11px' }}>
        {d.footer || 'Thank you for shopping with us.'}
      </div>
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

  // "Save as PDF": opens the print window on the A4 invoice, named after the invoice number.
  // In that window choose "Save as PDF" as the printer.
  const savePdf = () => {
    if (!data) return
    setMode('a4')
    setTimeout(() => {
      const old = document.title
      document.title = data.sale.invoice_no
      window.print()
      document.title = old
    }, 80)
  }

  const pageRule =
    mode === 'thermal' ? '@media print { @page { size: 80mm auto; margin: 0; } }' : '@media print { @page { size: A4; margin: 15mm; } }'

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
              <button onClick={savePdf} className="rounded border border-gray-900 px-4 py-2">Save as PDF</button>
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
              WhatsApp opens with the bill summary filled in. To send the full invoice, press "Save as PDF", choose "Save as PDF" as the printer in the window that opens, and attach the file.
              For the roll printer set Margins to None and Scale to 100%.
            </p>
            <div className="overflow-x-auto rounded border bg-gray-100 p-3">
              <div className="inline-block bg-white shadow">
                {mode === 'thermal' ? <ThermalDoc d={doc} /> : <div style={{ padding: '15mm' }}><A4Doc d={doc} /></div>}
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
