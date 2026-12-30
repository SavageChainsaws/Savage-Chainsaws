'use server'

import { revalidatePath } from 'next/cache'
import { getSessionInfo } from '@/lib/supabase/server'
import { parseCost } from '@/lib/costMatch/loadCostMatch'

export type SaveCostResult = { ok: true } | { ok: false; error: string }

// Saves one dealer cost into the admin-only catalog_item_costs table.
// Runs on the admin's own session, so the table's is_admin() RLS policy
// is a second gate behind the explicit check here.
export async function saveCatalogItemCost(catalogItemId: string, rawCost: string): Promise<SaveCostResult> {
  const { supabase, isAdmin } = await getSessionInfo()
  if (!isAdmin) return { ok: false, error: 'Not authorized' }

  if (typeof catalogItemId !== 'string' || !/^[0-9a-f-]{36}$/i.test(catalogItemId)) {
    return { ok: false, error: 'Unknown item' }
  }
  const cost = parseCost(rawCost)
  if (cost == null) return { ok: false, error: 'Enter a dollar amount, like 32.69' }

  const { data: item, error: itemError } = await supabase
    .from('catalog_items')
    .select('id')
    .eq('id', catalogItemId)
    .maybeSingle()
  if (itemError) {
    console.error('[cost-match] catalog_items lookup failed:', itemError.message)
    return { ok: false, error: 'Could not check the item' }
  }
  if (!item) return { ok: false, error: 'Unknown item' }

  const { error } = await supabase
    .from('catalog_item_costs')
    .upsert({ catalog_item_id: catalogItemId, cost }, { onConflict: 'catalog_item_id' })
  if (error) {
    console.error('[cost-match] save failed:', error.message)
    return { ok: false, error: 'Save failed' }
  }

  revalidatePath('/cost-match')
  revalidatePath('/order')
  return { ok: true }
}
