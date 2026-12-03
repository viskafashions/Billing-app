import { useEffect, useState } from 'react'
import QRCode from 'qrcode'

export default function UpiQr({ link, size = 160 }: { link: string; size?: number }) {
  const [src, setSrc] = useState('')
  useEffect(() => {
    let alive = true
    QRCode.toDataURL(link, { width: size * 2, margin: 1 })
      .then((s) => alive && setSrc(s))
      .catch(() => alive && setSrc(''))
    return () => { alive = false }
  }, [link, size])
  if (!src) return null
  return <img src={src} width={size} height={size} alt="UPI QR code" />
}
