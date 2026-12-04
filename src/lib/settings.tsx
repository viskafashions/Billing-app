import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react'
import { supabase } from './supabase'
import type { SlabRule } from './gst'

export type ShopSettings = {
  shop_name: string
  address: string | null
  phone: string | null
  state_code: string
  gstin: string | null
  gst_scheme: 'regular' | 'composition'
  upi_id: string | null
  footer_text: string | null
  allowed_gst_rates: number[]
  shipping_gst_mode: 'none' | 'fixed' | 'highest'
  shipping_gst_rate: number
}
export type SlabRuleRow = SlabRule & { id: number; note: string | null }

type Ctx = {
  settings: ShopSettings | null
  rules: SlabRuleRow[]
  loading: boolean
  error: string
  reload: () => Promise<void>
}
const SettingsContext = createContext<Ctx | null>(null)

export function SettingsProvider({ children }: { children: ReactNode }) {
  const [settings, setSettings] = useState<ShopSettings | null>(null)
  const [rules, setRules] = useState<SlabRuleRow[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  const reload = useCallback(async () => {
    const [a, b] = await Promise.all([
      supabase.from('shop_settings').select('*').eq('id', 1).maybeSingle(),
      supabase.from('gst_slab_rules').select('id, effective_from, threshold_paise, low_rate, high_rate, note').order('effective_from'),
    ])
    if (a.error || b.error) setError((a.error ?? b.error)!.message)
    else setError('')
    setSettings((a.data as ShopSettings | null) ?? null)
    setRules((b.data ?? []) as SlabRuleRow[])
    setLoading(false)
  }, [])

  useEffect(() => { reload() }, [reload])

  return (
    <SettingsContext.Provider value={{ settings, rules, loading, error, reload }}>
      {children}
    </SettingsContext.Provider>
  )
}

export function useSettings() {
  const ctx = useContext(SettingsContext)
  if (!ctx) throw new Error('useSettings must be used inside SettingsProvider')
  return ctx
}
