import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { makeFakeCatalogAdmin, postJson, type Row } from '../_testHelpers/fakeCatalogAdmin'

vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: vi.fn() }))

const catalogItems: Row[] = [{ id: 'item-1', sku: 'CR-001' }]

function withStorage(admin: ReturnType<typeof makeFakeCatalogAdmin>['admin'], uploadError: { message: string } | null = null) {
  const uploads: { fileName: string; contentType: string }[] = []
  ;(admin as unknown as { storage: unknown }).storage = {
    from: () => ({
      upload: vi.fn(async (fileName: string, _bytes: Buffer, opts: { contentType: string }) => {
        uploads.push({ fileName, contentType: opts.contentType })
        return { error: uploadError }
      }),
      getPublicUrl: (fileName: string) => ({ data: { publicUrl: `https://cdn.supabase.co/catalog-images/${fileName}` } }),
    }),
  }
  return uploads
}

function fakeFetchResponse(opts: { status?: number; contentType?: string; body?: Uint8Array; location?: string }) {
  const body = opts.body ?? new Uint8Array([1, 2, 3])
  const headers = new Map<string, string>()
  if (opts.contentType) headers.set('content-type', opts.contentType)
  headers.set('content-length', String(body.byteLength))
  if (opts.location) headers.set('location', opts.location)
  return {
    status: opts.status ?? 200,
    ok: (opts.status ?? 200) >= 200 && (opts.status ?? 200) < 300,
    headers: { get: (k: string) => headers.get(k.toLowerCase()) ?? null },
    body: {
      getReader: () => {
        let sent = false
        return {
          read: async () => {
            if (sent) return { done: true, value: undefined }
            sent = true
            return { done: false, value: body }
          },
          cancel: async () => {},
        }
      },
    },
  } as unknown as Response
}

describe('POST /api/bot/app/catalog-image', () => {
  beforeEach(() => vi.resetModules())
  afterEach(() => vi.unstubAllGlobals())

  it('401s with no valid token', async () => {
    const { admin } = makeFakeCatalogAdmin({ tokenBotName: undefined, catalogItems })
    const { res } = await postJson(await import('./route'), admin, { sku: 'CR-001', image_url: 'https://cdn.example.com/x.jpg' })
    expect(res.status).toBe(401)
  })

  it('requires an Idempotency-Key header', async () => {
    const { admin } = makeFakeCatalogAdmin({ tokenBotName: 'stem', catalogItems })
    const { res } = await postJson(await import('./route'), admin, { sku: 'CR-001', image_url: 'https://cdn.example.com/x.jpg' }, { 'idempotency-key': '' })
    expect(res.status).toBe(400)
  })

  it('404s on a sku that does not exist in catalog_items', async () => {
    const { admin } = makeFakeCatalogAdmin({ tokenBotName: 'stem', catalogItems })
    const { res } = await postJson(await import('./route'), admin, { sku: 'CR-999', image_url: 'https://cdn.example.com/x.jpg' })
    expect(res.status).toBe(404)
  })

  it('rejects a private-IP image_url without ever calling fetch', async () => {
    const fetchSpy = vi.fn()
    vi.stubGlobal('fetch', fetchSpy)
    const { admin } = makeFakeCatalogAdmin({ tokenBotName: 'stem', catalogItems })
    const { res, json } = await postJson(await import('./route'), admin, { sku: 'CR-001', image_url: 'https://127.0.0.1/x.jpg' })
    expect(res.status).toBe(422)
    expect(json.error).toMatch(/private|reserved/)
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('rejects http (no scheme downgrade) without ever calling fetch', async () => {
    const fetchSpy = vi.fn()
    vi.stubGlobal('fetch', fetchSpy)
    const { admin } = makeFakeCatalogAdmin({ tokenBotName: 'stem', catalogItems })
    const { res } = await postJson(await import('./route'), admin, { sku: 'CR-001', image_url: 'http://cdn.example.com/x.jpg' })
    expect(res.status).toBe(422)
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('rejects a hostname that resolves only to a private address', async () => {
    vi.doMock('dns', () => ({ promises: { lookup: vi.fn(async () => [{ address: '10.0.0.5' }]) } }))
    const fetchSpy = vi.fn()
    vi.stubGlobal('fetch', fetchSpy)
    const { admin } = makeFakeCatalogAdmin({ tokenBotName: 'stem', catalogItems })
    const { res } = await postJson(await import('./route'), admin, { sku: 'CR-001', image_url: 'https://internal.example.com/x.jpg' })
    expect(res.status).toBe(422)
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('fetches, uploads to catalog-images, and updates the item on a clean success', async () => {
    vi.doMock('dns', () => ({ promises: { lookup: vi.fn(async () => [{ address: '93.184.216.34' }]) } }))
    const fetchSpy = vi.fn(async () => fakeFetchResponse({ contentType: 'image/jpeg' }))
    vi.stubGlobal('fetch', fetchSpy)
    const { admin } = makeFakeCatalogAdmin({ tokenBotName: 'stem', catalogItems })
    const uploads = withStorage(admin)
    const { res, json } = await postJson(await import('./route'), admin, { sku: 'CR-001', image_url: 'https://cdn.example.com/x.jpg' })
    expect(res.status).toBe(200)
    expect(json.sku).toBe('CR-001')
    expect(json.image_url).toMatch(/^https:\/\/cdn\.supabase\.co\/catalog-images\//)
    expect(uploads).toHaveLength(1)
    expect(uploads[0].fileName).toMatch(/\.jpg$/)
  })

  it('rejects an unsupported content type', async () => {
    vi.doMock('dns', () => ({ promises: { lookup: vi.fn(async () => [{ address: '93.184.216.34' }]) } }))
    vi.stubGlobal('fetch', vi.fn(async () => fakeFetchResponse({ contentType: 'image/gif' })))
    const { admin } = makeFakeCatalogAdmin({ tokenBotName: 'stem', catalogItems })
    const { res } = await postJson(await import('./route'), admin, { sku: 'CR-001', image_url: 'https://cdn.example.com/x.gif' })
    expect(res.status).toBe(422)
  })

  it('follows one same-host-revalidated redirect, then rejects a redirect to a private host', async () => {
    vi.doMock('dns', () => ({ promises: { lookup: vi.fn(async () => [{ address: '93.184.216.34' }]) } }))
    const fetchSpy = vi.fn(async () => fakeFetchResponse({ status: 302, location: 'https://127.0.0.1/evil.jpg' }))
    vi.stubGlobal('fetch', fetchSpy)
    const { admin } = makeFakeCatalogAdmin({ tokenBotName: 'stem', catalogItems })
    const { res } = await postJson(await import('./route'), admin, { sku: 'CR-001', image_url: 'https://cdn.example.com/x.jpg' })
    expect(res.status).toBe(422)
  })

  it('replays the first attempt\'s result on a retried Idempotency-Key without re-fetching', async () => {
    vi.doMock('dns', () => ({ promises: { lookup: vi.fn(async () => [{ address: '93.184.216.34' }]) } }))
    const fetchSpy = vi.fn(async () => fakeFetchResponse({ contentType: 'image/png' }))
    vi.stubGlobal('fetch', fetchSpy)
    const { admin } = makeFakeCatalogAdmin({ tokenBotName: 'stem', catalogItems })
    withStorage(admin)
    const body = { sku: 'CR-001', image_url: 'https://cdn.example.com/x.png' }
    const first = await postJson(await import('./route'), admin, body, { 'idempotency-key': 'retry-key' })
    expect(first.res.status).toBe(200)
    const second = await postJson(await import('./route'), admin, body, { 'idempotency-key': 'retry-key' })
    expect(second.res.headers.get('Idempotent-Replay')).toBe('true')
    expect(fetchSpy).toHaveBeenCalledTimes(1)
  })
})
