'use server'

import { revalidatePath } from 'next/cache'
import { getSessionInfo } from '@/lib/supabase/server'

type ActionState = { success: boolean; message: string } | null

function parseMinMarginPct(raw: string): { ok: true; value: number | null } | { ok: false; message: string } {
  const trimmed = raw.trim()
  if (!trimmed) return { ok: true, value: null }
  const value = Number(trimmed)
  if (!Number.isFinite(value)) return { ok: false, message: 'Enter a minimum margin percentage.' }
  if (value < 0 || value >= 95) return { ok: false, message: 'Minimum margin must be at least 0% and under 95%.' }
  const rounded = Math.round(value * 100) / 100
  return { ok: true, value: rounded }
}

// Admin-only. Writes through the caller's session client so RLS on
// customer_order_sheets / order_page_links is the second gate after
// getSessionInfo().isAdmin. Never returns cost or list-price data.
export async function updateCustomerMinMarginAction(_prevState: ActionState, formData: FormData): Promise<ActionState> {
  const { supabase, isAdmin } = await getSessionInfo()
  if (!isAdmin) throw new Error('Not authorized')

  const customerId = ((formData.get('customer_id') as string) || '').trim()
  if (!customerId) return { success: false, message: 'Missing customer id.' }

  const parsed = parseMinMarginPct((formData.get('min_margin_pct') as string) || '')
  if (!parsed.ok) return { success: false, message: parsed.message }

  const { error: sheetError } = await supabase.from('customer_order_sheets').upsert(
    {
      customer_id: customerId,
      min_margin_pct: parsed.value,
      updated_at: new Date().toISOString(),
    },
    { onConflict: 'customer_id' }
  )
  if (sheetError) {
    return {
      success: false,
      message: sheetError.message.includes('customer_order_sheets')
        ? 'Minimum margin is not available until the order-sheet migration is applied.'
        : sheetError.message,
    }
  }

  const { error: linkError } = await supabase
    .from('order_page_links')
    .update({ min_margin_pct: parsed.value })
    .eq('customer_id', customerId)
  if (linkError && !/min_margin_pct/i.test(linkError.message)) {
    return { success: false, message: linkError.message }
  }

  revalidatePath('/')
  return {
    success: true,
    message: parsed.value == null ? 'Using default catalog prices.' : `Minimum margin set to ${parsed.value}%.`,
  }
}
