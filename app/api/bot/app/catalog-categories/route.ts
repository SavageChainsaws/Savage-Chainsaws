import { NextRequest, NextResponse } from 'next/server'
import { withBotAuth, jsonError } from '@/lib/bot/respond'
import { logBotAction } from '@/lib/bot/audit'

// Read-only, so Stem can pick valid category slugs before loading items.
// No POST here yet - the spec allows a bot-writable categories endpoint
// "if you judge that safe," but with only 8 fixed categories needed for
// the first load and no request yet to add more, there is nothing to
// build until that need actually shows up. Categories remain
// admin-editable in the app in the meantime.
export async function GET(request: NextRequest) {
  return withBotAuth(request, 'stem', 'GET /api/bot/app/catalog-categories', async ({ admin, botName }) => {
    const { data: categories, error } = await admin
      .from('catalog_categories')
      .select('id, slug, name, sort_order, active')
      .order('sort_order', { ascending: true })
    if (error) return jsonError(500, error.message)

    const { data: itemRows } = await admin.from('catalog_items').select('category_id')
    const countByCategory = new Map<string, number>()
    for (const row of (itemRows || []) as { category_id: string }[]) {
      countByCategory.set(row.category_id, (countByCategory.get(row.category_id) || 0) + 1)
    }

    const result = (categories || []).map((c: { id: string; slug: string; name: string; sort_order: number; active: boolean }) => ({
      slug: c.slug,
      name: c.name,
      active: c.active,
      sort_order: c.sort_order,
      item_count: countByCategory.get(c.id) || 0,
    }))

    await logBotAction(admin, {
      botName,
      action: 'catalog_categories_read',
      endpoint: 'GET /api/bot/app/catalog-categories',
      outcome: 'success',
      detail: { count: result.length },
    })
    return NextResponse.json({ categories: result })
  })
}
