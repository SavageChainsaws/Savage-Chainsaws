import { describe, it, expect, vi } from 'vitest'
import { isPublicRateLimited, recordPublicRateLimitHit, getClientIp, FAILED_CODE_LOOKUP_BUCKET } from './publicRateLimit'

function fakeAdmin(count: number) {
  const inserted: Record<string, unknown>[] = []
  const admin = {
    from: vi.fn(() => ({
      select: vi.fn(() => ({
        eq: vi.fn(() => ({
          eq: vi.fn(() => ({
            gte: vi.fn(async () => ({ count })),
          })),
        })),
      })),
      insert: vi.fn(async (row: Record<string, unknown>) => {
        inserted.push(row)
        return { error: null }
      }),
    })),
  }
  return { admin: admin as never, inserted }
}

describe('isPublicRateLimited', () => {
  it('is not limited below the max', async () => {
    const { admin } = fakeAdmin(4)
    expect(await isPublicRateLimited(admin, FAILED_CODE_LOOKUP_BUCKET, '1.2.3.4', 5, 15)).toBe(false)
  })

  it('is limited at or above the max', async () => {
    const { admin } = fakeAdmin(5)
    expect(await isPublicRateLimited(admin, FAILED_CODE_LOOKUP_BUCKET, '1.2.3.4', 5, 15)).toBe(true)
  })
})

describe('recordPublicRateLimitHit', () => {
  it('inserts a row for the given bucket and key', async () => {
    const { admin, inserted } = fakeAdmin(0)
    await recordPublicRateLimitHit(admin, FAILED_CODE_LOOKUP_BUCKET, '1.2.3.4')
    expect(inserted).toEqual([{ bucket: FAILED_CODE_LOOKUP_BUCKET, key: '1.2.3.4' }])
  })
})

describe('getClientIp', () => {
  it('takes the first address from X-Forwarded-For', () => {
    const req = new Request('http://x', { headers: { 'x-forwarded-for': '1.2.3.4, 5.6.7.8' } })
    expect(getClientIp(req)).toBe('1.2.3.4')
  })

  it('falls back to "unknown" with no header', () => {
    const req = new Request('http://x')
    expect(getClientIp(req)).toBe('unknown')
  })
})
