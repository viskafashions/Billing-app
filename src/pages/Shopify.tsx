import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { STATES } from '../lib/states'
import { inputCls } from '../components/Field'

type Settings = {
  enabled: boolean; location_id: string | null; last_webhook_at: string | null; last_match_at: string | null
  last_sync_at: string | null; last_error: string | null; match_report: MatchReport | null
}
type MatchReport = {
  at: string; matched: number; shopify_variants: number; shopify_without_sku: number
  unmatched_in_app: string[]; unmatched_in_app_count: number
  unmatched_in_shopify: string[]; unmatched_in_shopify_count: number
  duplicates: string[]; untracked: string[]; untracked_count: number
}
type EventRow = {
  webhook_id: string; topic: string; shopify_order_name: string | null; status: 'ok' | 'error' | 'ignored' | 'attention'
  message: string | null; received_at: string; payload: { _state_code?: string | null; shipping_address?: { province?: string } } | null
}
type Reply = Record<string, unknown> & { ok?: boolean; error?: string }

const when = (t: string | null) => (t ? new Date(t).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }) : 'never')
const BADGE: Record<string, string> = {
  ok: 'bg-green-100 text-green-800', error: 'bg-red-100 text-red-800',
  attention: 'bg-amber-100 text-amber-900', ignored: 'bg-gray-100 text-gray-700',
}

export default function Shopify() {
  const [tab, setTab] = useState<'setup' | 'messages'>('setup')
  const [hiddenErr, setHiddenErr] = useState<string>(() => { try { return localStorage.getItem('shopifyHiddenError') ?? '' } catch { return '' } })
  const hideErr = (t: string) => { setHiddenErr(t); try { localStorage.setItem('shopifyHiddenError', t) } catch { /* ignore */ } }
  const [st, setSt] = useState<Settings | null>(null)
  const [mapped, setMapped] = useState(0)
  const [queued, setQueued] = useState(0)
  const [events, setEvents] = useState<EventRow[]>([])
  const [loadErr, setLoadErr] = useState('')
  const [busy, setBusy] = useState('')
  const [result, setResult] = useState<{ action: string; reply: Reply } | null>(null)
  const [retryOpen, setRetryOpen] = useState<string | null>(null)
  const [rPhone, setRPhone] = useState('')
  const [rState, setRState] = useState('')
  const [retryMsg, setRetryMsg] = useState('')

  const load = useCallback(async () => {
    const [a, b, c, d] = await Promise.all([
      supabase.from('shopify_settings').select('*').eq('id', 1).maybeSingle(),
      supabase.from('shopify_variant_map').select('variant_id', { count: 'exact', head: true }),
      supabase.from('shopify_stock_queue').select('variant_id', { count: 'exact', head: true }),
      supabase.from('shopify_events')
        .select('webhook_id, topic, shopify_order_name, status, message, received_at, payload')
        .order('received_at', { ascending: false }).limit(50),
    ])
    const err = a.error ?? b.error ?? c.error ?? d.error
    if (err) { setLoadErr(`${err.message}. Has migration 0009 been run in Supabase?`); return }
    setLoadErr('')
    setSt(a.data as Settings | null)
    setMapped(b.count ?? 0)
    setQueued(c.count ?? 0)
    setEvents((d.data ?? []) as EventRow[])
  }, [])
  useEffect(() => { load() }, [load])

  const run = async (action: string, extra: Record<string, unknown> = {}) => {
    setBusy(action); setResult(null)
    const { data, error } = await supabase.functions.invoke('shopify-sync', { body: { action, ...extra } })
    setBusy('')
    if (error) {
      let detail = ''
      try {
        const ctx = (error as { context?: Response }).context
        if (ctx && typeof ctx.text === 'function') detail = `[HTTP ${ctx.status}] ${(await ctx.text()).slice(0, 400)}`
      } catch { /* ignore */ }
      setResult({ action, reply: { ok: false, error: `${error.message}${detail ? ' ' + detail : ''}. If this says 404 or NOT_FOUND, deploy shopify-sync (SHOPIFY-SETUP.md part C).` } })
    } else {
      setResult({ action, reply: (data ?? { ok: false, error: 'No answer' }) as Reply })
    }
    load()
  }

  const toggle = async () => {
    if (!st) return
    if (!st.enabled) {
      if (mapped === 0) { alert('Match your products first (button 2). Nothing is matched yet.'); return }
      if (!st.location_id) { alert('Run "Check connection" first so a Shopify location is chosen.'); return }
      if (!window.confirm(
        'Turn ON stock sync?\n\nFrom now on, Shopify will show the stock of THIS app (pieces in stock minus pieces held for orders). ' +
        'Make sure the stock numbers in this app are correct first.'
      )) return
    }
    const { error } = await supabase.from('shopify_settings').update({ enabled: !st.enabled }).eq('id', 1)
    if (error) alert(error.message)
    load()
  }

  const retry = async (e: EventRow) => {
    setRetryMsg('')
    const { data, error } = await supabase.rpc('shopify_retry_event', {
      p_webhook_id: e.webhook_id, p_phone: rPhone.trim() || null, p_state_code: rState || null,
    })
    if (error) return setRetryMsg(error.message)
    const r = data as { ok: boolean; error?: string; order_no?: string }
    setRetryMsg(r.ok ? `Imported as ${r.order_no ?? 'an order'}.` : `Still failing: ${r.error}`)
    if (r.ok) { setRetryOpen(null); setRPhone(''); setRState('') }
    load()
  }

  const needs = events.filter((e) => e.status === 'error' || e.status === 'attention').length
  const rep = st?.match_report ?? null

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-xl font-semibold">Shopify</h1>
        <button onClick={load} className="rounded border px-3 py-1 text-sm">Refresh</button>
      </div>
      <p className="text-sm text-gray-600">
        New Shopify orders appear in <Link to="/orders" className="underline">Online orders</Link> by themselves and hold stock.
        Stock you sell in the shop is sent to Shopify within about a minute. Setup steps are in SHOPIFY-SETUP.md.
      </p>

      {loadErr && <p className="rounded bg-red-50 p-3 text-sm text-red-700">{loadErr}</p>}

      {st && (
        <>
          <section className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <Tile label="Stock sync" value={st.enabled ? 'ON' : 'OFF'} tone={st.enabled ? 'good' : 'warn'} />
            <Tile label="Products matched" value={String(mapped)} sub="by SKU" />
            <Tile label="Waiting to send" value={String(queued)} sub="stock changes" tone={queued > 20 ? 'warn' : undefined} />
            <Tile label="Needs attention" value={String(needs)} tone={needs > 0 ? 'warn' : 'good'} sub="orders in the list below" />
          </section>
          <p className="text-xs text-gray-500">
            Last order received: {when(st.last_webhook_at)} · last stock sent: {when(st.last_sync_at)} · last SKU match: {when(st.last_match_at)}
          </p>
          <div className="flex gap-2 border-b text-sm">
            <button onClick={() => setTab('setup')} className={'px-3 py-2 ' + (tab === 'setup' ? 'border-b-2 border-gray-900 font-medium' : 'text-gray-600')}>Setup and stock</button>
            <button onClick={() => setTab('messages')} className={'px-3 py-2 ' + (tab === 'messages' ? 'border-b-2 border-gray-900 font-medium' : 'text-gray-600')}>
              Messages and problems
              {needs + (st.last_error && st.last_error !== hiddenErr ? 1 : 0) > 0 && <span className="ml-2 rounded bg-amber-100 px-2 py-0.5 text-xs text-amber-900">{needs + (st.last_error && st.last_error !== hiddenErr ? 1 : 0)}</span>}
            </button>
          </div>

          {tab === 'setup' && (<>
          <section className="space-y-2 rounded border bg-white p-3">
            <h2 className="font-medium">Setup and tools</h2>
            <p className="text-xs text-gray-500">Do 1, 2 and 3 once (and 2 again whenever you add products). Then switch stock sync on and press 4.</p>
            <div className="flex flex-wrap gap-2 text-sm">
              <Btn n="1. Check connection" a="check" busy={busy} run={run} />
              <Btn n="2. Match products by SKU" a="match" busy={busy} run={run} />
              <Btn n="3. Register order webhooks" a="register-webhooks" busy={busy} run={run} />
              <button onClick={toggle} className={'rounded px-3 py-2 ' + (st.enabled ? 'border border-red-300 text-red-700' : 'bg-gray-900 text-white')}>
                {st.enabled ? 'Switch stock sync OFF' : 'Switch stock sync ON'}
              </button>
              <Btn n="4. Send all stock to Shopify now" a="push-all" busy={busy} run={run} disabled={!st.enabled} />
              <Btn n="Send waiting changes now" a="process" busy={busy} run={run} disabled={!st.enabled} />
              <Link to="/shopify/history" className="rounded border px-3 py-2">Past Shopify orders</Link>
            </div>
            {busy && <p className="text-sm text-gray-600">Working... this can take up to a minute.</p>}
            {result && <ResultBox action={result.action} reply={result.reply} />}
          </section>

          <section className="space-y-3 rounded border bg-white p-3">
            <h2 className="font-medium">Stock sync with Shopify</h2>
            <p className="text-xs text-gray-500">
              Automatic sync is <b>{st.enabled ? 'ON' : 'OFF'}</b> (switch above). {mapped} products are matched by SKU. Do "2. Match" first.
            </p>
            <div className="grid gap-3 md:grid-cols-2">
              <div className="space-y-2 rounded border p-3 text-sm">
                <p className="font-medium">Shopify's stock into this app</p>
                <p className="text-xs text-gray-600">Use this when Shopify has the right stock numbers and this app does not (for example right after importing products).</p>
                <button
                  disabled={!!busy || mapped === 0}
                  onClick={() => { if (window.confirm('Fill empty items from Shopify?\n\nOnly items with 0 stock in this app are filled. Items that already have stock are not changed.')) run('pull-stock', { mode: 'fill' }) }}
                  className="mr-2 rounded border px-3 py-2 disabled:opacity-40">
                  {busy === 'pull-stock' ? 'Working...' : 'Fill empty items from Shopify'}
                </button>
                <button
                  disabled={!!busy || mapped === 0 || st.enabled}
                  onClick={() => { if (window.confirm('Make this app match Shopify?\n\nEvery matched item here gets the stock number Shopify shows (plus pieces held for orders). Your current numbers in this app are replaced. Each change is logged as an adjustment. Continue?')) run('pull-stock', { mode: 'overwrite' }) }}
                  className="rounded border border-amber-400 px-3 py-2 disabled:opacity-40">
                  Make this app match Shopify
                </button>
                {st.enabled && <p className="text-xs text-amber-700">Switch automatic sync OFF to use "match Shopify".</p>}
              </div>
              <div className="space-y-2 rounded border p-3 text-sm">
                <p className="font-medium">This app's stock into Shopify</p>
                <p className="text-xs text-gray-600">Use this when the numbers in this app are right. Switch automatic sync ON, then send everything once. After that, every sale, return or stock change is sent within about a minute.</p>
                <Btn n="Send all stock to Shopify now" a="push-all" busy={busy} run={run} disabled={!st.enabled} />
              </div>
            </div>
            <p className="text-xs text-gray-500">Choose ONE side as the truth. Do not switch sync on while the app shows 0 for items that have stock in Shopify.</p>
          </section>

          {rep && (
            <section className="space-y-2 rounded border bg-white p-3 text-sm">
              <h2 className="font-medium">SKU match ({when(rep.at)})</h2>
              <p>
                Matched <b>{rep.matched}</b> of your products. Shopify has {rep.shopify_variants} variants
                {rep.shopify_without_sku > 0 ? `, ${rep.shopify_without_sku} of them without a SKU` : ''}.
              </p>
              <List title={`In this app but not found on Shopify (${rep.unmatched_in_app_count})`} items={rep.unmatched_in_app} hint="Their stock is not sent, and Shopify orders for them will fail until the SKU is the same." />
              <List title={`On Shopify but not in this app (${rep.unmatched_in_shopify_count})`} items={rep.unmatched_in_shopify} hint="An order for these would fail to import. Add the product here with the same SKU." />
              <List title={`SKU used twice on Shopify (${rep.duplicates.length})`} items={rep.duplicates} hint="Not matched. Make each Shopify SKU unique." />
              <List title={`Shopify is not tracking quantity (${rep.untracked_count})`} items={rep.untracked} hint='Turn on "Track quantity" for them in Shopify, or their stock will not update.' />
            </section>
          )}

          </>)}

          {tab === 'messages' && (<>
          {st.last_error && st.last_error !== hiddenErr ? (
            <div className="space-y-2 rounded bg-red-50 p-3 text-sm text-red-700">
              <p><b>Last problem:</b> {st.last_error}</p>
              <p className="text-xs text-red-800">This is the most recent error saved by the server. It may be old. It is cleared by itself the next time a check, a match or a stock send works.</p>
              <button onClick={() => hideErr(st.last_error ?? '')} className="rounded border border-red-300 bg-white px-3 py-1 text-xs text-red-800">Hide this message</button>
            </div>
          ) : (
            <p className="rounded bg-green-50 p-3 text-sm text-green-900">No problem saved.</p>
          )}

          <section className="space-y-2">
            <h2 className="font-medium">Recent Shopify messages</h2>
            <div className="overflow-x-auto rounded border bg-white">
              <table className="w-full text-sm">
                <thead className="bg-gray-50 text-left text-xs text-gray-600">
                  <tr><th className="px-3 py-2">When</th><th className="px-3 py-2">Order</th><th className="px-3 py-2">What</th><th className="px-3 py-2">Result</th></tr>
                </thead>
                <tbody>
                  {events.length === 0 && <tr><td colSpan={4} className="px-3 py-3 text-gray-500">Nothing received yet.</td></tr>}
                  {events.map((e) => (
                    <tr key={e.webhook_id} className="border-t align-top">
                      <td className="whitespace-nowrap px-3 py-2">{when(e.received_at)}</td>
                      <td className="whitespace-nowrap px-3 py-2">{e.shopify_order_name ?? '-'}</td>
                      <td className="px-3 py-2">
                        <span className={'rounded px-2 py-0.5 text-xs ' + BADGE[e.status]}>{e.status}</span>
                        <span className="ml-2 text-xs text-gray-500">{e.topic}</span>
                        <div className="mt-1">{e.message}</div>
                        {e.status === 'error' && e.topic === 'orders/create' && (
                          <div className="mt-2">
                            {retryOpen === e.webhook_id ? (
                              <div className="space-y-2 rounded border bg-gray-50 p-2">
                                <p className="text-xs text-gray-600">Fill in what is missing (leave blank to try again as it is):</p>
                                <input className={inputCls} placeholder="Customer phone (10 digits)" value={rPhone} inputMode="tel" onChange={(x) => setRPhone(x.target.value)} />
                                <select className={inputCls} value={rState} onChange={(x) => setRState(x.target.value)}>
                                  <option value="">State: keep ({e.payload?.shipping_address?.province ?? 'unknown'})</option>
                                  {STATES.map(([c, n]) => <option key={c} value={c}>{n}</option>)}
                                </select>
                                <div className="flex gap-2">
                                  <button onClick={() => retry(e)} className="rounded bg-gray-900 px-3 py-1 text-white">Import this order</button>
                                  <button onClick={() => { setRetryOpen(null); setRetryMsg('') }} className="rounded border px-3 py-1">Close</button>
                                </div>
                                {retryMsg && <p className="text-xs text-red-700">{retryMsg}</p>}
                              </div>
                            ) : (
                              <button onClick={() => { setRetryOpen(e.webhook_id); setRetryMsg(''); setRPhone(''); setRState('') }} className="rounded border px-3 py-1 text-xs">Fix and retry</button>
                            )}
                          </div>
                        )}
                      </td>
                      <td className="px-3 py-2 text-xs text-gray-500">{e.status === 'ok' ? 'done' : e.status === 'ignored' ? 'nothing to do' : 'needs you'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
          </>)}
        </>
      )}
    </div>
  )
}

function Tile({ label, value, sub, tone }: { label: string; value: string; sub?: string; tone?: 'good' | 'warn' }) {
  return (
    <div className={'rounded border p-3 ' + (tone === 'warn' ? 'border-amber-300 bg-amber-50' : tone === 'good' ? 'border-green-300 bg-green-50' : 'bg-white')}>
      <div className="text-xs text-gray-500">{label}</div>
      <div className="text-lg font-semibold">{value}</div>
      {sub && <div className="text-xs text-gray-500">{sub}</div>}
    </div>
  )
}

function Btn({ n, a, busy, run, disabled }: { n: string; a: string; busy: string; run: (a: string, extra?: Record<string, unknown>) => void; disabled?: boolean }) {
  return (
    <button onClick={() => run(a)} disabled={!!busy || disabled} className="rounded border px-3 py-2 disabled:opacity-40">
      {busy === a ? 'Working...' : n}
    </button>
  )
}

function List({ title, items, hint }: { title: string; items: string[]; hint: string }) {
  if (items.length === 0) return null
  return (
    <details className="rounded border bg-gray-50 p-2">
      <summary className="cursor-pointer">{title}</summary>
      <p className="my-1 text-xs text-gray-600">{hint}</p>
      <p className="break-words text-xs">{items.join(', ')}</p>
    </details>
  )
}

function ResultBox({ action, reply }: { action: string; reply: Reply }) {
  if (reply.ok === false) return <p className="rounded bg-red-50 p-3 text-sm text-red-700">Did not work: {reply.error}</p>
  const lines: string[] = []
  if (action === 'check') {
    lines.push(`Connected to ${String(reply.shop)} (${String(reply.currency)}).`)
    const missing = (reply.missingScopes as string[] | undefined) ?? []
    lines.push(missing.length ? `MISSING permissions: ${missing.join(', ')}. Add them to the app in Shopify and release a new version.` : 'All needed permissions are present.')
    lines.push(reply.locationId ? `Shopify location chosen: ${String(reply.locationId)}` : `No location chosen. ${String(reply.note ?? '')}`)
  } else if (action === 'match') {
    lines.push(`Matched ${String(reply.matched)} products. See the SKU match box below.`)
  } else if (action === 'pull-stock') {
    lines.push(reply.mode === 'overwrite'
      ? `Checked ${String(reply.checked)} products. Changed the app's stock for ${String(reply.changed)} of them to match Shopify.`
      : `Checked ${String(reply.checked)} products. Filled stock for ${String(reply.filled)} empty ones. Items that already had stock here were left alone.`)
    if (Number(reply.not_stocked_at_location) > 0) lines.push(`${String(reply.not_stocked_at_location)} products are not stocked at the chosen Shopify location (skipped).`)
  } else if (action === 'register-webhooks') {
    lines.push(`Order messages: ${JSON.stringify(reply.result)}`)
  } else {
    lines.push(`Sent ${String(reply.processed ?? 0)} stock numbers${reply.failed ? `, ${String(reply.failed)} failed` : ''}${reply.skipped ? `. ${String(reply.skipped)}` : ''}.`)
    const errs = (reply.errors as string[] | undefined) ?? []
    if (errs.length) lines.push(`First problems: ${errs.join(' | ')}`)
  }
  return <div className="rounded bg-green-50 p-3 text-sm text-green-900">{lines.map((l, i) => <p key={i}>{l}</p>)}</div>
}
