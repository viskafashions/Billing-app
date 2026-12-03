import { useEffect, useRef } from 'react'
import JsBarcode from 'jsbarcode'

export default function BarcodeSvg({ value, height = 28 }: { value: string; height?: number }) {
  const ref = useRef<SVGSVGElement>(null)
  useEffect(() => {
    if (!ref.current) return
    try {
      JsBarcode(ref.current, value, {
        format: 'CODE128', width: 1, height, fontSize: 9, margin: 0, displayValue: true,
      })
    } catch {
      /* invalid barcode text: leave blank */
    }
  }, [value, height])
  return <svg ref={ref} />
}
