import { describe, it, expect } from 'vitest'
import {
  splitInclusive, splitTax, allocateBillDiscount, ruleFor, suggestGarmentRate, unclearZone, taxSummary, shippingRate,
  type SlabRule,
} from './gst'
import { upiLink, whatsappLink } from './share'

const NEW: SlabRule = { effective_from: '2025-09-22', threshold_paise: 250000, low_rate: 5, high_rate: 18 }
const OLD: SlabRule = { effective_from: '2000-01-01', threshold_paise: 100000, low_rate: 5, high_rate: 12 }
const rs = (n: number) => Math.round(n * 100)

describe('splitInclusive', () => {
  it('5%: Rs 1,050 -> taxable 1,000 + GST 50', () => {
    expect(splitInclusive(rs(1050), 5)).toEqual({ taxable: rs(1000), gst: rs(50) })
  })
  it('18%: Rs 2,950 -> taxable 2,500 + GST 450', () => {
    expect(splitInclusive(rs(2950), 18)).toEqual({ taxable: rs(2500), gst: rs(450) })
  })
  it('rounds taxable to the nearest paise: Rs 1,299 at 5%', () => {
    expect(splitInclusive(rs(1299), 5)).toEqual({ taxable: 123714, gst: 6186 })
  })
  it('0% keeps everything taxable', () => {
    expect(splitInclusive(rs(500), 0)).toEqual({ taxable: rs(500), gst: 0 })
  })
  it('40% works', () => {
    expect(splitInclusive(rs(1400), 40)).toEqual({ taxable: rs(1000), gst: rs(400) })
  })
  it('taxable + gst always equals the total', () => {
    for (const rate of [0, 5, 12, 18, 40]) {
      for (let t = 1; t < 400000; t += 7919) {
        const r = splitInclusive(t, rate)
        expect(r.taxable + r.gst).toBe(t)
        expect(r.gst).toBeGreaterThanOrEqual(0)
      }
    }
  })
})

describe('splitTax', () => {
  it('same state: halves', () => expect(splitTax(5000, false)).toEqual({ cgst: 2500, sgst: 2500, igst: 0 }))
  it('odd paise goes to SGST', () => expect(splitTax(5, false)).toEqual({ cgst: 2, sgst: 3, igst: 0 }))
  it('other state: IGST', () => expect(splitTax(5000, true)).toEqual({ cgst: 0, sgst: 0, igst: 5000 }))
})

describe('allocateBillDiscount', () => {
  it('shares in proportion and sums exactly', () => {
    const s = allocateBillDiscount([10000, 20000, 30000], 1000)
    expect(s).toEqual([167, 333, 500])
    expect(s.reduce((a, b) => a + b, 0)).toBe(1000)
  })
  it('100% discount takes everything', () => {
    expect(allocateBillDiscount([10000, 20000], 30000)).toEqual([10000, 20000])
  })
  it('no discount', () => expect(allocateBillDiscount([100, 200], 0)).toEqual([0, 0]))
  it('never exceeds a line and always sums to the discount', () => {
    for (let d = 1; d < 600; d += 13) {
      const lines = [101, 202, 303]
      const s = allocateBillDiscount(lines, d)
      expect(s.reduce((a, b) => a + b, 0)).toBe(d)
      s.forEach((x, i) => expect(x).toBeLessThanOrEqual(lines[i]))
    }
  })
})

describe('ruleFor', () => {
  const rules = [OLD, NEW]
  it('uses the old rule before 22 Sep 2025', () => expect(ruleFor(rules, '2025-09-21')).toBe(OLD))
  it('uses the new rule from 22 Sep 2025', () => expect(ruleFor(rules, '2025-09-22')).toBe(NEW))
  it('uses the new rule later', () => expect(ruleFor(rules, '2026-12-03')).toBe(NEW))
  it('no rule before the first date', () => expect(ruleFor([NEW], '2025-01-01')).toBeNull())
})

describe('suggestGarmentRate (garments, rule from 22 Sep 2025)', () => {
  it('Rs 1,299 -> 5%', () => expect(suggestGarmentRate(rs(1299), 1, NEW)).toEqual({ rate: 5, ambiguous: false }))
  it('Rs 2,625 (taxable exactly 2,500) -> 5%', () =>
    expect(suggestGarmentRate(rs(2625), 1, NEW)).toEqual({ rate: 5, ambiguous: false }))
  it('Rs 2,625.01 -> unclear', () => expect(suggestGarmentRate(262501, 1, NEW).ambiguous).toBe(true))
  it('Rs 2,800 -> unclear, defaults to 18%', () =>
    expect(suggestGarmentRate(rs(2800), 1, NEW)).toEqual({ rate: 18, ambiguous: true }))
  it('Rs 2,950 -> unclear (taxable at 18% is exactly 2,500)', () =>
    expect(suggestGarmentRate(rs(2950), 1, NEW).ambiguous).toBe(true))
  it('Rs 2,950.01 -> 18%', () => expect(suggestGarmentRate(295001, 1, NEW)).toEqual({ rate: 18, ambiguous: false }))
  it('Rs 5,000 -> 18%', () => expect(suggestGarmentRate(rs(5000), 1, NEW)).toEqual({ rate: 18, ambiguous: false }))
  it('judges per piece: 2 pieces for Rs 5,000 total -> 5%', () =>
    expect(suggestGarmentRate(rs(5000), 2, NEW)).toEqual({ rate: 5, ambiguous: false }))
  it('2 pieces for Rs 6,000 total (Rs 3,000 each) -> 18%', () =>
    expect(suggestGarmentRate(rs(6000), 2, NEW)).toEqual({ rate: 18, ambiguous: false }))
  it('discounts can move a piece into a lower slab', () =>
    expect(suggestGarmentRate(rs(3000 - 500), 1, NEW).rate).toBe(5))
  it('old rule: Rs 1,000 limit, 12% above', () => {
    expect(suggestGarmentRate(rs(1050), 1, OLD)).toEqual({ rate: 5, ambiguous: false })
    expect(suggestGarmentRate(rs(1200), 1, OLD)).toEqual({ rate: 12, ambiguous: false })
  })
})

describe('unclearZone', () => {
  it('is Rs 2,625 to Rs 2,950 for the current rule', () =>
    expect(unclearZone(NEW)).toEqual({ fromPaise: rs(2625), toPaise: rs(2950) }))
})

describe('taxSummary', () => {
  it('groups by HSN and rate', () => {
    const line = (hsn: string, rate: number, taxable: number, gst: number) => ({
      hsn_code: hsn, gst_rate: rate, taxable_paise: taxable, gst_paise: gst,
      cgst_paise: Math.floor(gst / 2), sgst_paise: gst - Math.floor(gst / 2), igst_paise: 0,
    })
    const s = taxSummary([line('6205', 5, 1000, 50), line('6205', 5, 2000, 100), line('6109', 5, 500, 25), line('6205', 18, 3000, 540)])
    expect(s).toHaveLength(3)
    expect(s[0]).toMatchObject({ hsn: '6109', rate: 5, taxable: 500, gst: 25 })
    expect(s[1]).toMatchObject({ hsn: '6205', rate: 5, taxable: 3000, gst: 150, cgst: 75, sgst: 75 })
    expect(s[2]).toMatchObject({ hsn: '6205', rate: 18, taxable: 3000, gst: 540 })
  })
})

describe('share links', () => {
  it('UPI link has id, amount in rupees, INR', () => {
    const l = upiLink({ upiId: 'shop@upi', name: 'My Shop', amountPaise: 129900, note: 'S2627-000001' })
    expect(l).toContain('pa=shop@upi')
    expect(l).toContain('am=1299.00')
    expect(l).toContain('cu=INR')
    expect(l).toContain('pn=My%20Shop')
  })
  it('WhatsApp link uses the last 10 digits with +91', () => {
    expect(whatsappLink('+91 98765-43210', 'Hi')).toBe('https://wa.me/919876543210?text=Hi')
  })
  it('WhatsApp link without a phone opens the chooser', () => {
    expect(whatsappLink(null, 'Hi')).toBe('https://wa.me/?text=Hi')
  })
})

describe('shippingRate', () => {
  it('none: no GST on shipping', () => expect(shippingRate('none', 18, [5, 18], true)).toBe(0))
  it('fixed: the Settings rate', () => expect(shippingRate('fixed', 18, [5], true)).toBe(18))
  it('highest: the highest goods rate on the bill', () => expect(shippingRate('highest', 18, [5, 5, 18], true)).toBe(18))
  it('highest: all 5% goods -> 5%', () => expect(shippingRate('highest', 18, [5, 5], true)).toBe(5))
  it('highest with no lines is 0', () => expect(shippingRate('highest', 18, [], true)).toBe(0))
  it('composition shops charge no tax', () => expect(shippingRate('fixed', 18, [5], false)).toBe(0))
  it('shipping of Rs 100 at 18% splits into 84.75 + 15.25', () => {
    expect(splitInclusive(10000, 18)).toEqual({ taxable: 8475, gst: 1525 })
  })
})
