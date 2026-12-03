// Money is stored as integer paise. These helpers convert for display and input.
export function parseMoney(v: string | number): number | null {
  const n = Number(String(v).replace(/[₹,\s]/g, ''))
  return Number.isFinite(n) && String(v).trim() !== '' ? n : null
}
export const toPaise = (v: string | number): number => {
  const n = parseMoney(v)
  return n === null ? 0 : Math.round(n * 100)
}
export const toRupees = (paise: number): string => (paise / 100).toFixed(2)
export const formatINR = (paise: number): string =>
  '₹' + (paise / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
