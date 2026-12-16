import { describe, it, expect, vi } from 'vitest'
import {
  isQtySpike,
  qtySpikeThreshold,
  isFirstOrderAnomaly,
  isTotalAnomaly,
  findDuplicateSubmission,
  checkAnomalies,
  loadAnomalySettings,
  DEFAULT_ANOMALY_SETTINGS,
  type AnomalySettings,
} from './anomaly'

const S = DEFAULT_ANOMALY_SETTINGS

describe('isQtySpike - headline case (history 1, 2, 3)', () => {
  const history = [1, 2, 3] // max 3, median 2, MAD 1 -> threshold max(9, 5) = 9
  it('threshold is 9', () => {
    expect(qtySpikeThreshold(history, S)).toBe(9)
  })
  it('flags 30 (observed 30 vs threshold 9)', () => {
    expect(isQtySpike(30, history, S)).toBe(true)
  })
  it('does not flag exactly 9', () => {
    expect(isQtySpike(9, history, S)).toBe(false)
  })
  it('flags 10', () => {
    expect(isQtySpike(10, history, S)).toBe(true)
  })
  it('does not flag 4 (below both the threshold and the floor)', () => {
    expect(isQtySpike(4, history, S)).toBe(false)
  })
})

describe('isQtySpike - little history (fewer than minHistory prior orders)', () => {
  const history = [1]
  it('is flagged only once past max(3x max, floor 5)', () => {
    expect(isQtySpike(6, history, S)).toBe(true)
    expect(isQtySpike(3, history, S)).toBe(false)
  })
  it('ordering 4 after usually ordering 1 does not ping anyone (floor gate)', () => {
    expect(isQtySpike(4, history, S)).toBe(false)
  })
})

describe('isQtySpike - MAD floor (constant history)', () => {
  const history = [2, 2, 2, 2] // multiplier part 6, MAD floored to 1 -> median+3*1=5, threshold max(6,5)=6
  it('threshold is 6', () => {
    expect(qtySpikeThreshold(history, S)).toBe(6)
  })
  it('flags 7, not 6', () => {
    expect(isQtySpike(7, history, S)).toBe(true)
    expect(isQtySpike(6, history, S)).toBe(false)
  })
})

describe('isFirstOrderAnomaly', () => {
  it('flat default: 5 not flagged, 6 flagged', () => {
    expect(isFirstOrderAnomaly(5, [], S).flagged).toBe(false)
    expect(isFirstOrderAnomaly(6, [], S).flagged).toBe(true)
  })
  it('flat basis is reported when there is not enough category history', () => {
    expect(isFirstOrderAnomaly(6, [1, 1], S).basis).toBe('flat')
  })
  it('uses the category basis once there are at least categoryMinHistory (5) prior lines', () => {
    const categoryHistory = [1, 1, 1, 1, 1] // same shape as the little-history qty-spike case
    const result = isFirstOrderAnomaly(6, categoryHistory, S)
    expect(result.basis).toBe('category')
    expect(result.flagged).toBe(true) // 6 > max(3*1, 5) = 5
  })
})

describe('isTotalAnomaly', () => {
  it('with history: $900 flagged (median $200), $240 not (floor)', () => {
    const priorSubtotals = [150, 200, 250] // median 200
    expect(isTotalAnomaly(900, priorSubtotals, S)).toBe(true)
    expect(isTotalAnomaly(240, priorSubtotals, S)).toBe(false)
  })
  it('no history: $1,600 flagged, $1,400 not', () => {
    expect(isTotalAnomaly(1600, [], S)).toBe(true)
    expect(isTotalAnomaly(1400, [], S)).toBe(false)
  })
})

describe('findDuplicateSubmission', () => {
  const now = new Date('2026-12-15T12:00:00.000Z')
  const currentLines = [{ sku: 'CH-001', qty: 2 }]

  it('flags an identical (sku, qty) set within the window and names the earlier request', () => {
    const prior = [{ requestNumber: 'OR-0001', submittedAt: new Date(now.getTime() - 2 * 3_600_000).toISOString(), submissionId: 'sub-1', lines: [{ sku: 'CH-001', qty: 2 }] }]
    const result = findDuplicateSubmission(currentLines, prior, 'sub-2', now, 24)
    expect(result?.requestNumber).toBe('OR-0001')
  })

  it('does not flag the same set after the window has passed (25h)', () => {
    const prior = [{ requestNumber: 'OR-0001', submittedAt: new Date(now.getTime() - 25 * 3_600_000).toISOString(), submissionId: 'sub-1', lines: [{ sku: 'CH-001', qty: 2 }] }]
    expect(findDuplicateSubmission(currentLines, prior, 'sub-2', now, 24)).toBeNull()
  })

  it('a different qty on one line is not a duplicate', () => {
    const prior = [{ requestNumber: 'OR-0001', submittedAt: new Date(now.getTime() - 1 * 3_600_000).toISOString(), submissionId: 'sub-1', lines: [{ sku: 'CH-001', qty: 3 }] }]
    expect(findDuplicateSubmission(currentLines, prior, 'sub-2', now, 24)).toBeNull()
  })

  it('the same submission_id retrying is never flagged as a duplicate (idempotency handles that case)', () => {
    const prior = [{ requestNumber: 'OR-0001', submittedAt: now.toISOString(), submissionId: 'sub-1', lines: [{ sku: 'CH-001', qty: 2 }] }]
    expect(findDuplicateSubmission(currentLines, prior, 'sub-1', now, 24)).toBeNull()
  })
})

describe('checkAnomalies - orchestration', () => {
  const now = new Date('2026-12-15T12:00:00.000Z')

  it('never blocks anything - it only ever classifies, same shape regardless of flags', () => {
    const result = checkAnomalies({
      lines: [{ sku: 'CH-001', name: '3/8 .050 114DL chain', qty: 30, categoryId: 'cat-1' }],
      subtotal: 10,
      itemHistories: [{ sku: 'CH-001', quantities: [1, 2, 3] }],
      categoryHistories: [],
      priorSubtotals: [],
      duplicateCandidates: [],
      submissionId: 'sub-1',
      now,
      settings: S,
    })
    expect(result.anyFlagged).toBe(true)
    expect(result.lineFlags.get('CH-001')?.[0].rule).toBe('qty_spike')
  })

  it('the master switch (enabled: false) flags nothing at all', () => {
    const disabled: AnomalySettings = { ...S, enabled: false }
    const result = checkAnomalies({
      lines: [{ sku: 'CH-001', name: 'X', qty: 999, categoryId: 'cat-1' }],
      subtotal: 999999,
      itemHistories: [{ sku: 'CH-001', quantities: [1] }],
      categoryHistories: [],
      priorSubtotals: [1],
      duplicateCandidates: [{ requestNumber: 'OR-0001', submittedAt: now.toISOString(), submissionId: 'other', lines: [{ sku: 'CH-001', qty: 999 }] }],
      submissionId: 'sub-1',
      now,
      settings: disabled,
    })
    expect(result.anyFlagged).toBe(false)
    expect(result.lineFlags.size).toBe(0)
    expect(result.orderFlagReasons).toHaveLength(0)
  })

  it('an unflagged order has no flags at all', () => {
    const result = checkAnomalies({
      lines: [{ sku: 'CH-001', name: 'X', qty: 2, categoryId: 'cat-1' }],
      subtotal: 50,
      itemHistories: [{ sku: 'CH-001', quantities: [1, 2, 3] }],
      categoryHistories: [],
      priorSubtotals: [40, 50, 60],
      duplicateCandidates: [],
      submissionId: 'sub-1',
      now,
      settings: S,
    })
    expect(result.anyFlagged).toBe(false)
  })

  it('history from another customer never affects this result (isolation is the caller\'s job - this function only sees what it is given)', () => {
    // The pure function has no customer concept at all - it only ever
    // sees the history arrays its caller already scoped to one customer.
    // This test documents that contract: passing an empty history (as if
    // another customer's large orders were correctly excluded) behaves
    // exactly like a customer with no history of their own.
    const result = checkAnomalies({
      lines: [{ sku: 'CH-999', name: 'Never ordered before', qty: 3, categoryId: 'cat-1' }],
      subtotal: 10,
      itemHistories: [],
      categoryHistories: [],
      priorSubtotals: [],
      duplicateCandidates: [],
      submissionId: 'sub-1',
      now,
      settings: S,
    })
    expect(result.anyFlagged).toBe(false) // 3 <= firstOrderQty default of 5
  })
})

describe('loadAnomalySettings', () => {
  function fakeAdmin(rows: { key: string; value: string }[]) {
    return { from: vi.fn(() => ({ select: vi.fn(() => ({ in: vi.fn(async () => ({ data: rows })) })) })) } as never
  }

  it('falls back to every default with no shop_settings rows', async () => {
    expect(await loadAnomalySettings(fakeAdmin([]))).toEqual(DEFAULT_ANOMALY_SETTINGS)
  })

  it('a changed threshold changes the outcome', async () => {
    const settings = await loadAnomalySettings(fakeAdmin([{ key: 'anomaly_first_order_qty', value: '1' }]))
    expect(settings.firstOrderQty).toBe(1)
    expect(isFirstOrderAnomaly(2, [], settings).flagged).toBe(true)
  })

  it('anomaly_enabled=false is honored', async () => {
    const settings = await loadAnomalySettings(fakeAdmin([{ key: 'anomaly_enabled', value: 'false' }]))
    expect(settings.enabled).toBe(false)
  })
})
