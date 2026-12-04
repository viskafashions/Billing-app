// All GST calculations. Money is integer paise. Prices INCLUDE GST (MRP is fixed):
//   taxable = price x 100 / (100 + rate),  GST = price - taxable
// The database function create_sale uses the same formulas; keep them identical.

export type SlabRule = {
  effective_from: string // 'YYYY-MM-DD'
  threshold_paise: number // taxable value per piece up to this gets the low rate
  low_rate: number
  high_rate: number
}

export type Suggestion = { rate: number; ambiguous: boolean }

const bp = (rate: number) => Math.round(rate * 100) // rate in basis points (5% -> 500)
const divRound = (num: number, den: number) => Math.floor((2 * num + den) / (2 * den)) // half up, positives

/** Split a tax-inclusive amount into taxable value and GST. Always taxable + gst === total. */
export function splitInclusive(totalPaise: number, rate: number): { taxable: number; gst: number } {
  const taxable = divRound(totalPaise * 10000, 10000 + bp(rate))
  return { taxable, gst: totalPaise - taxable }
}

/** Same-state sale: half CGST, half SGST (odd paise goes to SGST). Other state: all IGST. */
export function splitTax(gst: number, interState: boolean) {
  if (interState) return { cgst: 0, sgst: 0, igst: gst }
  const cgst = Math.floor(gst / 2)
  return { cgst, sgst: gst - cgst, igst: 0 }
}

/**
 * Share a bill-level discount across lines in proportion to their value.
 * Whole paise only; leftover paise go to the earliest lines that had a fraction.
 * Mirrors the SQL in create_sale.
 */
export function allocateBillDiscount(lineTotals: number[], discount: number): number[] {
  const net = lineTotals.reduce((a, b) => a + b, 0)
  if (discount <= 0 || net <= 0) return lineTotals.map(() => 0)
  const d = BigInt(Math.min(discount, net))
  const n = BigInt(net)
  const zero = BigInt(0)
  const shares = lineTotals.map((t) => Number((d * BigInt(t)) / n))
  let left = Number(d) - shares.reduce((a, b) => a + b, 0)
  for (let i = 0; i < lineTotals.length && left > 0; i++) {
    if ((d * BigInt(lineTotals[i])) % n !== zero) {
      shares[i] += 1
      left -= 1
    }
  }
  return shares
}

/** The slab rule in force on a date (latest effective_from on or before it). */
export function ruleFor(rules: SlabRule[], dateISO: string): SlabRule | null {
  const ok = rules.filter((r) => r.effective_from <= dateISO)
  if (ok.length === 0) return null
  return ok.reduce((a, b) => (a.effective_from >= b.effective_from ? a : b))
}

/**
 * Suggest the GST rate for a garment line. The slab depends on the TAXABLE value per piece
 * (after all discounts), but the price we hold already includes tax. So a rate is only
 * "consistent" if the taxable value it produces falls in that rate's own slab.
 * Between the two, neither is consistent: that is the unclear zone, flagged for the accountant.
 */
export function suggestGarmentRate(lineTotalPaise: number, qty: number, rule: SlabRule): Suggestion {
  const limit = rule.threshold_paise * qty
  const lowFits = lineTotalPaise * 10000 <= limit * (10000 + bp(rule.low_rate))
  const highFits = lineTotalPaise * 10000 > limit * (10000 + bp(rule.high_rate))
  if (lowFits) return { rate: rule.low_rate, ambiguous: false }
  if (highFits) return { rate: rule.high_rate, ambiguous: false }
  return { rate: rule.high_rate, ambiguous: true } // conservative default; accountant decides
}

/** Per-piece tax-inclusive prices (paise) between which the slab is unclear: (from, to]. */
export function unclearZone(rule: SlabRule) {
  return {
    fromPaise: Math.round((rule.threshold_paise * (10000 + bp(rule.low_rate))) / 10000),
    toPaise: Math.round((rule.threshold_paise * (10000 + bp(rule.high_rate))) / 10000),
  }
}

export type TaxLine = {
  hsn_code: string | null
  gst_rate: number
  taxable_paise: number
  gst_paise: number
  cgst_paise: number
  sgst_paise: number
  igst_paise: number
}
export type TaxGroup = {
  hsn: string; rate: number; taxable: number; cgst: number; sgst: number; igst: number; gst: number
}

/** Tax summary for the invoice, grouped by HSN and rate. */
export function taxSummary(lines: TaxLine[]): TaxGroup[] {
  const map = new Map<string, TaxGroup>()
  for (const l of lines) {
    const hsn = l.hsn_code ?? ''
    const key = `${hsn}|${l.gst_rate}`
    const g = map.get(key) ?? { hsn, rate: l.gst_rate, taxable: 0, cgst: 0, sgst: 0, igst: 0, gst: 0 }
    g.taxable += l.taxable_paise
    g.cgst += l.cgst_paise
    g.sgst += l.sgst_paise
    g.igst += l.igst_paise
    g.gst += l.gst_paise
    map.set(key, g)
  }
  return Array.from(map.values()).sort((a, b) => a.hsn.localeCompare(b.hsn) || a.rate - b.rate)
}

export type ShippingMode = 'none' | 'fixed' | 'highest'

/**
 * GST rate on the shipping charge, from the Settings choice. Mirrors create_sale in SQL.
 *  none    -> no GST on shipping
 *  fixed   -> the fixed rate from Settings
 *  highest -> the highest rate among the goods on the bill
 * Composition shops never charge tax.
 */
export function shippingRate(
  mode: ShippingMode,
  fixedRate: number,
  lineRates: number[],
  regularScheme: boolean
): number {
  if (!regularScheme) return 0
  if (mode === 'fixed') return fixedRate
  if (mode === 'highest') return lineRates.length ? Math.max(...lineRates) : 0
  return 0
}
