// Actions behind the "Shopify" page in the app, plus the stock push that runs every minute.
// Turn "Verify JWT" OFF for this function: it checks for itself that the caller is the signed-in OWNER,
// or that the request carries the SYNC_SECRET (the scheduled job; it may only run "process").
import { db, fetchAll } from '../_shared/db.ts'
import { gql, getToken } from '../_shared/shopify.ts'
import { availableQty, safeEqual, toPaise } from '../_shared/pure.ts'

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-sync-secret',
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })

type Settings = { enabled: boolean; location_id: string | null }
type SVariant = { id: string; sku: string; inventoryItem: { id: string; tracked: boolean } | null }

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors })
  if (req.method !== 'POST') return json({ ok: false, error: 'POST only' }, 405)

  // ----- who is calling? -----
  const body = await req.json().catch(() => ({})) as { action?: string; cursor?: string | null; mode?: string }
  const action = body.action ?? ''
  const secret = Deno.env.get('SYNC_SECRET') ?? ''
  const given = req.headers.get('x-sync-secret') ?? ''
  const isCron = !!secret && !!given && safeEqual(given, secret)
  let isOwner = false
  let why = 'no login token was sent'
  if (!isCron) {
    const jwt = (req.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '')
    if (jwt) {
      const { data, error } = await db.auth.getUser(jwt)
      const uid = data?.user?.id
      if (!uid) why = `the login token was not accepted (${error?.message ?? 'unknown'})`
      else {
        const p = await db.from('profiles').select('role').eq('id', uid).maybeSingle()
        isOwner = p.data?.role === 'owner'
        why = isOwner ? '' : p.error ? `could not read your profile (${p.error.message})` : `your role is "${p.data?.role ?? 'not found'}", not owner`
      }
    }
  }
  if (!isOwner && !(isCron && action === 'process')) return json({ ok: false, error: `Not allowed: ${why}` }, 401)

  try {
    switch (action) {
      case 'check': return json(await check())
      case 'match': return json(await match())
      case 'register-webhooks': return json(await registerWebhooks())
      case 'push-all': return json(await pushAll())
      case 'process': return json(await processQueue())
      case 'pull-stock': return json(await pullStock(body.mode === 'overwrite'))
      case 'import-history': return json(await importHistory(body.cursor ?? null))
      default: return json({ ok: false, error: 'Unknown action' })
    }
  } catch (e) {
    const msg = (e as Error).message
    await db.from('shopify_settings').update({ last_error: msg.slice(0, 500) }).eq('id', 1)
    return json({ ok: false, error: msg })
  }
})

async function settings(): Promise<Settings> {
  const { data, error } = await db.from('shopify_settings').select('enabled, location_id').eq('id', 1).single()
  if (error) throw new Error(`Run migration 0009 first (${error.message})`)
  return data as Settings
}

// ---------- 1. Is the connection working? ----------
async function check() {
  const { scope } = await getToken()
  const d = await gql<{
    shop: { name: string; myshopifyDomain: string; currencyCode: string }
    locations: { nodes: { id: string; name: string; isActive: boolean }[] }
  }>(`{ shop { name myshopifyDomain currencyCode } locations(first: 20) { nodes { id name isActive } } }`)
  const active = d.locations.nodes.filter((l) => l.isActive)
  const st = await settings()
  let locationId = st.location_id
  if (locationId && !active.some((l) => l.id === locationId)) {
    locationId = null // the chosen location was deleted or switched off in Shopify
    await db.from('shopify_settings').update({ location_id: null }).eq('id', 1)
  }
  if (!locationId && active.length === 1) {
    locationId = active[0].id
    await db.from('shopify_settings').update({ location_id: locationId, last_error: null }).eq('id', 1)
  }
  const have = scope.split(',').map((s) => s.trim())
  // Shopify lists only the stronger permission: write_x already includes read_x.
  for (const w of [...have]) if (w.startsWith('write_')) have.push('read_' + w.slice(6))
  const needed = ['read_orders', 'read_products', 'read_inventory', 'write_inventory', 'read_locations']
  return {
    ok: true, shop: d.shop.name, domain: d.shop.myshopifyDomain, currency: d.shop.currencyCode,
    scopes: have, missingScopes: needed.filter((s) => !have.includes(s)),
    locations: active, locationId,
    note: !locationId && active.length > 1
      ? 'You have more than one Shopify location. Pick the one where your stock is kept and run this in the Supabase SQL Editor (put the id inside the quotes): update public.shopify_settings set location_id = \'ID-HERE\' where id = 1;   Your locations: ' +
        active.map((l) => `${l.name} = ${l.id}`).join('  |  ')
      : undefined,
  }
}

// ---------- 2. Match our products to Shopify by SKU ----------
async function match() {
  const theirs: SVariant[] = []
  let after: string | null = null
  for (let page = 0; page < 200; page++) {
    const d: { productVariants: { nodes: SVariant[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } } } = await gql(
      `query($after: String) { productVariants(first: 200, after: $after) { nodes { id sku inventoryItem { id tracked } } pageInfo { hasNextPage endCursor } } }`,
      { after },
    )
    theirs.push(...d.productVariants.nodes)
    if (!d.productVariants.pageInfo.hasNextPage) break
    after = d.productVariants.pageInfo.endCursor
  }

  const ours = (await fetchAll<{ id: string; sku: string; active: boolean; is_service: boolean }>('variants', 'id, sku, active, is_service', 'id')).filter((v) => !v.is_service)
  const shopBySku = new Map<string, SVariant[]>()
  let noSku = 0
  for (const v of theirs) {
    const k = (v.sku ?? '').trim().toLowerCase()
    if (!k) { noSku++; continue }
    shopBySku.set(k, [...(shopBySku.get(k) ?? []), v])
  }

  const rows: { variant_id: string; shopify_variant_id: string; inventory_item_id: string; tracked: boolean }[] = []
  const unmatchedInApp: string[] = []
  const duplicates: string[] = []
  const untracked: string[] = []
  const ourSkus = new Set<string>()
  for (const v of ours) {
    const k = v.sku.trim().toLowerCase()
    ourSkus.add(k)
    if (!v.active) continue
    const hit = shopBySku.get(k)
    if (!hit) { unmatchedInApp.push(v.sku); continue }
    if (hit.length > 1) { duplicates.push(v.sku); continue }
    const s = hit[0]
    if (!s.inventoryItem) { unmatchedInApp.push(v.sku); continue }
    if (!s.inventoryItem.tracked) untracked.push(v.sku)
    rows.push({ variant_id: v.id, shopify_variant_id: s.id, inventory_item_id: s.inventoryItem.id, tracked: s.inventoryItem.tracked })
  }
  const unmatchedInShopify = [...shopBySku.entries()].filter(([k]) => !ourSkus.has(k)).map(([, v]) => v[0].sku)

  for (let i = 0; i < rows.length; i += 200) {
    const { error } = await db.from('shopify_variant_map').upsert(rows.slice(i, i + 200), { onConflict: 'variant_id' })
    if (error) throw new Error(error.message)
  }
  // forget old matches that no longer hold
  const keep = new Set(rows.map((r) => r.variant_id))
  const old = await fetchAll<{ variant_id: string }>('shopify_variant_map', 'variant_id', 'variant_id')
  const stale = old.map((o) => o.variant_id).filter((id) => !keep.has(id))
  for (let i = 0; i < stale.length; i += 200) await db.from('shopify_variant_map').delete().in('variant_id', stale.slice(i, i + 200))

  const report = {
    at: new Date().toISOString(), matched: rows.length, shopify_variants: theirs.length, shopify_without_sku: noSku,
    unmatched_in_app: unmatchedInApp.slice(0, 200), unmatched_in_app_count: unmatchedInApp.length,
    unmatched_in_shopify: unmatchedInShopify.slice(0, 200), unmatched_in_shopify_count: unmatchedInShopify.length,
    duplicates: duplicates.slice(0, 200), untracked: untracked.slice(0, 200), untracked_count: untracked.length,
  }
  await db.from('shopify_settings').update({ last_match_at: report.at, match_report: report, last_error: null }).eq('id', 1)
  return { ok: true, ...report }
}

// ---------- 3. Ask Shopify to send us new and cancelled orders ----------
async function registerWebhooks() {
  const url = `${Deno.env.get('SUPABASE_URL')}/functions/v1/shopify-webhook`
  const existing = await gql<{
    webhookSubscriptions: { nodes: { id: string; topic: string; endpoint: { callbackUrl?: string } | null }[] }
  }>(`{ webhookSubscriptions(first: 100) { nodes { id topic endpoint { __typename ... on WebhookHttpEndpoint { callbackUrl } } } } }`)
  const result: Record<string, string> = {}
  for (const topic of ['ORDERS_CREATE', 'ORDERS_CANCELLED']) {
    if (existing.webhookSubscriptions.nodes.some((n) => n.topic === topic && n.endpoint?.callbackUrl === url)) {
      result[topic] = 'already registered'
      continue
    }
    const d = await gql<{ webhookSubscriptionCreate: { webhookSubscription: { id: string } | null; userErrors: { message: string }[] } }>(
      `mutation($topic: WebhookSubscriptionTopic!, $sub: WebhookSubscriptionInput!) {
         webhookSubscriptionCreate(topic: $topic, webhookSubscription: $sub) { webhookSubscription { id } userErrors { field message } }
       }`,
      { topic, sub: { callbackUrl: url, format: 'JSON' } },
    )
    const errs = d.webhookSubscriptionCreate.userErrors
    if (errs.length) throw new Error(`${topic}: ${errs.map((e) => e.message).join('; ')}`)
    result[topic] = 'registered'
  }
  return { ok: true, url, result }
}

// ---------- 4. Send every matched product's stock to Shopify ----------
async function pushAll() {
  const map = await fetchAll<{ variant_id: string }>('shopify_variant_map', 'variant_id', 'variant_id')
  for (let i = 0; i < map.length; i += 200) {
    const { error } = await db.from('shopify_stock_queue').upsert(
      map.slice(i, i + 200).map((m) => ({ variant_id: m.variant_id, queued_at: new Date().toISOString(), attempts: 0, last_error: null })),
      { onConflict: 'variant_id' },
    )
    if (error) throw new Error(error.message)
  }
  let processed = 0, failed = 0
  for (let round = 0; round < 20; round++) {
    const r = await processQueue()
    if (!r.ok || r.processed === 0 && r.failed === 0) break
    processed += r.processed ?? 0
    failed += r.failed ?? 0
  }
  return { ok: true, queued: map.length, processed, failed }
}

// ---------- 5. Push queued stock changes ----------
type Qty = { variant_id: string; inventoryItemId: string; locationId: string; quantity: number }

async function setQuantities(items: Qty[]): Promise<string[]> {
  const d = await gql<{ inventorySetQuantities: { userErrors: { message: string; code?: string }[] } }>(
    `mutation SetQty($input: InventorySetQuantitiesInput!, $key: String!) {
       inventorySetQuantities(input: $input) @idempotent(key: $key) { userErrors { field message code } }
     }`,
    {
      key: crypto.randomUUID(),
      input: {
        name: 'available', reason: 'correction',
        quantities: items.map((i) => ({ inventoryItemId: i.inventoryItemId, locationId: i.locationId, quantity: i.quantity, changeFromQuantity: null })),
      },
    },
  )
  return d.inventorySetQuantities.userErrors.map((e) => e.message)
}

async function processQueue(): Promise<{ ok: boolean; processed: number; failed: number; skipped?: string; errors?: string[] }> {
  const st = await settings()
  if (!st.enabled) return { ok: true, processed: 0, failed: 0, skipped: 'Stock sync is switched off' }
  if (!st.location_id) throw new Error('No Shopify location chosen yet. Use "Check connection" first.')

  const batchStart = new Date().toISOString()
  const q = await db.from('shopify_stock_queue').select('variant_id').lt('attempts', 5).order('queued_at').limit(100)
  if (q.error) throw new Error(q.error.message)
  const ids = (q.data ?? []).map((r) => r.variant_id as string)
  if (ids.length === 0) return { ok: true, processed: 0, failed: 0 }

  const [vs, maps] = await Promise.all([
    db.from('variants').select('id, stock, reserved').in('id', ids),
    db.from('shopify_variant_map').select('variant_id, inventory_item_id, tracked').in('variant_id', ids),
  ])
  if (vs.error || maps.error) throw new Error((vs.error ?? maps.error)!.message)
  const stock = new Map((vs.data ?? []).map((v) => [v.id as string, availableQty(v.stock as number, v.reserved as number)]))
  const items: Qty[] = []
  const drop: string[] = [] // not matched or not tracked on Shopify: nothing to push
  for (const id of ids) {
    const m = (maps.data ?? []).find((x) => x.variant_id === id)
    if (!m || !m.tracked || !stock.has(id)) { drop.push(id); continue }
    items.push({ variant_id: id, inventoryItemId: m.inventory_item_id as string, locationId: st.location_id, quantity: stock.get(id)! })
  }

  const okIds: string[] = []
  const errors: string[] = []
  let errs = items.length ? await setQuantities(items) : []
  if (errs.length === 0) okIds.push(...items.map((i) => i.variant_id))
  else if (items.length === 1) { errors.push(errs[0]); await markFailed([items[0].variant_id], errs[0]) }
  else {
    // one bad item must not block the others: try them one by one
    for (const it of items) {
      errs = await setQuantities([it])
      if (errs.length === 0) okIds.push(it.variant_id)
      else { errors.push(`${it.variant_id}: ${errs[0]}`); await markFailed([it.variant_id], errs[0]) }
    }
  }

  const now = new Date().toISOString()
  if (okIds.length) {
    await Promise.all(okIds.map((id) =>
      db.from('shopify_variant_map').update({ last_pushed_qty: stock.get(id), last_pushed_at: now }).eq('variant_id', id)))
    await db.from('shopify_stock_queue').delete().in('variant_id', [...okIds, ...drop]).lte('queued_at', batchStart)
  } else if (drop.length) {
    await db.from('shopify_stock_queue').delete().in('variant_id', drop).lte('queued_at', batchStart)
  }
  await db.from('shopify_settings').update({ last_sync_at: now, last_error: errors.length ? errors[0].slice(0, 500) : null }).eq('id', 1)
  return { ok: true, processed: okIds.length, failed: errors.length, errors: errors.slice(0, 5) }
}

async function markFailed(ids: string[], message: string) {
  for (const id of ids) {
    const cur = await db.from('shopify_stock_queue').select('attempts').eq('variant_id', id).maybeSingle()
    await db.from('shopify_stock_queue').update({ attempts: ((cur.data?.attempts as number | undefined) ?? 0) + 1, last_error: message.slice(0, 300) }).eq('variant_id', id)
  }
}


// ---------- 5. Copy PAST orders into the read-only history (no stock, invoices or reports are touched) ----------
type GOrder = {
  legacyResourceId: string; name: string; createdAt: string; cancelledAt: string | null
  displayFinancialStatus: string | null; displayFulfillmentStatus: string | null; currencyCode: string
  email: string | null; phone: string | null; paymentGatewayNames: string[]; test: boolean
  totalPriceSet: { shopMoney: { amount: string } }; totalDiscountsSet: { shopMoney: { amount: string } }
  totalShippingPriceSet: { shopMoney: { amount: string } }
  shippingAddress: { name: string | null; phone: string | null; city: string | null; province: string | null; zip: string | null } | null
  billingAddress: { name: string | null; phone: string | null; city: string | null; province: string | null; zip: string | null } | null
  lineItems: { nodes: { title: string; variantTitle: string | null; sku: string | null; quantity: number; originalUnitPriceSet: { shopMoney: { amount: string } } }[] }
}

const HISTORY_QUERY = `query($after: String) {
  orders(first: 10, after: $after, sortKey: CREATED_AT) {
    nodes {
      legacyResourceId name createdAt cancelledAt displayFinancialStatus displayFulfillmentStatus currencyCode email phone
      paymentGatewayNames test
      totalPriceSet { shopMoney { amount } } totalDiscountsSet { shopMoney { amount } } totalShippingPriceSet { shopMoney { amount } }
      shippingAddress { name phone city province zip }
      billingAddress { name phone city province zip }
      lineItems(first: 30) { nodes { title variantTitle sku quantity originalUnitPriceSet { shopMoney { amount } } } }
    }
    pageInfo { hasNextPage endCursor }
  }
}`

async function importHistory(cursor: string | null) {
  const { scope } = await getToken()
  const allHistory = scope.split(',').map((x) => x.trim()).includes('read_all_orders')
  const started = Date.now()
  let after = cursor
  let imported = 0
  let done = false
  while (Date.now() - started < 90_000) {
    let d: { orders: { nodes: GOrder[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } } } | null = null
    for (let t = 0; t < 6; t++) {
      try { d = await gql(HISTORY_QUERY, { after }); break } catch (e) {
        if (/throttl/i.test((e as Error).message) && t < 5) { await new Promise((r) => setTimeout(r, 2500)); continue }
        throw e
      }
    }
    if (!d) throw new Error('Shopify kept saying "too many requests". Press the button again in a minute.')
    const rows = d.orders.nodes.map((o) => {
      const sa = o.shippingAddress ?? o.billingAddress
      const phone = (sa?.phone ?? o.phone ?? o.billingAddress?.phone ?? '').replace(/\D/g, '')
      const cname = sa?.name || o.billingAddress?.name || null
      return {
        shopify_order_id: o.legacyResourceId, name: o.name, ordered_at: o.createdAt, cancelled_at: o.cancelledAt,
        customer_name: cname, phone: phone ? phone.slice(-10) : null, email: o.email ?? null,
        city: sa?.city ?? null, state: sa?.province ?? null, pincode: sa?.zip ?? null,
        total_paise: toPaise(o.totalPriceSet.shopMoney.amount) ?? 0,
        discount_paise: toPaise(o.totalDiscountsSet.shopMoney.amount) ?? 0,
        shipping_paise: toPaise(o.totalShippingPriceSet.shopMoney.amount) ?? 0,
        currency: o.currencyCode, payment_status: o.displayFinancialStatus, fulfillment_status: o.displayFulfillmentStatus,
        gateway: (o.paymentGatewayNames ?? []).join(', ') || null, is_test: !!o.test,
        items: o.lineItems.nodes.map((li) => ({
          title: li.title, variant: li.variantTitle, sku: li.sku, qty: li.quantity,
          price_paise: toPaise(li.originalUnitPriceSet.shopMoney.amount) ?? 0,
        })),
      }
    })
    if (rows.length) {
      const { error } = await db.from('shopify_order_history').upsert(rows, { onConflict: 'shopify_order_id' })
      if (error) throw new Error(`Could not save past orders: ${error.message}. Has migration 0010 been run?`)
      imported += rows.length
    }
    after = d.orders.pageInfo.endCursor
    if (!d.orders.pageInfo.hasNextPage) { done = true; break }
  }
  return {
    ok: true, done, cursor: done ? null : after, imported,
    note: allHistory ? undefined
      : 'Only orders from the last 60 days are visible to the app. To get older ones, add the permission read_all_orders to the app in Shopify, release a new version, approve it on the store, and run this again.',
  }
}


// ---------- One-time: copy Shopify's stock into the app as opening stock (only items that are at 0 here) ----------
async function pullStock(overwrite: boolean) {
  const st = await settings()
  if (!st.location_id) throw new Error('No Shopify location chosen yet. Press "1. Check connection" first.')
  const maps = await fetchAll<{ variant_id: string; inventory_item_id: string }>('shopify_variant_map', 'variant_id, inventory_item_id', 'variant_id')
  if (maps.length === 0) throw new Error('No products are matched yet. Press "2. Match products by SKU" first.')
  if (overwrite && st.enabled) throw new Error('Switch automatic stock sync OFF first. Otherwise the app and Shopify would keep overwriting each other.')

  const level = new Map<string, number>() // inventory item id -> available at our location
  let after: string | null = null
  for (let page = 0; page < 500; page++) {
    const d: { location: { inventoryLevels: { nodes: { item: { id: string }; quantities: { name: string; quantity: number }[] }[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } } } | null } = await gql(
      `query($id: ID!, $after: String) { location(id: $id) { inventoryLevels(first: 100, after: $after) {
         nodes { item { id } quantities(names: ["available"]) { name quantity } } pageInfo { hasNextPage endCursor } } } }`,
      { id: st.location_id, after },
    )
    if (!d.location) throw new Error('Shopify does not know the chosen location. Press "1. Check connection" and set the right one.')
    for (const n of d.location.inventoryLevels.nodes) level.set(n.item.id, n.quantities.find((q) => q.name === 'available')?.quantity ?? 0)
    if (!d.location.inventoryLevels.pageInfo.hasNextPage) break
    after = d.location.inventoryLevels.pageInfo.endCursor
  }

  const rows: { variant_id: string; available: number }[] = []
  let noLevel = 0
  for (const m of maps) {
    const q = level.get(m.inventory_item_id)
    if (q === undefined) { noLevel++; continue }
    rows.push({ variant_id: m.variant_id, available: q })
  }
  let filled = 0, changed = 0
  for (let i = 0; i < rows.length; i += 200) {
    const { data, error } = await db.rpc('shopify_sync_stock_from', { p_rows: rows.slice(i, i + 200), p_overwrite: overwrite })
    if (error) throw new Error(`${error.message}. Has migration 0013 been run?`)
    const r = data as { filled: number; changed: number }
    filled += r.filled; changed += r.changed
  }
  return { ok: true, mode: overwrite ? 'overwrite' : 'fill', filled, changed, checked: rows.length, not_stocked_at_location: noLevel, matched: maps.length }
}
