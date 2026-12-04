// Pure helpers for the Shopify functions (no network, no database), so they can be tested.

// ---------- Webhook signature ----------
// Shopify signs the RAW body with the app's client secret (HMAC-SHA256) and sends it base64 in X-Shopify-Hmac-Sha256.
export async function hmacBase64(secret: string, body: BufferSource): Promise<string> {
  const enc = new TextEncoder()
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, body))
  let s = ''
  for (const b of sig) s += String.fromCharCode(b)
  return btoa(s)
}

export function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let d = 0
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return d === 0
}

export async function verifyShopifyHmac(secret: string, body: BufferSource, header: string | null): Promise<boolean> {
  if (!secret || !header) return false
  return safeEqual(await hmacBase64(secret, body), header.trim())
}

// ---------- Indian state -> GST state code ----------
const STATES: Array<[string, string]> = [
  ['01', 'Jammu and Kashmir'], ['02', 'Himachal Pradesh'], ['03', 'Punjab'], ['04', 'Chandigarh'],
  ['05', 'Uttarakhand'], ['06', 'Haryana'], ['07', 'Delhi'], ['08', 'Rajasthan'], ['09', 'Uttar Pradesh'],
  ['10', 'Bihar'], ['11', 'Sikkim'], ['12', 'Arunachal Pradesh'], ['13', 'Nagaland'], ['14', 'Manipur'],
  ['15', 'Mizoram'], ['16', 'Tripura'], ['17', 'Meghalaya'], ['18', 'Assam'], ['19', 'West Bengal'],
  ['20', 'Jharkhand'], ['21', 'Odisha'], ['22', 'Chhattisgarh'], ['23', 'Madhya Pradesh'], ['24', 'Gujarat'],
  ['26', 'Dadra and Nagar Haveli and Daman and Diu'], ['27', 'Maharashtra'], ['29', 'Karnataka'], ['30', 'Goa'],
  ['31', 'Lakshadweep'], ['32', 'Kerala'], ['33', 'Tamil Nadu'], ['34', 'Puducherry'],
  ['35', 'Andaman and Nicobar Islands'], ['36', 'Telangana'], ['37', 'Andhra Pradesh'], ['38', 'Ladakh'],
]
const ALIASES: Array<[string, string]> = [
  ['07', 'New Delhi'], ['07', 'NCT of Delhi'], ['07', 'Delhi NCR'], ['21', 'Orissa'], ['05', 'Uttaranchal'],
  ['34', 'Pondicherry'], ['01', 'Jammu & Kashmir'], ['35', 'Andaman & Nicobar'], ['35', 'Andaman and Nicobar'],
  ['26', 'Dadra and Nagar Haveli'], ['26', 'Daman and Diu'], ['26', 'Dadra & Nagar Haveli'],
  ['26', 'Daman & Diu'], ['26', 'Dadra and Nagar Haveli and Daman and Diu'],
  ['04', 'Chandigarh (UT)'], ['29', 'Bengaluru'], ['29', 'Bangalore'],
]
// Shopify's province codes for India (ISO 3166-2:IN)
const ISO: Record<string, string> = {
  AN: '35', AP: '37', AR: '12', AS: '18', BR: '10', CH: '04', CG: '22', CT: '22', DL: '07', DN: '26', DD: '26', DH: '26',
  GA: '30', GJ: '24', HP: '02', HR: '06', JH: '20', JK: '01', KA: '29', KL: '32', LA: '38', LD: '31', MH: '27',
  ML: '17', MN: '14', MP: '23', MZ: '15', NL: '13', OD: '21', OR: '21', PB: '03', PY: '34', RJ: '08', SK: '11',
  TG: '36', TS: '36', TN: '33', TR: '16', UP: '09', UK: '05', UT: '05', WB: '19',
}

export const norm = (s: string) =>
  s.toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]/g, '')

const BY_NAME: Record<string, string> = {}
for (const [c, n] of [...STATES, ...ALIASES]) BY_NAME[norm(n)] = c
const VALID_CODES = new Set(STATES.map(([c]) => c))

export type Addr = { province?: string | null; province_code?: string | null; zip?: string | null } | null | undefined

/** GST state code (like "27") for a Shopify shipping address, or null when it cannot be told. */
export function stateCodeFromAddress(a: Addr): string | null {
  if (!a) return null
  const byName = a.province ? BY_NAME[norm(a.province)] : undefined
  if (byName) return byName
  const iso = a.province_code ? ISO[a.province_code.trim().toUpperCase()] : undefined
  if (iso && VALID_CODES.has(iso)) return iso
  return null
}

// ---------- Money ----------
/** "1499.50" -> 149950 paise, without floating point. Returns null if it is not a plain amount. */
export function toPaise(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return 0
  const s = String(v).trim()
  const m = /^(-?)(\d+)(?:\.(\d{1,}))?$/.exec(s)
  if (!m) return null
  const frac = (m[3] ?? '').padEnd(2, '0')
  let paise = Number(m[2]) * 100 + Number(frac.slice(0, 2))
  if (frac.length > 2 && Number(frac[2]) >= 5) paise += 1
  return m[1] === '-' ? -paise : paise
}

/** Available quantity to show on Shopify: pieces on the shelf minus pieces held for orders, never below zero. */
export const availableQty = (stock: number, reserved: number) => Math.max(stock - reserved, 0)
