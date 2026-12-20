'use server'

import { revalidatePath } from 'next/cache'
import { getSessionInfo } from '@/lib/supabase/server'
import { generateLinkCode, isValidSlugFormat } from '@/lib/orderPage/linkCode'

type ActionState = { success: boolean; message: string } | null

// Every action here re-checks isAdmin itself and writes through the
// caller's own session-bound client (RLS-gated, same as botTokens.ts) -
// order_page_links/customers.order_slug are both admin-only RLS, so this
// never needs the service-role client the way a bot route does.
export async function createOrderLinkAction(_prevState: ActionState, formData: FormData): Promise<ActionState> {
  const { supabase, isAdmin } = await getSessionInfo()
  if (!isAdmin) throw new Error('Not authorized')

  const customerId = (formData.get('customer_id') as string) || ''
  const label = ((formData.get('label') as string) || '').trim()
  if (!customerId) return { success: false, message: 'Missing customer id.' }
  if (!label) return { success: false, message: 'Enter a label for this link (who it is for).' }

  // 40 bits of entropy makes a real collision astronomically unlikely, but
  // the code is still DB-unique, so retry once on the 1-in-a-trillion
  // chance rather than fail the admin's click outright.
  for (let attempt = 0; attempt < 3; attempt++) {
    const code = generateLinkCode()
    // Copy the customer's current min margin onto a newly created link so
    // /order/<slug>-<code> stays in sync with the dashboard control. A
    // missing column (migration not applied yet) falls through to the
    // original insert shape.
    const { data: sheet } = await supabase
      .from('customer_order_sheets')
      .select('min_margin_pct')
      .eq('customer_id', customerId)
      .maybeSingle()
    const insertRow: { customer_id: string; code: string; label: string; min_margin_pct?: number | null } = {
      customer_id: customerId,
      code,
      label,
    }
    if (sheet && sheet.min_margin_pct != null) insertRow.min_margin_pct = Number(sheet.min_margin_pct)
    const { error } = await supabase.from('order_page_links').insert(insertRow)
    if (error && /min_margin_pct/i.test(error.message)) {
      const retry = await supabase.from('order_page_links').insert({ customer_id: customerId, code, label })
      if (!retry.error) {
        revalidatePath('/')
        return { success: true, message: 'Link created.' }
      }
      if (retry.error.code !== '23505') return { success: false, message: retry.error.message }
      continue
    }
    if (!error) {
      revalidatePath('/')
      return { success: true, message: 'Link created.' }
    }
    if (error.code !== '23505') return { success: false, message: error.message }
  }
  return { success: false, message: 'Could not generate a unique link code - please try again.' }
}

export async function revokeOrderLinkAction(_prevState: ActionState, formData: FormData): Promise<ActionState> {
  const { supabase, isAdmin } = await getSessionInfo()
  if (!isAdmin) throw new Error('Not authorized')

  const id = (formData.get('id') as string) || ''
  if (!id) return { success: false, message: 'Missing link id.' }

  // Revoking one link never touches another - this is a single-row update
  // keyed on id, nothing broader (spec 3.2: "each link is separately
  // revocable").
  const { error } = await supabase.from('order_page_links').update({ revoked_at: new Date().toISOString() }).eq('id', id)
  if (error) return { success: false, message: error.message }

  revalidatePath('/')
  return { success: true, message: 'Link revoked.' }
}

export async function restoreOrderLinkAction(_prevState: ActionState, formData: FormData): Promise<ActionState> {
  const { supabase, isAdmin } = await getSessionInfo()
  if (!isAdmin) throw new Error('Not authorized')

  const id = (formData.get('id') as string) || ''
  if (!id) return { success: false, message: 'Missing link id.' }

  const { error } = await supabase.from('order_page_links').update({ revoked_at: null }).eq('id', id)
  if (error) return { success: false, message: error.message }

  revalidatePath('/')
  return { success: true, message: 'Link restored.' }
}

export async function updateOrderLinkLabelAction(_prevState: ActionState, formData: FormData): Promise<ActionState> {
  const { supabase, isAdmin } = await getSessionInfo()
  if (!isAdmin) throw new Error('Not authorized')

  const id = (formData.get('id') as string) || ''
  const label = ((formData.get('label') as string) || '').trim()
  if (!id) return { success: false, message: 'Missing link id.' }
  if (!label) return { success: false, message: 'Label cannot be empty.' }

  const { error } = await supabase.from('order_page_links').update({ label }).eq('id', id)
  if (error) return { success: false, message: error.message }

  revalidatePath('/')
  return { success: true, message: 'Label updated.' }
}

export async function updateCustomerOrderSlugAction(_prevState: ActionState, formData: FormData): Promise<ActionState> {
  const { supabase, isAdmin } = await getSessionInfo()
  if (!isAdmin) throw new Error('Not authorized')

  const customerId = (formData.get('customer_id') as string) || ''
  const slug = ((formData.get('order_slug') as string) || '').trim().toLowerCase()
  if (!customerId) return { success: false, message: 'Missing customer id.' }
  if (!isValidSlugFormat(slug)) {
    return { success: false, message: 'Slug must be lowercase letters, digits and hyphens, and not a reserved word.' }
  }

  const { error } = await supabase.from('customers').update({ order_slug: slug }).eq('id', customerId)
  if (error) {
    if (error.code === '23505') return { success: false, message: 'That slug is already used by another customer.' }
    return { success: false, message: error.message }
  }

  revalidatePath('/')
  return { success: true, message: 'Order slug updated.' }
}
