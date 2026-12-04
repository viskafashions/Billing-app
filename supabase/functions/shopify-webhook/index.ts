// Receives Shopify webhooks (new order, cancelled order). Turn "Verify JWT" OFF for this function:
// Shopify cannot send a Supabase login, so every request is checked by its Shopify signature instead.
import { db } from '../_shared/db.ts'
import { stateCodeFromAddress, verifyShopifyHmac } from '../_shared/pure.ts'

const reply = (text: string, status = 200) => new Response(text, { status })

Deno.serve(async (req) => {
  if (req.method !== 'POST') return reply('POST only', 405)

  // 1. Is it really from Shopify? (signature over the exact bytes received, made with the app's Client Secret)
  const raw = new Uint8Array(await req.arrayBuffer())
  const secret = Deno.env.get('SHOPIFY_CLIENT_SECRET') ?? ''
  if (!(await verifyShopifyHmac(secret, raw, req.headers.get('x-shopify-hmac-sha256')))) return reply('Bad signature', 401)

  // 2. From OUR store?
  const shop = (req.headers.get('x-shopify-shop-domain') ?? '').toLowerCase()
  const mine = (Deno.env.get('SHOPIFY_SHOP') ?? '').toLowerCase().replace(/^https?:\/\//, '')
  const mineFull = mine.includes('.') ? mine : `${mine}.myshopify.com`
  if (!mine || shop !== mineFull) return reply('Unknown shop', 401)

  const topic = req.headers.get('x-shopify-topic') ?? ''
  const webhookId = req.headers.get('x-shopify-webhook-id') ?? ''
  if (!webhookId) return reply('No webhook id', 400)

  let payload: Record<string, unknown>
  try { payload = JSON.parse(new TextDecoder().decode(raw)) } catch { return reply('Bad JSON', 400) }

  // 3. Already handled this exact delivery?
  const prev = await db.from('shopify_events').select('status').eq('webhook_id', webhookId).maybeSingle()
  if (prev.data && prev.data.status !== 'error') return reply('Already handled')

  await db.from('shopify_settings').update({ last_webhook_at: new Date().toISOString() }).eq('id', 1)

  try {
    if (topic === 'orders/create') {
      const addr = (payload.shipping_address ?? payload.billing_address) as Parameters<typeof stateCodeFromAddress>[0]
      const { data, error } = await db.rpc('shopify_import_order', {
        p_payload: payload, p_webhook_id: webhookId, p_state_code: stateCodeFromAddress(addr),
      })
      if (error) throw new Error(error.message)
      return reply(JSON.stringify(data))
    }
    if (topic === 'orders/cancelled') {
      const { data, error } = await db.rpc('shopify_cancel_order', {
        p_shopify_order_id: String(payload.id ?? ''), p_webhook_id: webhookId, p_name: (payload.name as string | undefined) ?? null,
      })
      if (error) throw new Error(error.message)
      return reply(JSON.stringify(data))
    }
    return reply('Ignored topic')
  } catch (e) {
    // Unexpected problem (for example the database was briefly unreachable): ask Shopify to send it again later.
    console.error('shopify-webhook failed', topic, webhookId, (e as Error).message)
    return reply('Temporary failure', 500)
  }
})
