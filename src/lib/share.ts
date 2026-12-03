/** UPI payment link for a QR code. Amount in paise. */
export function upiLink(o: { upiId: string; name: string; amountPaise: number; note: string }): string {
  return (
    `upi://pay?pa=${o.upiId.trim()}&pn=${encodeURIComponent(o.name.trim())}` +
    `&am=${(o.amountPaise / 100).toFixed(2)}&cu=INR&tn=${encodeURIComponent(o.note)}`
  )
}

/** WhatsApp link: opens a chat with the customer (10-digit Indian number) with the text filled in. */
export function whatsappLink(phone: string | null, text: string): string {
  const digits = (phone ?? '').replace(/\D/g, '').slice(-10)
  const base = digits.length === 10 ? `https://wa.me/91${digits}` : 'https://wa.me/'
  return `${base}?text=${encodeURIComponent(text)}`
}
