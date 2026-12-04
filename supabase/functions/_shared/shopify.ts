// Talking to Shopify. Secrets come from Supabase function secrets: SHOPIFY_SHOP, SHOPIFY_CLIENT_ID, SHOPIFY_CLIENT_SECRET.

const API_VERSION = Deno.env.get('SHOPIFY_API_VERSION') ?? '2026-07'

export function shopHost(): string {
  const raw = (Deno.env.get('SHOPIFY_SHOP') ?? '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '')
  if (!raw) throw new Error('SHOPIFY_SHOP secret is not set')
  return raw.includes('.') ? raw : `${raw}.myshopify.com`
}

let cached: { token: string; scope: string; exp: number } | null = null

/** Short-lived (24 hour) access token for your own store, from the app's Client ID and Secret. */
export async function getToken(): Promise<{ token: string; scope: string }> {
  if (cached && cached.exp > Date.now() + 60_000) return cached
  const id = Deno.env.get('SHOPIFY_CLIENT_ID')
  const secret = Deno.env.get('SHOPIFY_CLIENT_SECRET')
  if (!id || !secret) throw new Error('SHOPIFY_CLIENT_ID or SHOPIFY_CLIENT_SECRET secret is not set')
  const res = await fetch(`https://${shopHost()}/admin/oauth/access_token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'client_credentials', client_id: id, client_secret: secret }),
  })
  const text = await res.text()
  if (!res.ok) {
    const hint = text.includes('shop_not_permitted')
      ? ' (the app and the store must belong to the same Shopify organization)'
      : ''
    throw new Error(`Shopify refused the token request (${res.status})${hint}: ${text.slice(0, 300)}`)
  }
  const j = JSON.parse(text) as { access_token: string; scope?: string; expires_in?: number }
  cached = { token: j.access_token, scope: j.scope ?? '', exp: Date.now() + (j.expires_in ?? 86399) * 1000 }
  return cached
}

export async function gql<T = Record<string, unknown>>(query: string, variables: Record<string, unknown> = {}): Promise<T> {
  const { token } = await getToken()
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(`https://${shopHost()}/admin/api/${API_VERSION}/graphql.json`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Shopify-Access-Token': token },
      body: JSON.stringify({ query, variables }),
    })
    if ((res.status === 429 || res.status >= 500) && attempt < 2) {
      await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)))
      continue
    }
    const text = await res.text()
    if (!res.ok) throw new Error(`Shopify error ${res.status}: ${text.slice(0, 300)}`)
    const j = JSON.parse(text) as { data?: T; errors?: unknown }
    if (j.errors) throw new Error(`Shopify said: ${JSON.stringify(j.errors).slice(0, 500)}`)
    return j.data as T
  }
}
