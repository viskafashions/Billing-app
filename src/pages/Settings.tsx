import { useEffect, useState, type ChangeEvent } from 'react'
import { supabase } from '../lib/supabase'
import { useSettings } from '../lib/settings'
import { STATES } from '../lib/states'
import { formatINR, parseMoney, toPaise } from '../lib/money'
import { Field, inputCls } from '../components/Field'

type Form = {
  shop_name: string; address: string; phone: string; state_code: string; gstin: string
  gst_scheme: 'regular' | 'composition'; upi_id: string; footer_text: string; rates: string
  ship_mode: 'none' | 'fixed' | 'highest'; ship_rate: string
}
const GSTIN_RE = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/

export default function Settings() {
  const { settings, rules, reload, error: loadError } = useSettings()
  const [f, setF] = useState<Form | null>(null)
  const [msg, setMsg] = useState('')
  const [err, setErr] = useState('')
  const [rf, setRf] = useState({ from: '', threshold: '', low: '', high: '', note: '' })
  const [rmsg, setRmsg] = useState('')

  useEffect(() => {
    if (!settings) return
    setF({
      shop_name: settings.shop_name, address: settings.address ?? '', phone: settings.phone ?? '',
      state_code: settings.state_code, gstin: settings.gstin ?? '', gst_scheme: settings.gst_scheme,
      upi_id: settings.upi_id ?? '', footer_text: settings.footer_text ?? '',
      rates: settings.allowed_gst_rates.join(', '),
      ship_mode: settings.shipping_gst_mode ?? 'highest', ship_rate: String(settings.shipping_gst_rate ?? 18),
    })
  }, [settings])

  if (loadError) return <p className="text-red-600">{loadError}. Did you run the 0004 SQL file?</p>
  if (!f) return <p className="text-gray-500">Loading...</p>

  const set = (k: keyof Form) => (e: ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) =>
    setF({ ...f, [k]: e.target.value } as Form)

  const save = async () => {
    setMsg(''); setErr('')
    const gstin = f.gstin.trim().toUpperCase()
    if (f.gst_scheme === 'regular' && gstin && !GSTIN_RE.test(gstin)) return setErr('GSTIN does not look right. It has 15 characters, for example 29ABCDE1234F1Z5.')
    if (gstin && gstin.slice(0, 2) !== f.state_code) return setErr(`The first two digits of the GSTIN (${gstin.slice(0, 2)}) must match your state code (${f.state_code}).`)
    const rates = Array.from(new Set(f.rates.split(',').map((s) => Number(s.trim())).filter((n) => s_ok(n)))).sort((a, b) => a - b)
    if (rates.length === 0) return setErr('Enter at least one GST rate, for example 0, 5, 18, 40.')
    const shipRate = Number(f.ship_rate)
    if (!Number.isFinite(shipRate) || shipRate < 0 || shipRate > 100) return setErr('The fixed GST rate on shipping must be between 0 and 100.')
    const { data, error } = await supabase
      .from('shop_settings')
      .update({
        shop_name: f.shop_name.trim() || 'My Shop', address: f.address.trim() || null, phone: f.phone.trim() || null,
        state_code: f.state_code, gstin: gstin || null, gst_scheme: f.gst_scheme,
        upi_id: f.upi_id.trim() || null, footer_text: f.footer_text.trim() || null, allowed_gst_rates: rates,
        shipping_gst_mode: f.ship_mode, shipping_gst_rate: shipRate,
      })
      .eq('id', 1)
      .select()
    if (error) return setErr(error.message)
    if (!data || data.length === 0) return setErr('Not saved. Only the owner can change settings.')
    setMsg('Saved.')
    reload()
  }

  const addRule = async () => {
    setRmsg('')
    const th = parseMoney(rf.threshold), lo = parseMoney(rf.low), hi = parseMoney(rf.high)
    if (!rf.from || th === null || th <= 0 || lo === null || hi === null || lo < 0 || hi < lo) {
      return setRmsg('Fill the date, the per-piece limit, and the low and high rates (high not below low).')
    }
    const { error } = await supabase.from('gst_slab_rules').insert({
      effective_from: rf.from, threshold_paise: toPaise(rf.threshold), low_rate: lo, high_rate: hi, note: rf.note.trim() || null,
    })
    if (error) return setRmsg(error.message)
    setRf({ from: '', threshold: '', low: '', high: '', note: '' })
    setRmsg('Rule added.')
    reload()
  }

  return (
    <div className="max-w-2xl space-y-8">
      <h1 className="text-2xl font-semibold">Settings</h1>

      <section className="space-y-3">
        <h2 className="text-lg font-semibold">Shop and GST</h2>
        <Field label="Shop name"><input className={inputCls} value={f.shop_name} onChange={set('shop_name')} /></Field>
        <Field label="Address (printed on bills)"><textarea className={inputCls} rows={2} value={f.address} onChange={set('address')} /></Field>
        <div className="grid gap-3 md:grid-cols-2">
          <Field label="Phone"><input className={inputCls} value={f.phone} onChange={set('phone')} /></Field>
          <Field label="Your state" hint="Sales to this state get CGST + SGST. Other states get IGST.">
            <select className={inputCls} value={f.state_code} onChange={set('state_code')}>
              {STATES.map(([c, n]) => <option key={c} value={c}>{c} - {n}</option>)}
            </select>
          </Field>
        </div>
        <div className="grid gap-3 md:grid-cols-2">
          <Field label="GSTIN"><input className={inputCls} value={f.gstin} onChange={set('gstin')} placeholder="29ABCDE1234F1Z5" /></Field>
          <Field label="GST scheme" hint="Composition shops issue a Bill of Supply and charge no tax.">
            <select className={inputCls} value={f.gst_scheme} onChange={set('gst_scheme')}>
              <option value="regular">Regular (tax invoice)</option>
              <option value="composition">Composition (bill of supply)</option>
            </select>
          </Field>
        </div>
        <div className="grid gap-3 md:grid-cols-2">
          <Field label="UPI ID (for the QR code)"><input className={inputCls} value={f.upi_id} onChange={set('upi_id')} placeholder="shop@upi" /></Field>
          <Field label="GST rates allowed in the dropdown" hint="Comma separated"><input className={inputCls} value={f.rates} onChange={set('rates')} /></Field>
        </div>
        <Field label="Footer line on bills"><input className={inputCls} value={f.footer_text} onChange={set('footer_text')} /></Field>
        <div className="grid gap-3 md:grid-cols-2">
          <Field
            label="GST on shipping charges"
            hint="Shipping you charge the customer includes GST, like prices. Ask your accountant which option is right for you."
          >
            <select className={inputCls} value={f.ship_mode} onChange={set('ship_mode')}>
              <option value="highest">Same as the highest GST rate of the goods on the bill</option>
              <option value="fixed">A fixed rate (set on the right)</option>
              <option value="none">No GST on shipping</option>
            </select>
          </Field>
          <Field label="Fixed rate for shipping (%)">
            <input className={inputCls} inputMode="decimal" value={f.ship_rate} onChange={set('ship_rate')} disabled={f.ship_mode !== 'fixed'} />
          </Field>
        </div>
        {err && <p className="text-sm text-red-600">{err}</p>}
        {msg && <p className="text-sm text-green-700">{msg}</p>}
        <button onClick={save} className="rounded bg-gray-900 px-4 py-2 text-white">Save settings</button>
      </section>

      <section className="space-y-3">
        <h2 className="text-lg font-semibold">Garment GST slab rules</h2>
        <p className="text-sm text-gray-600">
          Used to suggest the rate when a product is set to Auto. Rules are never edited: when the law changes, add a new
          rule with its effective date, and old bills keep their rates.
        </p>
        <div className="overflow-x-auto rounded border bg-white">
          <table className="w-full text-left text-sm">
            <thead className="bg-gray-50 text-gray-600">
              <tr><th className="p-2">From</th><th className="p-2">Taxable value per piece</th><th className="p-2">Note</th></tr>
            </thead>
            <tbody>
              {rules.map((r) => (
                <tr key={r.id} className="border-t">
                  <td className="p-2 whitespace-nowrap">{r.effective_from}</td>
                  <td className="p-2">Up to {formatINR(r.threshold_paise)}: {r.low_rate}%. Above: {r.high_rate}%</td>
                  <td className="p-2 text-xs text-gray-500">{r.note}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="grid gap-2 md:grid-cols-5">
          <input type="date" className={inputCls} value={rf.from} onChange={(e) => setRf({ ...rf, from: e.target.value })} />
          <input className={inputCls} placeholder="Limit Rs" inputMode="decimal" value={rf.threshold} onChange={(e) => setRf({ ...rf, threshold: e.target.value })} />
          <input className={inputCls} placeholder="Low %" inputMode="decimal" value={rf.low} onChange={(e) => setRf({ ...rf, low: e.target.value })} />
          <input className={inputCls} placeholder="High %" inputMode="decimal" value={rf.high} onChange={(e) => setRf({ ...rf, high: e.target.value })} />
          <button onClick={addRule} className="rounded border px-3 py-2">Add rule</button>
        </div>
        {rmsg && <p className="text-sm text-gray-700">{rmsg}</p>}
      </section>
    </div>
  )
}

function s_ok(n: number) {
  return Number.isFinite(n) && n >= 0 && n <= 100
}
