import { NextRequest, NextResponse } from 'next/server'
import { withBotAuth, jsonError } from '@/lib/bot/respond'
import { withIdempotency, requireIdempotencyKey } from '@/lib/bot/idempotency'
import { logBotAction } from '@/lib/bot/audit'
import { validateCatalogItemInput, MAX_CATALOG_ITEMS_PER_REQUEST, type NormalizedCatalogItem } from '@/lib/orderPage/catalogValidation'

const ENDPOINT = 'POST /api/bot/app/catalog-items'

// Only 'stem' can reach this (and customer-catalog-items /
// catalog-categories) - per the spec's own section 5, Stem is the only
// bot loading catalog data, and the ten hard safety rules say never widen
// a bot's permissions beyond what its job needs. App Bot/Financial
// Bot/Unit Bot have no reason to write catalog items, so this deliberately
// uses withBotAuth('stem', ...), not withAnyBotAuth.
type AssignOutcome = { customer_id: string; outcome: 'created' | 'updated' | 'unchanged' | 'error'; error?: string }
type ItemOutcome = { sku: string; outcome: 'created' | 'updated' | 'unchanged' | 'error'; error?: string; assigned?: AssignOutcome[] }

type ExistingItemRow = {
  sku: string
  name: string
  category_id: string
  subcategory: string | null
  specs: string | null
  notes: string | null
  active: boolean
  image_url: string | null
  sort_order: number | null
  retail_price?: number | null
}

function isUnchanged(existing: ExistingItemRow, fields: Omit<ExistingItemRow, 'sku'>): boolean {
  return (
    existing.name === fields.name &&
    existing.category_id === fields.category_id &&
    existing.subcategory === fields.subcategory &&
    existing.specs === fields.specs &&
    existing.notes === fields.notes &&
    existing.active === fields.active &&
    existing.image_url === fields.image_url &&
    existing.sort_order === fields.sort_order &&
    (fields.retail_price === undefined || Number(existing.retail_price ?? null) === Number(fields.retail_price ?? null))
  )
}

export async function POST(request: NextRequest) {
  return withBotAuth(request, 'stem', ENDPOINT, async ({ admin, botName }) => {
    const idempotencyKey = requireIdempotencyKey(request)
    if (!idempotencyKey) return jsonError(400, 'Missing required Idempotency-Key header.')

    const result = await withIdempotency(admin, { botName, endpoint: ENDPOINT, idempotencyKey }, async () => {
      const body = await request.json().catch(() => ({}))
      const itemsRaw = Array.isArray(body.items) ? body.items : null
      if (!itemsRaw) return { status: 400, body: { error: 'items must be an array.' } }
      if (itemsRaw.length === 0) return { status: 400, body: { error: 'items must not be empty.' } }
      if (itemsRaw.length > MAX_CATALOG_ITEMS_PER_REQUEST) {
        return { status: 400, body: { error: `items must not exceed ${MAX_CATALOG_ITEMS_PER_REQUEST} per request.` } }
      }

      // Shape validation happens before any DB access - a malformed batch
      // never touches the database at all.
      const validated: Array<{ raw: Record<string, unknown>; item: NormalizedCatalogItem } | { raw: Record<string, unknown>; error: string }> = itemsRaw.map(
        (raw: unknown) => {
          const outcome = validateCatalogItemInput(raw)
          const safeRaw = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
          return outcome.ok ? { raw: safeRaw, item: outcome.item } : { raw: safeRaw, error: outcome.error }
        }
      )

      const { data: categories } = await admin.from('catalog_categories').select('id, slug')
      const categoryIdBySlug = new Map((categories || []).map((c: { id: string; slug: string }) => [c.slug, c.id]))

      const referencedCustomerIds = new Set<string>()
      for (const v of validated) {
        if ('item' in v) for (const a of v.item.assign) referencedCustomerIds.add(a.customerId)
      }
      let existingCustomerIds = new Set<string>()
      if (referencedCustomerIds.size > 0) {
        const { data: customers } = await admin.from('customers').select('id').in('id', Array.from(referencedCustomerIds))
        existingCustomerIds = new Set((customers || []).map((c: { id: string }) => c.id))
      }

      const skus = validated.filter((v): v is { raw: Record<string, unknown>; item: NormalizedCatalogItem } => 'item' in v).map((v) => v.item.sku)
      let existingItems: ExistingItemRow[] = []
      if (skus.length) {
        const withRetail = await admin
          .from('catalog_items')
          .select('sku, name, category_id, subcategory, specs, notes, active, image_url, sort_order, retail_price')
          .in('sku', skus)
        if (withRetail.error && /retail_price/i.test(withRetail.error.message || '')) {
          const withoutRetail = await admin
            .from('catalog_items')
            .select('sku, name, category_id, subcategory, specs, notes, active, image_url, sort_order')
            .in('sku', skus)
          existingItems = (withoutRetail.data || []) as ExistingItemRow[]
        } else {
          existingItems = (withRetail.data || []) as ExistingItemRow[]
        }
      }
      const existingBySku = new Map((existingItems || []).map((r: ExistingItemRow) => [r.sku, r]))

      const results: ItemOutcome[] = []
      let created = 0
      let updated = 0
      let unchanged = 0
      let errors = 0

      for (const v of validated) {
        if ('error' in v) {
          results.push({ sku: typeof v.raw.sku === 'string' ? v.raw.sku : '(invalid)', outcome: 'error', error: v.error })
          errors++
          continue
        }
        const { item } = v
        const categoryId = categoryIdBySlug.get(item.categorySlug)
        if (!categoryId) {
          results.push({ sku: item.sku, outcome: 'error', error: `unknown category "${item.categorySlug}"` })
          errors++
          continue
        }
        const badAssign = item.assign.find((a) => !existingCustomerIds.has(a.customerId))
        if (badAssign) {
          results.push({ sku: item.sku, outcome: 'error', error: `unknown customer_id "${badAssign.customerId}" in assign` })
          errors++
          continue
        }

        const fields = {
          name: item.name,
          category_id: categoryId,
          subcategory: item.subcategory,
          specs: item.specs,
          notes: item.notes,
          active: item.active,
          image_url: item.imageUrl,
          sort_order: item.sortOrder,
          ...(item.retailPrice !== undefined ? { retail_price: item.retailPrice } : {}),
        }
        const existing = existingBySku.get(item.sku)
        const { data: upserted, error: upsertError } = await admin
          .from('catalog_items')
          .upsert({ sku: item.sku, ...fields }, { onConflict: 'sku' })
          .select('id')
          .single()
        if (upsertError || !upserted) {
          results.push({ sku: item.sku, outcome: 'error', error: upsertError?.message || 'could not save item' })
          errors++
          continue
        }

        const itemOutcome: ItemOutcome['outcome'] = !existing ? 'created' : isUnchanged(existing, fields) ? 'unchanged' : 'updated'
        if (itemOutcome === 'created') created++
        else if (itemOutcome === 'updated') updated++
        else unchanged++

        let assignedResults: AssignOutcome[] | undefined
        if (item.assign.length > 0) {
          assignedResults = []
          const { data: existingAssigns } = await admin
            .from('customer_catalog_items')
            .select('customer_id, price, active')
            .eq('catalog_item_id', upserted.id)
            .in(
              'customer_id',
              item.assign.map((a) => a.customerId)
            )
          const existingAssignByCustomer = new Map(
            (existingAssigns || []).map((r: { customer_id: string; price: number; active: boolean }) => [r.customer_id, r])
          )

          for (const a of item.assign) {
            const { error: assignError } = await admin
              .from('customer_catalog_items')
              .upsert(
                { customer_id: a.customerId, catalog_item_id: upserted.id, price: a.price, active: a.active },
                { onConflict: 'customer_id,catalog_item_id' }
              )
            if (assignError) {
              assignedResults.push({ customer_id: a.customerId, outcome: 'error', error: assignError.message })
              continue
            }
            const existingAssign = existingAssignByCustomer.get(a.customerId)
            assignedResults.push({
              customer_id: a.customerId,
              outcome: !existingAssign ? 'created' : existingAssign.price === a.price && existingAssign.active === a.active ? 'unchanged' : 'updated',
            })
          }
        }

        results.push({ sku: item.sku, outcome: itemOutcome, assigned: assignedResults })
      }

      await logBotAction(admin, {
        botName,
        action: 'catalog_items_upsert',
        endpoint: ENDPOINT,
        outcome: errors === itemsRaw.length ? 'error' : 'success',
        detail: { created, updated, unchanged, errors, total: itemsRaw.length },
      })

      return { status: 200, body: { results, totals: { created, updated, unchanged, errors } } }
    })

    return NextResponse.json(result.body, { status: result.status, headers: result.replayed ? { 'Idempotent-Replay': 'true' } : undefined })
  })
}

export async function GET(request: NextRequest) {
  return withBotAuth(request, 'stem', 'GET /api/bot/app/catalog-items', async ({ admin, botName }) => {
    const { searchParams } = request.nextUrl
    const category = searchParams.get('category')
    const activeParam = searchParams.get('active')
    const search = searchParams.get('search')

    const selectWithRetail =
      'sku, name, subcategory, specs, notes, active, image_url, sort_order, retail_price, created_at, updated_at, catalog_categories(slug)'
    const selectWithoutRetail =
      'sku, name, subcategory, specs, notes, active, image_url, sort_order, created_at, updated_at, catalog_categories(slug)'

    function buildQuery(columns: string) {
      let query = admin
        .from('catalog_items')
        .select(columns)
        .order('sort_order', { ascending: true, nullsFirst: false })
        .limit(1000)
      if (activeParam === 'true') query = query.eq('active', true)
      else if (activeParam === 'false') query = query.eq('active', false)
      if (search) query = query.ilike('name', `%${search}%`)
      return query
    }

    let { data, error } = await buildQuery(selectWithRetail)
    if (error && /retail_price/i.test(error.message || '')) {
      ;({ data, error } = await buildQuery(selectWithoutRetail))
    }
    if (error) return jsonError(500, error.message)

    type Row = {
      sku: string
      name: string
      subcategory: string | null
      specs: string | null
      notes: string | null
      active: boolean
      image_url: string | null
      sort_order: number | null
      retail_price?: number | null
      created_at: string
      updated_at: string
      catalog_categories: { slug: string } | { slug: string }[] | null
    }
    let items = ((data || []) as unknown as Row[]).map((row: Row) => {
      const cat = Array.isArray(row.catalog_categories) ? row.catalog_categories[0] : row.catalog_categories
      return {
        sku: row.sku,
        name: row.name,
        category: cat?.slug ?? null,
        subcategory: row.subcategory,
        specs: row.specs,
        notes: row.notes,
        active: row.active,
        image_url: row.image_url,
        sort_order: row.sort_order,
        retail_price: row.retail_price ?? null,
        created_at: row.created_at,
        updated_at: row.updated_at,
      }
    })
    if (category) items = items.filter((i) => i.category === category)

    await logBotAction(admin, {
      botName,
      action: 'catalog_items_read',
      endpoint: 'GET /api/bot/app/catalog-items',
      outcome: 'success',
      detail: { count: items.length },
    })
    return NextResponse.json({ items })
  })
}
