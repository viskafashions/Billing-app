import { parseMoney } from './money'

export type Unit = 'rs' | 'pct'

export const CHANNELS: ReadonlyArray<readonly [string, string]> = [
  ['shop', 'Shop (counter)'],
  ['website', 'Website'],
  ['whatsapp', 'WhatsApp'],
  ['instagram', 'Instagram'],
  ['marketplace', 'Marketplace'],
]

export const PAY_MODES: ReadonlyArray<readonly [string, string]> = [
  ['cash', 'Cash'],
  ['upi', 'UPI'],
  ['card', 'Card'],
  ['credit', 'Credit (pay later)'],
]

// Discount in paise, from a typed value that is either rupees or a percentage of base.
// Never more than the base amount, never negative.
export function discountPaise(value: string, unit: Unit, basePaise: number): number {
  const n = parseMoney(value)
  if (n === null || n <= 0) return 0
  const d = unit === 'pct' ? Math.round((basePaise * n) / 100) : Math.round(n * 100)
  return Math.max(0, Math.min(d, basePaise))
}
