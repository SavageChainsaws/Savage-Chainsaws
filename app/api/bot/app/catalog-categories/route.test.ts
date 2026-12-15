import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'
import { makeFakeCatalogAdmin, type Row } from '../_testHelpers/fakeCatalogAdmin'

vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: vi.fn() }))

async function callGet(adminOpts: Parameters<typeof makeFakeCatalogAdmin>[0]) {
  const { createAdminClient } = await import('@/lib/supabase/admin')
  const { admin } = makeFakeCatalogAdmin(adminOpts)
  ;(createAdminClient as ReturnType<typeof vi.fn>).mockReturnValue(admin)
  const { GET } = await import('./route')
  const request = new NextRequest('http://x/api/bot/app/catalog-categories', { headers: { authorization: 'Bearer stem-token' } })
  const res = await GET(request)
  const json = await res.json()
  return { res, json }
}

describe('GET /api/bot/app/catalog-categories', () => {
  beforeEach(() => vi.resetModules())

  it('401s with no valid token', async () => {
    const { res } = await callGet({ tokenBotName: undefined })
    expect(res.status).toBe(401)
  })

  it('401s for a bot other than stem', async () => {
    const { res } = await callGet({ tokenBotName: 'app_bot' })
    expect(res.status).toBe(401)
  })

  it('lists categories with item counts, so Stem can pick valid slugs', async () => {
    const categories: Row[] = [
      { id: 'cat-1', slug: 'bars-chains', name: 'Bars & Chains', sort_order: 1, active: true },
      { id: 'cat-2', slug: 'oil', name: 'Bar & Chain Oil / 2-Cycle Oil', sort_order: 2, active: true },
    ]
    const catalogItems: Row[] = [{ category_id: 'cat-1' }, { category_id: 'cat-1' }]
    const { res, json } = await callGet({ tokenBotName: 'stem', categories, catalogItems })
    expect(res.status).toBe(200)
    expect(json.categories).toEqual([
      { slug: 'bars-chains', name: 'Bars & Chains', active: true, sort_order: 1, item_count: 2 },
      { slug: 'oil', name: 'Bar & Chain Oil / 2-Cycle Oil', active: true, sort_order: 2, item_count: 0 },
    ])
  })
})
