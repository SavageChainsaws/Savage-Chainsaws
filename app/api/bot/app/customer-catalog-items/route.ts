import { NextRequest, NextResponse } from 'next/server'
import { withBotAuth, jsonError } from '@/lib/bot/respond'
import { withIdempotency, requireIdempotencyKey } from '@/lib/bot/idempotency'
import { logBotAction } from '@/lib/bot/audit'
import {
  validateCustomerCatalogItemInput,
  MAX_CUSTOMER_CATALOG_ITEMS_PER_REQUEST,
  type NormalizedCustomerCatalogItem,
} from '@/lib/orderPage/catalogValidation'

const ENDPOINT = 'POST /api/bot/app/customer-catalog-items'

type ItemResult = { sku: string; outcome: 'created' | 'updated' | 'unchanged' | 'error'; error?: string }

export async function POST(request: NextRequest) {
  return withBotAuth(request, 'stem', ENDPOINT, async ({ admin, botName }) => {
    const idempotencyKey = requireIdempotencyKey(request)
    if (!idempotencyKey) return jsonError(400, 'Missing required Idempotency-Key header.')

    const result = await withIdempotency(admin, { botName, endpoint: ENDPOINT, idempotencyKey }, async () => {
      const body = await request.json().catch(() => ({}))
      const customerId = typeof body.customer_id === 'string' ? body.customer_id.trim() : ''
      if (!customerId) return { status: 400, body: { error: 'customer_id is required.' } }

      const { data: customer } = await admin.from('customers').select('id').eq('id', customerId).maybeSingle()
      if (!customer) return { status: 404, body: { error: 'customer_id does not match an existing customer.' } }

      const itemsRaw = Array.isArray(body.items) ? body.items : null
      if (!itemsRaw) return { status: 400, body: { error: 'items must be an array.' } }
      if (itemsRaw.length === 0) return { status: 400, body: { error: 'items must not be empty.' } }
      if (itemsRaw.length > MAX_CUSTOMER_CATALOG_ITEMS_PER_REQUEST) {
        return { status: 400, body: { error: `items must not exceed ${MAX_CUSTOMER_CATALOG_ITEMS_PER_REQUEST} per request.` } }
      }

      const validated: ReturnType<typeof validateCustomerCatalogItemInput>[] = itemsRaw.map((raw: unknown) => validateCustomerCatalogItemInput(raw))
      const validSkus = Array.from(
        new Set(
          validated
            .filter((v): v is { ok: true; item: NormalizedCustomerCatalogItem } => v.ok)
            .map((v) => v.item.sku)
        )
      )
      const { data: catalogItems } = validSkus.length
        ? await admin.from('catalog_items').select('id, sku').in('sku', validSkus)
        : { data: [] as { id: string; sku: string }[] }
      const catalogItemIdBySku = new Map((catalogItems || []).map((r: { id: string; sku: string }) => [r.sku, r.id]))

      const { data: existingAssigns } = await admin
        .from('customer_catalog_items')
        .select('catalog_item_id, price, active')
        .eq('customer_id', customerId)
      const existingByItemId = new Map(
        (existingAssigns || []).map((r: { catalog_item_id: string; price: number; active: boolean }) => [r.catalog_item_id, r])
      )

      const results: ItemResult[] = []
      let created = 0
      let updated = 0
      let unchanged = 0
      let errors = 0

      for (let i = 0; i < itemsRaw.length; i++) {
        const v = validated[i]
        const rawSku = itemsRaw[i] && typeof itemsRaw[i].sku === 'string' ? itemsRaw[i].sku : '(invalid)'
        if (!v.ok) {
          results.push({ sku: rawSku, outcome: 'error', error: v.error })
          errors++
          continue
        }
        const catalogItemId = catalogItemIdBySku.get(v.item.sku)
        if (!catalogItemId) {
          results.push({ sku: v.item.sku, outcome: 'error', error: 'sku does not match an existing catalog item' })
          errors++
          continue
        }
        const { error: upsertError } = await admin
          .from('customer_catalog_items')
          .upsert(
            { customer_id: customerId, catalog_item_id: catalogItemId, price: v.item.price, active: v.item.active },
            { onConflict: 'customer_id,catalog_item_id' }
          )
        if (upsertError) {
          results.push({ sku: v.item.sku, outcome: 'error', error: upsertError.message })
          errors++
          continue
        }
        const existing = existingByItemId.get(catalogItemId)
        const outcome: ItemResult['outcome'] = !existing ? 'created' : existing.price === v.item.price && existing.active === v.item.active ? 'unchanged' : 'updated'
        if (outcome === 'created') created++
        else if (outcome === 'updated') updated++
        else unchanged++
        results.push({ sku: v.item.sku, outcome })
      }

      await logBotAction(admin, {
        botName,
        action: 'customer_catalog_items_upsert',
        endpoint: ENDPOINT,
        targetTable: 'customer_catalog_items',
        targetId: customerId,
        outcome: errors === itemsRaw.length ? 'error' : 'success',
        detail: { customer_id: customerId, created, updated, unchanged, errors, total: itemsRaw.length },
      })

      return { status: 200, body: { results, totals: { created, updated, unchanged, errors } } }
    })

    return NextResponse.json(result.body, { status: result.status, headers: result.replayed ? { 'Idempotent-Replay': 'true' } : undefined })
  })
}

export async function GET(request: NextRequest) {
  return withBotAuth(request, 'stem', 'GET /api/bot/app/customer-catalog-items', async ({ admin, botName }) => {
    const { searchParams } = request.nextUrl
    const customerId = searchParams.get('customer_id')
    if (!customerId) return jsonError(400, 'customer_id query parameter is required.')
    const category = searchParams.get('category')
    const activeParam = searchParams.get('active')
    const search = searchParams.get('search')

    let query = admin
      .from('customer_catalog_items')
      .select('price, active, updated_at, catalog_items(sku, name, subcategory, specs, notes, active, image_url, catalog_categories(slug))')
      .eq('customer_id', customerId)
      .limit(1000)
    if (activeParam === 'true') query = query.eq('active', true)
    else if (activeParam === 'false') query = query.eq('active', false)

    const { data, error } = await query
    if (error) return jsonError(500, error.message)

    type CatalogItemRef = {
      sku: string
      name: string
      subcategory: string | null
      specs: string | null
      notes: string | null
      active: boolean
      image_url: string | null
      catalog_categories: { slug: string } | { slug: string }[] | null
    }
    type Row = { price: number; active: boolean; updated_at: string; catalog_items: CatalogItemRef | CatalogItemRef[] | null }

    let items = (data || []).map((row: Row) => {
      const catalogItem = Array.isArray(row.catalog_items) ? row.catalog_items[0] : row.catalog_items
      const cat = catalogItem ? (Array.isArray(catalogItem.catalog_categories) ? catalogItem.catalog_categories[0] : catalogItem.catalog_categories) : null
      return {
        sku: catalogItem?.sku ?? null,
        name: catalogItem?.name ?? null,
        category: cat?.slug ?? null,
        subcategory: catalogItem?.subcategory ?? null,
        specs: catalogItem?.specs ?? null,
        notes: catalogItem?.notes ?? null,
        price: row.price,
        active: row.active && !!catalogItem?.active,
        image_url: catalogItem?.image_url ?? null,
        updated_at: row.updated_at,
      }
    })
    if (category) items = items.filter((i) => i.category === category)
    if (search) {
      const needle = search.toLowerCase()
      items = items.filter((i) => (i.name || '').toLowerCase().includes(needle))
    }

    await logBotAction(admin, {
      botName,
      action: 'customer_catalog_items_read',
      endpoint: 'GET /api/bot/app/customer-catalog-items',
      targetTable: 'customer_catalog_items',
      targetId: customerId,
      outcome: 'success',
      detail: { customer_id: customerId, count: items.length },
    })
    return NextResponse.json({ items })
  })
}
