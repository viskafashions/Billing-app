// Value refunded for a returned quantity of one bill line (GST included, after discounts).
// Partial returns are proportional; returning the LAST pieces takes exactly what is left,
// so several returns always add up to the line total, to the paisa. Mirrors create_return in SQL.
const divRound = (num: number, den: number) => Math.floor((2 * num + den) / (2 * den))

export function returnValue(
  lineTotalPaise: number,
  qtySold: number,
  alreadyReturnedQty: number,
  alreadyRefundedPaise: number,
  qty: number
): number {
  const left = qtySold - alreadyReturnedQty
  if (qty < 1 || qty > left) return 0
  if (qty === left) return lineTotalPaise - alreadyRefundedPaise
  return divRound(lineTotalPaise * qty, qtySold)
}
