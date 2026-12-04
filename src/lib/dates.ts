// Dates are plain 'YYYY-MM-DD' text, always in Indian time (IST), so a bill made at 11:30 pm
// belongs to that day on every computer.

const pad = (n: number) => String(n).padStart(2, '0')

export function todayIST(now: Date = new Date()): string {
  const ist = new Date(now.getTime() + (5 * 60 + 30) * 60000)
  return `${ist.getUTCFullYear()}-${pad(ist.getUTCMonth() + 1)}-${pad(ist.getUTCDate())}`
}

const parse = (d: string) => {
  const [y, m, day] = d.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, day))
}
const fmt = (dt: Date) => `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`

export function addDays(d: string, n: number): string {
  const dt = parse(d)
  dt.setUTCDate(dt.getUTCDate() + n)
  return fmt(dt)
}

export function daysBetween(from: string, to: string): number {
  return Math.round((parse(to).getTime() - parse(from).getTime()) / 86400000)
}

export function isDate(s: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(s) && fmt(parse(s)) === s
}

/** First and last day of the month that contains `d`. */
export function monthRange(d: string): { from: string; to: string } {
  const [y, m] = d.split('-').map(Number)
  return { from: `${y}-${pad(m)}-01`, to: fmt(new Date(Date.UTC(y, m, 0))) }
}

export function prevMonthRange(d: string): { from: string; to: string } {
  const [y, m] = d.split('-').map(Number)
  return monthRange(fmt(new Date(Date.UTC(y, m - 2, 1))))
}

/** Indian financial year (1 April to 31 March) that contains `d`. */
export function fyRange(d: string): { from: string; to: string } {
  const [y, m] = d.split('-').map(Number)
  const start = m >= 4 ? y : y - 1
  return { from: `${start}-04-01`, to: `${start + 1}-03-31` }
}

export function showDate(d: string): string {
  const [y, m, day] = d.split('-')
  return `${day}-${m}-${y}`
}
