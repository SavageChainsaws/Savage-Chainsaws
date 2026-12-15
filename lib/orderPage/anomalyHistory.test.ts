import { describe, it, expect, vi } from 'vitest'
import { loadAnomalyHistory } from './anomalyHistory'

function fakeAdmin(orderRequestRows: Record<string, unknown>[], catalogItemRows: Record<string, unknown>[]) {
  const admin = {
    from: vi.fn((table: string) => {
      if (table === 'order_requests') {
        const chain = {
          eq: vi.fn(() => chain),
          neq: vi.fn(() => chain),
          order: vi.fn(() => chain),
          limit: vi.fn(async () => ({ data: orderRequestRows })),
        }
        return { select: vi.fn(() => chain) }
      }
      if (table === 'catalog_items') {
        return {
          select: vi.fn(() => ({
            in: vi.fn(async () => ({ data: catalogItemRows })),
          })),
        }
      }
      throw new Error(`unexpected table ${table}`)
    }),
  }
  return admin as never
}

describe('loadAnomalyHistory', () => {
  it('builds per-sku item histories from this customer\'s own prior orders', async () => {
    const orders = [
      {
        request_number: 'OR-0001',
        submission_id: 'sub-1',
        submitted_at: '2026-12-01T00:00:00Z',
        est_subtotal: 100,
        order_request_items: [{ sku: 'CR-001', qty: 2, catalog_item_id: 'item-1' }],
      },
      {
        request_number: 'OR-0002',
        submission_id: 'sub-2',
        submitted_at: '2026-12-05T00:00:00Z',
        est_subtotal: 150,
        order_request_items: [{ sku: 'CR-001', qty: 3, catalog_item_id: 'item-1' }],
      },
    ]
    const admin = fakeAdmin(orders, [{ id: 'item-1', category_id: 'cat-rope' }])
    const history = await loadAnomalyHistory(admin, 'cust-a', new Map([['CR-001', 'cat-rope']]))

    expect(history.itemHistories).toEqual([{ sku: 'CR-001', quantities: [2, 3] }])
    expect(history.priorSubtotals).toEqual([100, 150])
    expect(history.duplicateCandidates).toEqual([
      { requestNumber: 'OR-0001', submissionId: 'sub-1', submittedAt: '2026-12-01T00:00:00Z', lines: [{ sku: 'CR-001', qty: 2 }] },
      { requestNumber: 'OR-0002', submissionId: 'sub-2', submittedAt: '2026-12-05T00:00:00Z', lines: [{ sku: 'CR-001', qty: 3 }] },
    ])
  })

  it('only builds category history for categories the current order actually touches', async () => {
    const orders = [
      {
        request_number: 'OR-0001',
        submission_id: 'sub-1',
        submitted_at: '2026-12-01T00:00:00Z',
        est_subtotal: 100,
        order_request_items: [
          { sku: 'CR-002', qty: 5, catalog_item_id: 'item-2' }, // same category (rope) as current order, different sku
          { sku: 'HT-001', qty: 9, catalog_item_id: 'item-3' }, // different category, should be ignored
        ],
      },
    ]
    const admin = fakeAdmin(orders, [
      { id: 'item-2', category_id: 'cat-rope' },
      { id: 'item-3', category_id: 'cat-hand-tools' },
    ])
    const history = await loadAnomalyHistory(admin, 'cust-a', new Map([['CR-001', 'cat-rope']]))
    expect(history.categoryHistories).toEqual([{ categoryId: 'cat-rope', quantities: [5] }])
  })

  it('an empty order history returns empty everything, not a crash', async () => {
    const admin = fakeAdmin([], [])
    const history = await loadAnomalyHistory(admin, 'cust-a', new Map())
    expect(history).toEqual({ itemHistories: [], categoryHistories: [], priorSubtotals: [], duplicateCandidates: [] })
  })
})
